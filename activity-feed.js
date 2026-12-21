// activity-feed.js - Strava-achtig activiteitenoverzicht (kaarten, minikaartjes, filters, sortering)
// Gedeeld door "Mijn runs" (running.js) en "Mijn ritten" (cycling.js).
// Gebruik: window.ActivityFeed.render(containerEl, activiteiten, 'run' | 'ride')
// Wordt geladen NA cycling.js (en gebruikt window.fmtSpeed / window.openRide / window.setZone2Label).

(function () {
    const ROUTE_COLOR = '#FC5200';
    const PAGE_SIZE = 24;        // kaarten per "pagina"; de rest via "Meer tonen"
    const MAX_ROUTE_POINTS = 80; // punten per minikaartje (houdt localStorage klein)
    const MAX_PARALLEL = 2;      // GPX-downloads tegelijk

    // ---------- helpers ----------
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const num = v => { const n = parseFloat(v); return Number.isFinite(n) ? n : 0; };
    const hasHr = a => !!(a && a.summary && a.summary.hasHr && num(a.summary.avgHr) > 0);
    const nl = (n, d) => n.toLocaleString('nl-NL', { minimumFractionDigits: d, maximumFractionDigits: d });
    const userId = () => { const u = window.supabaseAuth && window.supabaseAuth.getCurrentUser(); return u ? u.id : ''; };

    function fmtDuration(sec) {
        sec = Math.round(num(sec));
        if (sec <= 0) return '–';
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
    }
    function fmtWhen(iso) {
        const d = new Date(iso);
        if (isNaN(d)) return '';
        return d.toLocaleDateString('nl-NL', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
            + ' om ' + d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
    }
    function fmtSpeed(a, sport) {
        const v = num(a.summary.avgSpeed);
        if (!(v > 0)) return '–';
        if (window.fmtSpeed) return window.fmtSpeed(v, sport);
        return sport === 'run' ? `${(60 / v).toFixed(2)} /km` : `${v.toFixed(1)} km/u`;
    }

    // ---------- route-cache ----------
    // geheugen -> gedeelde IndexedDB-routes (window.ensureRoute, zelfde bron als heatmap/segmenten) -> GPX ophalen (via worker)
    const mem = new Map();          // id -> [[lat,lng],...] | [] (geen GPS) | null (ophalen mislukt)
    const inflight = new Map();
    function remember(id, pts) { mem.set(id, pts); }
    function peekRoute(id) { return mem.has(id) ? mem.get(id) : undefined; }
    // Accepteert [lat,lng,...] en {lat,lng|lon}; geeft [[lat,lng],...] met geldige getallen
    function toPair(p) {
        if (!p) return null;
        const lat = Array.isArray(p) ? +p[0] : +p.lat;
        const lng = Array.isArray(p) ? +p[1] : +(p.lng !== undefined ? p.lng : p.lon);
        return Number.isFinite(lat) && Number.isFinite(lng) ? [lat, lng] : null;
    }
    function downsample(pts) {
        const all = [];
        for (let i = 0; i < pts.length; i++) { const q = toPair(pts[i]); if (q) all.push(q); }
        const step = Math.max(1, Math.ceil(all.length / MAX_ROUTE_POINTS));
        const clean = [];
        for (let i = 0; i < all.length; i += step) clean.push([+all[i][0].toFixed(5), +all[i][1].toFixed(5)]);
        const last = all[all.length - 1];
        if (last && clean.length) clean.push([+last[0].toFixed(5), +last[1].toFixed(5)]);
        return clean;
    }

    let running = 0;
    const waiters = [];
    async function withSlot(fn) {
        if (running >= MAX_PARALLEL) await new Promise(r => waiters.push(r));
        running++;
        try { return await fn(); }
        finally { running--; const w = waiters.shift(); if (w) w(); }
    }
    function fetchRoute(act, stillWanted) {
        if (inflight.has(act.id)) return inflight.get(act.id);
        const p = withSlot(async () => {
            if (!stillWanted()) return undefined; // kaart is intussen verdwenen: niet downloaden
            try {
                let full = window.ensureRoute ? await window.ensureRoute(act) : null;
                if (full === null || full === undefined) throw new Error('route niet beschikbaar');
                let pts = full.length > 1 ? downsample(full) : [];
                // Lege/onbruikbare cache-ingang terwijl de activiteit wel afstand heeft: één keer vers opnieuw opbouwen
                if (pts.length < 2 && Number(act.summary && act.summary.distanceKm) > 0 && window.ensureRoute) {
                    full = await window.ensureRoute(act, { force: true });
                    pts = full && full.length > 1 ? downsample(full) : [];
                }
                remember(act.id, pts);
                return pts;
            } catch (e) {
                console.warn('Minikaartje: route ophalen mislukt voor', act.id, e && e.message);
                mem.set(act.id, null); // deze sessie niet opnieuw proberen
                return null;
            }
        }).finally(() => inflight.delete(act.id));
        inflight.set(act.id, p);
        return p;
    }

    // ---------- minikaartje (SVG) ----------
    function routeSvg(pts) {
        if (!pts || pts.length < 2) return '';
        let minLat = 90, maxLat = -90, minLng = 180, maxLng = -180;
        pts.forEach(p => { minLat = Math.min(minLat, p[0]); maxLat = Math.max(maxLat, p[0]); minLng = Math.min(minLng, p[1]); maxLng = Math.max(maxLng, p[1]); });
        const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180);
        const W = 320, H = 160, P = 16;
        const dx = Math.max((maxLng - minLng) * k, 1e-6), dy = Math.max(maxLat - minLat, 1e-6);
        const sc = Math.min((W - 2 * P) / dx, (H - 2 * P) / dy);
        const ox = (W - dx * sc) / 2, oy = (H - dy * sc) / 2;
        const X = lng => (ox + (lng - minLng) * k * sc).toFixed(1);
        const Y = lat => (oy + (maxLat - lat) * sc).toFixed(1);
        const d = pts.map((p, i) => `${i ? 'L' : 'M'}${X(p[1])} ${Y(p[0])}`).join('');
        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="Route">`
            + `<path d="${d}" fill="none" stroke="${ROUTE_COLOR}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>`
            + `<circle cx="${X(pts[0][1])}" cy="${Y(pts[0][0])}" r="4.5" fill="${ROUTE_COLOR}" stroke="var(--bg-card)" stroke-width="2"/></svg>`;
    }
    function paintMap(mapEl, pts) {
        const svg = routeSvg(pts);
        mapEl.innerHTML = svg || '<span>Geen route beschikbaar</span>';
    }

    // Kaartjes pas laden als ze (bijna) in beeld komen; zichtbaar worden ook verborgen tabs pas bij openen geladen
    const observer = 'IntersectionObserver' in window
        ? new IntersectionObserver(entries => {
            entries.forEach(en => {
                if (!en.isIntersecting) return;
                observer.unobserve(en.target);
                const card = en.target;
                card._loadMap && card._loadMap();
            });
        }, { rootMargin: '250px' })
        : null;

    // ---------- filters & sortering ----------
    const SPORT = {
        run: { badge: 'Run', plural: 'runs', dist: [5, 10], elev: [50, 150], distLabels: ['Alle afstanden', 'Korter dan 5 km', '5–10 km', 'Langer dan 10 km'], decimals: 2 },
        ride: { badge: 'Fietsrit', plural: 'ritten', dist: [30, 60], elev: [250, 750], distLabels: ['Alle afstanden', 'Korter dan 30 km', '30–60 km', 'Langer dan 60 km'], decimals: 1 }
    };
    const SORTS = [
        ['new', 'Nieuwste eerst'], ['old', 'Oudste eerst'], ['dist', 'Langste afstand'], ['fast', 'Snelste gemiddelde'], ['climb', 'Meeste hoogtemeters'], ['flat', 'Minste hoogtemeters']
    ];
    const feeds = new WeakMap();

    function applyFilters(st, list, cfg) {
        const q = st.q.trim().toLowerCase();
        const now = new Date();
        return list.filter(a => {
            const s = a.summary || {};
            if (q && !String(a.fileName || '').toLowerCase().includes(q)) return false;
            const d = new Date(s.rideDate);
            if (st.period === 'month' && !(d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth())) return false;
            if (st.period === 'year' && d.getFullYear() !== now.getFullYear()) return false;
            if (/^y\d{4}$/.test(st.period) && d.getFullYear() !== +st.period.slice(1)) return false;
            const km = num(s.distanceKm);
            if (st.dist === 'lt' && !(km < cfg.dist[0])) return false;
            if (st.dist === 'mid' && !(km >= cfg.dist[0] && km <= cfg.dist[1])) return false;
            if (st.dist === 'gt' && !(km > cfg.dist[1])) return false;
            if (st.hr === 'with' && !hasHr(a)) return false;
            if (st.hr === 'without' && hasHr(a)) return false;
            if (st.elev !== 'all') {
                const hm = parseFloat(s.elevationGain);
                if (!Number.isFinite(hm)) return false;
                if (st.elev === 'lt' && !(hm < cfg.elev[0])) return false;
                if (st.elev === 'mid' && !(hm >= cfg.elev[0] && hm <= cfg.elev[1])) return false;
                if (st.elev === 'gt' && !(hm > cfg.elev[1])) return false;
            }
            return true;
        });
    }
    function applySort(st, list) {
        const t = a => new Date(a.summary.rideDate).getTime() || 0;
        // ritten zonder hoogtegegevens komen bij beide richtingen achteraan
        const hm = (a, missing) => { const v = parseFloat(a.summary.elevationGain); return Number.isFinite(v) ? v : missing; };
        const cmp = {
            climb: (a, b) => hm(b, -1) - hm(a, -1),
            flat: (a, b) => hm(a, 1e9) - hm(b, 1e9),
            new: (a, b) => t(b) - t(a),
            old: (a, b) => t(a) - t(b),
            dist: (a, b) => num(b.summary.distanceKm) - num(a.summary.distanceKm),
            fast: (a, b) => num(b.summary.avgSpeed) - num(a.summary.avgSpeed)
        }[st.sort] || (() => 0);
        return list.slice().sort(cmp);
    }

    // ---------- toolbar ----------
    function buildToolbar(listEl, st, cfg) {
        const bar = document.createElement('div');
        bar.className = 'af-toolbar';
        bar.innerHTML = `
            <input type="search" class="search-bar af-search" placeholder="Zoek op naam…" aria-label="Zoek op naam" autocomplete="off">
            <select class="input-select" data-f="period" aria-label="Periode"></select>
            <select class="input-select" data-f="dist" aria-label="Afstand">
                <option value="all">${cfg.distLabels[0]}</option><option value="lt">${cfg.distLabels[1]}</option>
                <option value="mid">${cfg.distLabels[2]}</option><option value="gt">${cfg.distLabels[3]}</option>
            </select>
            <select class="input-select" data-f="elev" aria-label="Hoogtemeters">
                <option value="all">Alle hoogtemeters</option><option value="lt">Minder dan ${cfg.elev[0]} hm</option>
                <option value="mid">${cfg.elev[0]}–${cfg.elev[1]} hm</option><option value="gt">Meer dan ${cfg.elev[1]} hm</option>
            </select>
            <select class="input-select" data-f="hr" aria-label="Hartslag">
                <option value="all">Alle hartslag</option><option value="with">Met hartslag</option><option value="without">Zonder hartslag</option>
            </select>
            <select class="input-select" data-f="sort" aria-label="Sorteren">${SORTS.map(s => `<option value="${s[0]}">${s[1]}</option>`).join('')}</select>`;
        const summary = document.createElement('p');
        summary.className = 'af-summary';
        summary.setAttribute('aria-live', 'polite');
        listEl.parentNode.insertBefore(bar, listEl);
        listEl.parentNode.insertBefore(summary, listEl);

        const change = () => { st.shown = PAGE_SIZE; st.draw(); };
        let timer = null;
        bar.querySelector('.af-search').addEventListener('input', e => { clearTimeout(timer); timer = setTimeout(() => { st.q = e.target.value; change(); }, 150); });
        bar.querySelectorAll('select').forEach(sel => sel.addEventListener('change', () => { st[sel.dataset.f] = sel.value; change(); }));
        st.bar = bar; st.summary = summary;
    }
    function syncPeriodOptions(st, list) {
        const sel = st.bar.querySelector('[data-f="period"]');
        const years = [...new Set(list.map(a => new Date(a.summary.rideDate).getFullYear()).filter(y => y > 1990))].sort((a, b) => b - a);
        const sig = years.join(',');
        if (st.yearSig !== sig) {
            st.yearSig = sig;
            sel.innerHTML = '<option value="all">Alle periodes</option><option value="month">Deze maand</option><option value="year">Dit jaar</option>'
                + years.map(y => `<option value="y${y}">${y}</option>`).join('');
        }
        if (![...sel.options].some(o => o.value === st.period)) st.period = 'all';
        sel.value = st.period;
    }

    // ---------- kaarten ----------
    function buildCard(a, sport, cfg) {
        const s = a.summary || {};
        const card = document.createElement('article');
        card.className = 'af-card';
        card.tabIndex = 0;
        card.setAttribute('role', 'button');
        card.dataset.id = a.id;

        const elev = Number.isFinite(parseFloat(s.elevationGain)) ? `${Math.round(parseFloat(s.elevationGain))} m` : '–';
        const km = num(s.distanceKm);
        const stats = [
            ['Afstand', km > 0 ? `${nl(km, cfg.decimals)} km` : '–'],
            ['Tijd', fmtDuration(s.durationSec)],
            [sport === 'run' ? 'Gem. tempo' : 'Gem. snelheid', fmtSpeed(a, sport)],
            ['Hoogtemeters', elev]
        ].map(x => `<div><dt>${x[0]}</dt><dd>${esc(x[1])}</dd></div>`).join('');

        const withHr = hasHr(a);
        const z2 = s.z2Run;
        const foot = [];
        if (withHr) foot.push(`<span class="run-chip af-hr">♥ ${Math.round(num(s.avgHr))} bpm gem.</span>`);
        if (z2 === true) foot.push('<span class="run-chip af-z2">Zone 2</span>');
        const actions = withHr ? `
            <div class="af-actions">
                <button type="button" class="btn-secondary btn-small z2-btn ${z2 === true ? 'is-yes' : ''}" data-act="z2yes">Zone 2</button>
                <button type="button" class="btn-secondary btn-small z2-btn ${z2 === false ? 'is-no' : ''}" data-act="z2no">Geen zone 2</button>
                ${sport === 'run' && window.forceResyncRun ? '<button type="button" class="btn-secondary btn-small" data-act="sync">Synchroniseren</button>' : ''}
            </div>` : '';

        card.innerHTML = `
            <div class="af-head">
                <div class="af-title-row"><h4 class="af-title">${esc(a.fileName || 'Naamloze activiteit')}</h4><span class="af-badge">${cfg.badge}</span></div>
                <div class="af-date">${esc(fmtWhen(s.rideDate))}</div>
            </div>
            <div class="af-map"></div>
            <dl class="af-stats">${stats}</dl>
            ${foot.length || actions ? `<div class="af-foot">${foot.length ? `<div class="af-chips">${foot.join('')}</div>` : ''}${actions}</div>` : ''}`;

        const open = () => { window.switchTab('analysis'); window.openRide(a); };
        card.addEventListener('click', open);
        card.addEventListener('keydown', e => {
            if ((e.key === 'Enter' || e.key === ' ') && e.target === card) { e.preventDefault(); open(); }
        });
        card.querySelectorAll('[data-act]').forEach(b => b.addEventListener('click', e => {
            e.stopPropagation();
            if (b.dataset.act === 'sync') window.forceResyncRun(a.id);
            else window.setZone2Label(a.id, b.dataset.act === 'z2yes', a);
        }));

        // Minikaartje: direct uit cache als dat kan, anders lazy
        const mapEl = card.querySelector('.af-map');
        const known = peekRoute(a.id);
        if (known !== undefined) paintMap(mapEl, known);
        else {
            card._loadMap = async () => {
                const pts = await fetchRoute(a, () => card.isConnected);
                if (pts !== undefined && card.isConnected) paintMap(mapEl, pts);
            };
            if (observer) observer.observe(card); else card._loadMap();
        }
        return card;
    }

    // ---------- publieke API ----------
    function render(listEl, activities, sport) {
        if (!listEl) return;
        sport = sport === 'run' ? 'run' : 'ride';
        const cfg = SPORT[sport];
        let st = feeds.get(listEl);
        if (!st) {
            st = { q: '', period: 'all', dist: 'all', hr: 'all', elev: 'all', sort: 'new', shown: PAGE_SIZE, acts: [] };
            feeds.set(listEl, st);
            listEl.className = 'af-grid';
            buildToolbar(listEl, st, cfg);
            st.draw = () => draw(listEl, st, sport, cfg);
        }
        st.acts = (activities || []).filter(a => a && a.summary && a.summary.type !== 'route');
        syncPeriodOptions(st, st.acts);
        st.draw();
    }

    function draw(listEl, st, sport, cfg) {
        const filtered = applySort(st, applyFilters(st, st.acts, cfg));
        const totalKm = filtered.reduce((t, a) => t + num(a.summary.distanceKm), 0);
        st.summary.innerHTML = `<strong>${filtered.length}</strong> ${filtered.length === 1 ? 'activiteit' : 'activiteiten'}, <strong>${nl(totalKm, 1)} km</strong> in totaal`;

        listEl.innerHTML = '';
        if (!st.acts.length) {
            listEl.innerHTML = `<div class="empty-state">Nog geen ${cfg.plural}. Upload een GPX-bestand om te beginnen.</div>`;
            return;
        }
        if (!filtered.length) {
            listEl.innerHTML = '<div class="empty-state">Geen activiteiten voor deze filters.<br><button type="button" class="btn-secondary btn-small af-reset" style="margin-top:12px;">Filters wissen</button></div>';
            listEl.querySelector('.af-reset').addEventListener('click', () => {
                Object.assign(st, { q: '', period: 'all', dist: 'all', hr: 'all', elev: 'all', shown: PAGE_SIZE });
                st.bar.querySelector('.af-search').value = '';
                st.bar.querySelectorAll('select[data-f]').forEach(sel => { if (sel.dataset.f !== 'sort') sel.value = 'all'; });
                st.draw();
            });
            return;
        }

        const visible = filtered.slice(0, st.shown);
        const frag = document.createDocumentFragment();
        visible.forEach(a => frag.appendChild(buildCard(a, sport, cfg)));
        if (filtered.length > visible.length) {
            const more = document.createElement('div');
            more.className = 'af-more';
            more.innerHTML = `<button type="button" class="btn-secondary">Meer tonen (${filtered.length - visible.length} resterend)</button>`;
            more.querySelector('button').addEventListener('click', () => { st.shown += PAGE_SIZE; st.draw(); });
            frag.appendChild(more);
        }
        listEl.appendChild(frag);
    }

    window.ActivityFeed = { render };
})();