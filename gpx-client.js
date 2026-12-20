// gpx-client.js - Brug tussen de pagina en gpx-worker.js.
//   window.parseGPXAsync(xml, fileName, isExisting, forceType)  -> zelfde resultaat als parseGPXData(), maar buiten de hoofdthread
//   window.ensureRoute(act)  / window.ensureRoutes(acts, {onProgress}) -> lichte routes uit de gedeelde IndexedDB-cache (of ophalen + bewaren)
// Geen Worker-ondersteuning, geblokkeerd (bv. file://) of een fout in de worker? Dan valt alles terug op de
// bestaande synchrone parseGPXData() in app.js. Laadt NA app.js en cache.js.

(function () {
    'use strict';

    const WORKER_URL = 'gpx-worker.js';
    const POOL_SIZE = Math.max(1, Math.min(2, (navigator.hardwareConcurrency || 2) - 1));
    const ROUTE_STEP = 5;          // elke 5e GPS-punt (zelfde als de oorspronkelijke heatmapcache)

    let pool = null;               // [{ w, pending:Map }]
    let broken = typeof Worker === 'undefined';
    let nextId = 1;

    function fail(slot, err) {
        slot.pending.forEach(p => p.reject(err));
        slot.pending.clear();
        try { slot.w.terminate(); } catch (e) { /* negeren */ }
    }

    function makePool() {
        if (broken) return null;
        if (pool) return pool;
        try {
            pool = [];
            for (let i = 0; i < POOL_SIZE; i++) {
                const slot = { w: new Worker(WORKER_URL), pending: new Map() };
                slot.w.onmessage = e => {
                    const m = e.data || {};
                    const p = slot.pending.get(m.id);
                    if (!p) return;
                    slot.pending.delete(m.id);
                    if (m.ok) p.resolve(m.data); else p.reject(new Error(m.error || 'worker-fout'));
                };
                // Script kan niet laden of crasht: markeer als stuk, alle lopende taken vallen terug op de hoofdthread
                slot.w.onerror = ev => {
                    if (ev && ev.preventDefault) ev.preventDefault();
                    broken = true;
                    console.warn('GPX-worker niet beschikbaar, terugval op hoofdthread.', ev && ev.message);
                    pool.forEach(s => fail(s, new Error('worker-onbeschikbaar')));
                };
                pool.push(slot);
            }
        } catch (e) {
            broken = true; pool = null;
        }
        return pool;
    }

    function call(msg) {
        const p = makePool();
        if (!p) return Promise.reject(new Error('worker-onbeschikbaar'));
        const slot = p.reduce((a, b) => (b.pending.size < a.pending.size ? b : a));
        return new Promise((resolve, reject) => {
            const id = nextId++;
            slot.pending.set(id, { resolve, reject });
            try { slot.w.postMessage(Object.assign({ id }, msg)); }
            catch (e) { slot.pending.delete(id); reject(e); }
        });
    }

    // Instellingen die normaal uit window komen, meesturen naar de worker
    function buildCfg() {
        const hr = window.getHrSettings ? window.getHrSettings() : { max: 190 };
        const bounds = window.getZoneBounds ? window.getZoneBounds() : null;
        const w = window.userWeights || { rider: 75, bike: 9 };
        return {
            hrMax: hr.max,
            bounds: bounds ? bounds.map(b => ({ lo: b.lo, hi: b.hi })) : null,
            zoneSig: window.getZoneSig ? window.getZoneSig() : null,
            metricsV: window.METRICS_V || 2,
            riderWeight: w.rider, bikeWeight: w.bike
        };
    }

    window.parseGPXAsync = async function (xml, fileName, isExisting, forceType) {
        if (!broken) {
            try {
                const data = await call({ op: 'analyze', xml, fileName, isExisting: !!isExisting, forceType: forceType || null, cfg: buildCfg() });
                if (!data) return null;
                data.xmlString = xml;
                return data;
            } catch (e) {
                console.warn('GPX-worker mislukte, terugval op hoofdthread:', e && e.message);
            }
        }
        return window.parseGPXData(xml, fileName, isExisting, forceType || null);
    };

    async function routeFromXml(xml) {
        if (!broken) {
            try { return await call({ op: 'route', xml, step: ROUTE_STEP }); }
            catch (e) { /* terugval hieronder */ }
        }
        const parsed = window.parseGPXData(xml, 'route', true);
        const ll = parsed && parsed.uiData && parsed.uiData.latlngs;
        if (!ll) return [];
        const out = [];
        for (let j = 0; j < ll.length; j += ROUTE_STEP) out.push([+ll[j][0].toFixed(5), +ll[j][1].toFixed(5)]);
        return out;
    }

    // ---------- Routes uit de gedeelde cache ----------
    const inflight = new Map();

    // Geeft [[lat,lng],...] ([] = geen GPS/GPX), of null als ophalen mislukte (niet bewaard: volgende keer opnieuw proberen)
    window.ensureRoute = function (act, opts) {
        const force = !!(opts && opts.force);
        if (!force && inflight.has(act.id)) return inflight.get(act.id);
        const p = (async () => {
            const cached = await window.AppCache.getRoute(act.id);
            if (!force && Array.isArray(cached)) return cached;
            try {
                const blob = await window.supabaseAuth.getActivityFile(act.id, { noStore: true });
                const pts = await routeFromXml(await blob.text());
                await window.AppCache.putRoute(act.id, pts);
                return pts;
            } catch (e) {
                if (e && e.code === 'NO_FILE_DATA') { await window.AppCache.putRoute(act.id, []); return []; }
                console.warn('ensureRoute mislukt voor', act.id, e && e.message);
                return null;
            }
        })().finally(() => { if (inflight.get(act.id) === p) inflight.delete(act.id); });
        if (!force) inflight.set(act.id, p);
        return p;
    };

    // Zorgt dat alle activiteiten een route in de cache hebben; geeft { id: pts } terug voor alles wat er is
    window.ensureRoutes = async function (acts, opts) {
        opts = opts || {};
        const have = await window.AppCache.getRoutes();
        const todo = (acts || []).filter(a => !Array.isArray(have[a.id]));
        const total = todo.length;
        let done = 0;
        async function lane() {
            while (todo.length) {
                const a = todo.shift();
                const pts = await window.ensureRoute(a);
                if (Array.isArray(pts)) have[a.id] = pts;
                done++;
                if (opts.onProgress) opts.onProgress(done, total);
            }
        }
        await Promise.all(Array.from({ length: 3 }, lane));
        return have;
    };
})();