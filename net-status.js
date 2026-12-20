// net-status.js - Subtiele statusbadge: offline, trage/onbereikbare database of kaartserver.
// Laadt vóór cache.js. Andere scripts melden via window.NetStatus.report(...) / tileError().

(function () {
    'use strict';

    const SLOW_MS = 6000;            // een Supabase-verzoek dat langer duurt telt als "traag"
    const CLEAR_AFTER_MS = 25000;    // problemen verdwijnen vanzelf als er niets meer misgaat
    const TILE_ERRORS = 3, TILE_WINDOW_MS = 10000;

    const st = { offline: navigator.onLine === false, supabase: null, tiles: null, staleAt: null, tileHits: [] };
    let el = null, textEl = null, clearTimer = null;

    const css = `
    #net-status { position: fixed; top: 10px; left: 50%; transform: translate(-50%, -8px); z-index: 9500; display: flex; align-items: center; gap: 8px;
        padding: 6px 14px; border-radius: 999px; font-size: 0.78rem; font-weight: 600; line-height: 1.2; white-space: nowrap; max-width: calc(100vw - 24px);
        background: color-mix(in srgb, var(--bg-card, #131A26) 92%, transparent); color: var(--text-main, #E6EAF2);
        border: 1px solid var(--border-strong, rgba(255,255,255,.16)); box-shadow: 0 6px 20px rgba(0,0,0,.35);
        backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); opacity: 0; pointer-events: none; transition: opacity .25s ease, transform .25s ease; }
    #net-status.show { opacity: 1; transform: translate(-50%, 0); }
    #net-status::before { content: ''; width: 8px; height: 8px; border-radius: 50%; background: var(--net-dot, #eab308); flex-shrink: 0; }
    #net-status[data-level="offline"] { --net-dot: #ef4444; }
    #net-status[data-level="problem"] { --net-dot: #f59e0b; }
    #net-status span { overflow: hidden; text-overflow: ellipsis; }
    @media (max-width: 768px) { #net-status { top: 6px; font-size: 0.72rem; padding: 5px 11px; } }
    @media (prefers-reduced-motion: reduce) { #net-status { transition: none; } }`;

    function build() {
        if (el || !document.body) return;
        const s = document.createElement('style');
        s.textContent = css;
        document.head.appendChild(s);
        el = document.createElement('div');
        el.id = 'net-status';
        el.setAttribute('role', 'status');
        el.setAttribute('aria-live', 'polite');
        textEl = document.createElement('span');
        el.appendChild(textEl);
        document.body.appendChild(el);
        render();
    }

    const hhmm = ts => new Date(ts).toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });

    function message() {
        if (st.offline) {
            return { level: 'offline', text: st.staleAt ? `Offline • gegevens van ${hhmm(st.staleAt)}` : 'Offline' };
        }
        if (st.supabase) {
            const base = st.supabase.kind === 'slow' ? 'Database reageert traag' : 'Database niet bereikbaar';
            return { level: 'problem', text: st.staleAt ? `${base} • gegevens van ${hhmm(st.staleAt)}` : base };
        }
        if (st.tiles) return { level: 'problem', text: 'Kaartserver reageert traag' };
        if (st.staleAt) return { level: 'problem', text: `Bewaarde gegevens van ${hhmm(st.staleAt)}` };
        return null;
    }

    function render() {
        if (!el) return;
        const m = message();
        if (!m) { el.classList.remove('show'); return; }
        el.dataset.level = m.level;
        textEl.textContent = m.text;
        el.classList.add('show');
    }

    function scheduleClear() {
        clearTimeout(clearTimer);
        clearTimer = setTimeout(() => {
            const now = Date.now();
            if (st.supabase && now - st.supabase.at >= CLEAR_AFTER_MS) st.supabase = null;
            if (st.tiles && now - st.tiles.at >= CLEAR_AFTER_MS) st.tiles = null;
            render();
            if (st.supabase || st.tiles) scheduleClear();
        }, CLEAR_AFTER_MS + 200);
    }

    window.NetStatus = {
        // kind: 'supabase' | 'tiles'; ok: true | false | 'slow'; ms: duur (optioneel)
        report(kind, ok, ms) {
            if (kind !== 'supabase' && kind !== 'tiles') return;
            if (ok === true && !(ms > SLOW_MS)) {
                if (st[kind]) { st[kind] = null; render(); }
                return;
            }
            st[kind] = { kind: ok === false ? 'error' : 'slow', at: Date.now() };
            render(); scheduleClear();
        },
        // Tegelfouten komen in bursts: pas bij een paar kort na elkaar melden we een probleem
        tileError() {
            const now = Date.now();
            st.tileHits = st.tileHits.filter(t => now - t < TILE_WINDOW_MS);
            st.tileHits.push(now);
            if (st.tileHits.length >= TILE_ERRORS) this.report('tiles', 'slow');
        },
        tilesOk() { st.tileHits = []; this.report('tiles', true, 0); },
        // ts = tijdstip van de getoonde bewaarde gegevens, of null als de gegevens vers zijn
        setStale(ts) { st.staleAt = ts || null; render(); },
        isOffline: () => st.offline
    };

    window.addEventListener('offline', () => { st.offline = true; render(); });
    window.addEventListener('online', () => {
        st.offline = false; render();
        if (window.showToast) window.showToast('Je bent weer online', 'success', 2500);
        // Gegevens uit de cache getoond? Dan nu verversen
        if (st.staleAt && window.updateDashboard && window.supabaseAuth && window.supabaseAuth.isLoggedIn()) window.updateDashboard();
    });

    if (document.body) build(); else document.addEventListener('DOMContentLoaded', build);
})();
