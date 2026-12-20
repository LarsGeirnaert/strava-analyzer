// cache.js - Gedeelde IndexedDB-cache voor Strava 3.0
// Wordt geladen NA auth.js (en net-status.js). Eén cache voor heatmap, activiteitenkaarten, analyse en 3D-vlucht.
//
// Stores:
//   gpx     "<uid>:<id>" -> GPX-tekst (FIFO-begrensd, zie GPX_MAX_CHARS)
//   routes  "<uid>:<id>" -> [[lat,lng],...] (elke 5e punt; basis voor heatmap, minikaartjes, segmentzoeker, territorium)
//   acts    "<uid>:<id>" -> activiteit-metadata zoals Supabase die teruggeeft (offline modus)
//   weather "<id>"       -> gereserveerd voor weercontext (fase 2)
//   meta                 -> kleine administratie (gpx-index, migratie-vlaggen, tijdstip laatste sync)
//
// Zonder IndexedDB (privémodus, geblokkeerd) valt alles terug op geheugen: niets crasht, het is alleen niet blijvend.
//
// Publieke API: window.AppCache  (+ supabaseAuth.getActivityFile / listActivities / updateActivitySummary /
// deleteActivities worden hier transparant omwikkeld, zodat bestaande code ongewijzigd profiteert van de cache.)

(function () {
    'use strict';

    const DB_NAME = 'strava3-cache';
    const DB_VERSION = 1;
    const STORES = ['gpx', 'routes', 'acts', 'weather', 'meta'];
    const GPX_MAX_CHARS = 150e6;      // ~150 MB aan GPX-tekst; oudste vallen eruit
    const LIST_SLOW_MS = 12000;       // trager dan dit: val terug op de laatst bekende lijst (als die er is)
    const PREFIX_END = '\uffff';

    const mem = {};
    STORES.forEach(s => { mem[s] = new Map(); });
    let dbPromise = null;

    const uid = () => {
        const u = window.supabaseAuth && window.supabaseAuth.getCurrentUser && window.supabaseAuth.getCurrentUser();
        return u ? u.id : '';
    };
    const net = () => window.NetStatus || { report() {}, setStale() {}, tileError() {} };

    // ---------- IndexedDB-basis ----------
    function openDb() {
        if (dbPromise) return dbPromise;
        dbPromise = new Promise(resolve => {
            if (!('indexedDB' in window)) return resolve(null);
            let req;
            try { req = indexedDB.open(DB_NAME, DB_VERSION); } catch (e) { return resolve(null); }
            req.onupgradeneeded = () => {
                const db = req.result;
                STORES.forEach(s => { if (!db.objectStoreNames.contains(s)) db.createObjectStore(s); });
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => { db.close(); dbPromise = null; };
                resolve(db);
            };
            req.onerror = () => resolve(null);
            req.onblocked = () => resolve(null);
        });
        return dbPromise;
    }
    const persistent = async () => !!(await openDb());

    const wrap = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

    async function get(store, key) {
        const db = await openDb();
        if (!db) return mem[store].get(key);
        try { return await wrap(db.transaction(store).objectStore(store).get(key)); } catch (e) { return undefined; }
    }

    async function putMany(store, entries) {
        if (!entries.length) return true;
        const db = await openDb();
        if (!db) { entries.forEach(([k, v]) => mem[store].set(k, v)); return true; }
        return new Promise(resolve => {
            try {
                const tx = db.transaction(store, 'readwrite');
                const os = tx.objectStore(store);
                entries.forEach(([k, v]) => os.put(v, k));
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);   // bv. quota vol: niet fataal
            } catch (e) { resolve(false); }
        });
    }
    const put = (store, key, val) => putMany(store, [[key, val]]);

    async function del(store, keys) {
        if (!keys.length) return;
        const db = await openDb();
        if (!db) { keys.forEach(k => mem[store].delete(k)); return; }
        return new Promise(resolve => {
            try {
                const tx = db.transaction(store, 'readwrite');
                keys.forEach(k => tx.objectStore(store).delete(k));
                tx.oncomplete = tx.onerror = tx.onabort = () => resolve();
            } catch (e) { resolve(); }
        });
    }

    // Alle {key, value} waarvan de sleutel met prefix begint
    async function listByPrefix(store, prefix) {
        const db = await openDb();
        if (!db) {
            const out = [];
            mem[store].forEach((v, k) => { if (k.startsWith(prefix)) out.push({ key: k, value: v }); });
            return out;
        }
        return new Promise(resolve => {
            const out = [];
            try {
                const tx = db.transaction(store);
                const cur = tx.objectStore(store).openCursor(IDBKeyRange.bound(prefix, prefix + PREFIX_END));
                cur.onsuccess = () => { const c = cur.result; if (c) { out.push({ key: c.key, value: c.value }); c.continue(); } else resolve(out); };
                cur.onerror = () => resolve(out);
            } catch (e) { resolve(out); }
        });
    }

    // Vervang alle items met deze prefix door entries (oude sleutels die niet meer bestaan verdwijnen), in één transactie
    async function replacePrefix(store, prefix, entries) {
        const keep = new Set(entries.map(e => e[0]));
        const db = await openDb();
        if (!db) {
            [...mem[store].keys()].forEach(k => { if (k.startsWith(prefix) && !keep.has(k)) mem[store].delete(k); });
            entries.forEach(([k, v]) => mem[store].set(k, v));
            return true;
        }
        return new Promise(resolve => {
            try {
                const tx = db.transaction(store, 'readwrite');
                const os = tx.objectStore(store);
                const cur = os.openKeyCursor(IDBKeyRange.bound(prefix, prefix + PREFIX_END));
                cur.onsuccess = () => {
                    const c = cur.result;
                    if (c) { if (!keep.has(c.key)) os.delete(c.key); c.continue(); }
                    else entries.forEach(([k, v]) => os.put(v, k));
                };
                tx.oncomplete = () => resolve(true);
                tx.onerror = tx.onabort = () => resolve(false);
            } catch (e) { resolve(false); }
        });
    }

    // ---------- GPX-tekst (FIFO-begrensd) ----------
    let gpxIndex = null;   // key -> [tekens, tijdstip]
    async function loadIndex() {
        if (!gpxIndex) gpxIndex = (await get('meta', 'gpxIndex')) || {};
        return gpxIndex;
    }
    async function putGpx(key, text) {
        const idx = await loadIndex();
        idx[key] = [text.length, Date.now()];
        let total = 0;
        for (const k in idx) total += idx[k][0];
        const doomed = [];
        if (total > GPX_MAX_CHARS) {
            const order = Object.entries(idx).sort((a, b) => a[1][1] - b[1][1]);
            for (const [k, v] of order) {
                if (total <= GPX_MAX_CHARS * 0.8) break;
                if (k === key) continue;
                total -= v[0]; delete idx[k]; doomed.push(k);
            }
        }
        if (doomed.length) await del('gpx', doomed);
        if (!(await put('gpx', key, text))) delete idx[key];
        await put('meta', 'gpxIndex', idx);
    }

    // ---------- Routes (lichte puntenreeksen) ----------
    // Eenmalig: de oude localStorage-heatmapcache importeren en daarna opruimen (die liep tegen de 5-10 MB-limiet aan)
    const migrating = new Map();
    function migrated(u) {
        if (!u) return Promise.resolve();
        if (!migrating.has(u)) {
            migrating.set(u, (async () => {
                try {
                    if (await get('meta', 'migrated:' + u)) return;
                    const raw = localStorage.getItem('heatmap_data_v2_' + u);
                    if (raw) {
                        const old = JSON.parse(raw) || {};
                        const entries = Object.keys(old)
                            .filter(id => Array.isArray(old[id]))
                            .map(id => [u + ':' + id, old[id].map(p => [p[0], p[1]])]);
                        const ok = await putMany('routes', entries);
                        if (ok && await persistent()) {
                            localStorage.removeItem('heatmap_data_v2_' + u);
                            localStorage.removeItem('activity_routes_v1_' + u);
                        }
                    } else if (await persistent()) {
                        localStorage.removeItem('activity_routes_v1_' + u);
                    }
                    await put('meta', 'migrated:' + u, 1);
                } catch (e) { console.warn('Cache-migratie overgeslagen:', e); }
            })());
        }
        return migrating.get(u);
    }

    async function getRoutes() {
        const u = uid();
        if (!u) return {};
        await migrated(u);
        const rows = await listByPrefix('routes', u + ':');
        const out = {};
        rows.forEach(r => { out[r.key.slice(u.length + 1)] = r.value; });
        return out;
    }
    async function getRoute(id) {
        const u = uid();
        if (!u) return undefined;
        await migrated(u);
        return get('routes', u + ':' + id);
    }
    async function putRoute(id, pts) {
        const u = uid();
        if (!u) return false;
        return put('routes', u + ':' + id, pts);
    }

    // ---------- Activiteiten-metadata (offline) ----------
    async function readActs(u) {
        const rows = await listByPrefix('acts', u + ':');
        if (!rows.length) return null;
        const list = rows.map(r => r.value).sort((a, b) => new Date(b.ride_date) - new Date(a.ride_date));
        const at = await get('meta', 'actsAt:' + u);
        return { list, at: at || null };
    }
    function storeActs(u, list) {
        if (!u || !Array.isArray(list)) return;
        replacePrefix('acts', u + ':', list.map(a => [u + ':' + a.id, a]))
            .then(() => put('meta', 'actsAt:' + u, Date.now()));
    }

    // ---------- Supabase omwikkelen ----------
    function install() {
        const sa = window.supabaseAuth;
        if (!sa || sa._cacheInstalled) return;
        sa._cacheInstalled = true;

        const origFile = sa.getActivityFile.bind(sa);
        const origList = sa.listActivities.bind(sa);
        const origUpdate = sa.updateActivitySummary.bind(sa);
        const origDelete = sa.deleteActivities.bind(sa);

        // GPX: eerst de cache, anders ophalen (gelijktijdige aanvragen delen één verzoek).
        // opts.noStore = niet in de GPX-cache bewaren (bulkwerk zoals heatmap, dat alleen de route nodig heeft)
        const inflight = new Map();
        sa.getActivityFile = async function (id, opts) {
            const u = uid();
            const key = u + ':' + id;
            const toBlob = t => new Blob([t], { type: 'application/xml' });
            if (u) {
                const hit = await get('gpx', key);
                if (typeof hit === 'string' && hit) return toBlob(hit);
            }
            if (!inflight.has(key)) {
                const p = (async () => {
                    const t0 = performance.now();
                    try {
                        const blob = await origFile(id);
                        const text = await blob.text();
                        net().report('supabase', true, performance.now() - t0);
                        return text;
                    } catch (e) {
                        if (!(e && e.code === 'NO_FILE_DATA')) net().report('supabase', false);
                        throw e;
                    }
                })();
                inflight.set(key, p);
                p.then(() => inflight.delete(key), () => inflight.delete(key));
            }
            const text = await inflight.get(key);
            if (u && text && !(opts && opts.noStore)) putGpx(key, text);
            return toBlob(text);
        };

        // Lijst: netwerk eerst; bij offline/traag/fout de laatst bekende lijst uit IndexedDB
        sa.listActivities = async function () {
            if (!sa.isLoggedIn()) return [];
            const u = uid();
            const t0 = performance.now();
            const fresh = list => {
                net().report('supabase', true, performance.now() - t0);
                net().setStale(null);
                storeActs(u, list);
                return list;
            };
            const fallback = async () => {
                const c = await readActs(u);
                if (c) net().setStale(c.at || Date.now());
                return c;
            };

            if (navigator.onLine === false) {
                const c = await fallback();
                if (c) return c.list;
            }

            const netPromise = origList();
            let timer;
            const SLOW = Symbol('slow');
            const slow = new Promise(r => { timer = setTimeout(() => r(SLOW), LIST_SLOW_MS); });
            try {
                const first = await Promise.race([netPromise, slow]);
                clearTimeout(timer);
                if (first !== SLOW) return fresh(first);

                net().report('supabase', 'slow');
                const c = await fallback();
                if (c) {
                    // Trage server: toon nu de bewaarde lijst, en ververs zodra het netwerk alsnog antwoordt
                    netPromise.then(list => {
                        fresh(list);
                        if (window.updateDashboard) window.updateDashboard();
                    }).catch(() => {});
                    return c.list;
                }
                return fresh(await netPromise);
            } catch (e) {
                clearTimeout(timer);
                net().report('supabase', false);
                const c = await fallback();
                if (c) return c.list;
                throw e;
            }
        };

        // Wijzigingen ook in de lokale metadata verwerken, zodat offline niets "terugspringt"
        sa.updateActivitySummary = async function (id, newSummary) {
            const res = await origUpdate(id, newSummary);
            const u = uid();
            if (u) {
                try {
                    const rec = await get('acts', u + ':' + id);
                    if (rec) { rec.summary = JSON.parse(JSON.stringify(newSummary)); await put('acts', u + ':' + id, rec); }
                } catch (e) { /* bijwerken van de cache mag nooit de opslag zelf laten mislukken */ }
            }
            return res;
        };

        sa.deleteActivities = async function (ids) {
            await origDelete(ids);
            const u = uid();
            if (!u) return;
            const keys = (ids || []).map(id => u + ':' + id);
            await del('acts', keys); await del('routes', keys); await del('gpx', keys);
            const idx = await loadIndex();
            keys.forEach(k => { delete idx[k]; });
            put('meta', 'gpxIndex', idx);
        };
    }

    // auth.js laadt vóór dit bestand, maar voor de zekerheid ook later nog proberen
    install();
    if (!window.supabaseAuth || !window.supabaseAuth._cacheInstalled) document.addEventListener('DOMContentLoaded', install);

    window.AppCache = {
        get, put, putMany, del, listByPrefix, persistent,
        getRoutes, getRoute, putRoute,
        clearUser: async function () {
            const u = uid();
            if (!u) return;
            for (const s of ['gpx', 'routes', 'acts']) await del(s, (await listByPrefix(s, u + ':')).map(r => r.key));
            gpxIndex = {};
            await put('meta', 'gpxIndex', gpxIndex);
        }
    };
})();
