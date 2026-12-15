// running.js - Hartslag (Garmin Forerunner 35) & Hardlopen
// Wordt geladen NA ui.js en app.js (zie index.html).

(function () {
    // ------------------------------------------------------------------
    // 1. HARTSLAGZONES & INSTELLINGEN
    // ------------------------------------------------------------------
    // Zones als % van je max. hartslag (zelfde indeling als de Garmin-standaard)
    const ZONES = [
        { n: 1, name: 'Opwarming',        lo: 0.50, hi: 0.60, color: '#94a3b8' },
        { n: 2, name: 'Makkelijk (Zone 2)', lo: 0.60, hi: 0.70, color: '#22c55e' },
        { n: 3, name: 'Aeroob',           lo: 0.70, hi: 0.80, color: '#eab308' },
        { n: 4, name: 'Drempel',          lo: 0.80, hi: 0.90, color: '#f97316' },
        { n: 5, name: 'Maximaal',         lo: 0.90, hi: 1.00, color: '#ef4444' }
    ];

    // mode 'auto' = % van max. hartslag, mode 'custom' = eigen ondergrenzen in bpm (zoals in Garmin Connect)
    window.getHrSettings = function () {
        try {
            const s = JSON.parse(localStorage.getItem('user_hr') || 'null');
            if (s && s.max > 100) {
                const ok = Array.isArray(s.bounds) && s.bounds.length === 5 && s.bounds.every((v, i, a) => v > 30 && (i === 0 || v > a[i - 1]));
                return { max: s.max, rest: s.rest || 60, mode: s.mode === 'custom' && ok ? 'custom' : 'auto', bounds: ok ? s.bounds : null };
            }
        } catch (e) { /* negeren */ }
        return { max: 190, rest: 60, mode: 'auto', bounds: null };
    };

    // [{lo, hi}] in bpm voor zone 1 t/m 5
    window.getZoneBounds = function () {
        const st = window.getHrSettings();
        const lows = st.mode === 'custom'
            ? st.bounds
            : ZONES.map(z => Math.round(z.lo * st.max));
        return lows.map((lo, i) => ({ lo, hi: i < 4 ? lows[i + 1] : st.max }));
    };

    // Korte "vingerafdruk" van je huidige zones. Wordt bij elke rit meegeslagen, zodat we
    // kunnen zien welke ritten nog met oude zones zijn berekend.
    window.getZoneSig = function () {
        return window.getZoneBounds().map(b => b.lo).join('-') + '/' + window.getHrSettings().max;
    };

    // Veilig opslaan (localStorage kan falen, bv. in privé-modus)
    function storeHrSettings(obj) {
        try {
            localStorage.setItem('user_hr', JSON.stringify(obj));
            return localStorage.getItem('user_hr') === JSON.stringify(obj);
        } catch (e) { return false; }
    }

    function zoneIndex(hr) {
        const b = window.getZoneBounds();
        for (let i = 4; i > 0; i--) if (hr >= b[i].lo) return i;
        return 0;
    }

    // Seconden per zone (5 waarden). Pauzes (gaten > 15 s) tellen niet mee.
    window.computeZoneSeconds = function (hr, times, max) {
        const secs = [0, 0, 0, 0, 0];
        if (!hr || hr.length < 2 || !times) return secs;
        for (let i = 1; i < hr.length; i++) {
            const dt = Math.min((times[i] - times[i - 1]) / 1000, 15);
            if (!(dt > 0) || !hr[i]) continue;
            secs[zoneIndex(hr[i])] += dt;
        }
        return secs.map(s => Math.round(s));
    };

    // ------------------------------------------------------------------
    // 2. SOORT ACTIVITEIT & FORMATTERING
    // ------------------------------------------------------------------
    window.isRide = a => !!(a && a.summary && a.summary.type !== 'route' && a.summary.type !== 'run');
    window.isRun = a => !!(a && a.summary && a.summary.type === 'run');

    // Zone 2-label per run: summary.z2Run = true (zone 2-run), false (geen zone 2-run) of null (nog niet gelabeld).
    // Alleen ritten met z2Run === true tellen mee in de zone 2-grafieken (en wat daar later bijkomt).
    window.isZone2Run = a => !!(a && a.summary && a.summary.z2Run === true);
    window.getZone2Runs = () => (window.allActivitiesCache && window.allActivitiesCache.length ? window.allActivitiesCache : (typeof allActivitiesCache !== 'undefined' && allActivitiesCache) || [])
        .filter(a => window.isRun(a) && window.isZone2Run(a));

    // Aandeel van de rit (in %) dat in zone 1 of 2 viel (= maximaal zone 2), of null als er geen hartslagzones zijn
    function z2Share(a) {
        const z = a && a.summary && a.summary.hrZones;
        if (!Array.isArray(z)) return null;
        const total = z.reduce((x, y) => x + y, 0);
        return total > 0 ? (100 * ((z[0] || 0) + (z[1] || 0))) / total : null;
    }

    // Garmin Connect zet <type>running</type> in de GPX; anders vallen we terug op naam / tempo
    window.detectSport = function (typeTag, nameStr, avgSpeed, maxSpeed) {
        const t = (typeTag || '').toLowerCase();
        if (/run|jog|trail|hardloop/.test(t)) return 'run';
        if (/cycl|bik|ride|fiets|wieler/.test(t)) return 'ride';
        if (/hardloop|\brun\b|running|joggen|\bjog\b/i.test(nameStr || '')) return 'run';
        if (avgSpeed > 0 && avgSpeed <= 14 && maxSpeed <= 26) return 'run';
        return 'ride';
    };

    window.fmtPaceMin = function (minPerKm) {
        if (!isFinite(minPerKm) || minPerKm <= 0) return '–';
        let m = Math.floor(minPerKm);
        let s = Math.round((minPerKm - m) * 60);
        if (s === 60) { m++; s = 0; }
        return `${m}:${s.toString().padStart(2, '0')}`;
    };

    window.fmtSpeed = function (speedKmh, sport) {
        const v = parseFloat(speedKmh);
        if (!(v > 0)) return '–';
        return sport === 'run' ? `${window.fmtPaceMin(60 / v)} /km` : `${v.toFixed(1)} km/u`;
    };

    function fmtDuration(sec) {
        sec = Math.round(sec || 0);
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        return h > 0
            ? `${h}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`
            : `${m}:${s.toString().padStart(2, '0')}`;
    }

    window.activityExtraInfo = function (act) {
        const s = act.summary || {};
        let out = '';
        if (s.type === 'run' && parseFloat(s.avgSpeed) > 0) out += ` • ${window.fmtSpeed(s.avgSpeed, 'run')}`;
        if (s.avgHr) out += ` • ♥ ${s.avgHr}`;
        return out;
    };

    // ------------------------------------------------------------------
    // 3. DASHBOARD-KAART "HARDLOPEN"
    // ------------------------------------------------------------------
    window.updateRunDashboardCard = function (acts) {
        const el = document.getElementById('total-run');
        if (!el) return;
        const km = (acts || []).filter(isRun).reduce((t, a) => t + (parseFloat(a.summary.distanceKm) || 0), 0);
        el.innerText = km.toFixed(1);
    };

    // ------------------------------------------------------------------
    // 4. ANALYSE-TAB: sidebar-widgets, soort kiezen
    // ------------------------------------------------------------------
    const show = (el, on) => { if (el) el.classList.toggle('hidden', !on); };

    window.updateRideExtras = function (data, isExistingRide) {
        if (!data) return;
        const s = data.summary;
        const run = s.type === 'run';
        if (!isExistingRide) window.currentOpenActivity = null;

        const speedEl = document.getElementById('statSpeed');
        const maxEl = document.getElementById('statMaxSpeed');
        const powerEl = document.getElementById('statPower');

        if (speedEl) {
            speedEl.innerText = run ? window.fmtPaceMin(60 / parseFloat(s.avgSpeed)) : parseFloat(s.avgSpeed).toFixed(1);
            speedEl.closest('.stat-widget').querySelector('.stat-label').innerText = run ? 'Gem. tempo /km' : 'Gem. Snelheid';
        }
        if (maxEl) {
            maxEl.innerText = run ? window.fmtPaceMin(60 / parseFloat(s.maxSpeed)) : parseFloat(s.maxSpeed).toFixed(1);
            maxEl.closest('.stat-widget').querySelector('.stat-label').innerText = run ? 'Beste tempo /km' : 'Max Snelheid';
        }
        if (powerEl) show(powerEl.closest('.stat-widget'), !run);

        const hasHr = !!s.hasHr;
        show(document.getElementById('stat-hr-widget'), hasHr);
        show(document.getElementById('stat-maxhr-widget'), hasHr);
        if (hasHr) {
            document.getElementById('statAvgHr').innerText = s.avgHr;
            document.getElementById('statMaxHr').innerText = s.maxHr;
        }

        const sel = document.getElementById('sport-select');
        if (sel) sel.value = run ? 'run' : 'ride';
    };

    // Soort aanpassen (nieuwe upload: alleen in het scherm; opgeslagen rit: ook in de database)
    window.setCurrentSport = async function (sport) {
        if (typeof currentRideData === 'undefined' || !currentRideData) return;
        const s = currentRideData.summary;
        const u = currentRideData.uiData;
        if (s.type === sport) return;

        s.type = sport;
        s.segments = calculateFastestSegments(u.distances, u.times, sport === 'run');

        updateSegmentsUI(s.segments);
        updateChart(u.distances, u.elevations, u.speeds, u.powers, u.hr, sport);
        const act = window.currentOpenActivity;
        window.updateRideExtras(currentRideData, !!act);

        if (act) {
            try {
                Object.assign(act.summary, s);
                await window.supabaseAuth.updateActivitySummary(act.id, act.summary);
                if (window.populateRideSummary) window.populateRideSummary(act);
                if (window.showToast) window.showToast(sport === 'run' ? 'Gemarkeerd als hardloopsessie' : 'Gemarkeerd als fietsrit', 'success');
            } catch (e) {
                console.error(e);
                if (window.showToast) window.showToast('Opslaan van de soort is mislukt.', 'error');
            }
        }
    };

    // ------------------------------------------------------------------
    // 5. RIT-OVERZICHT: tempo, hartslag, zones
    // ------------------------------------------------------------------
    function renderZoneBars(el, secs) {
        const bounds = window.getZoneBounds();
        const total = secs.reduce((a, b) => a + b, 0) || 1;
        el.innerHTML = ZONES.map((z, i) => {
            const pct = (secs[i] / total) * 100;
            return `
            <div class="hr-zone-row ${z.n === 2 ? 'hr-zone-2' : ''}">
                <div class="hr-zone-label"><strong>Z${z.n}</strong> <span class="sub-text">${z.name}</span><br>
                    <small class="sub-text">${bounds[i].lo}–${bounds[i].hi} bpm</small></div>
                <div class="hr-zone-bar-wrap"><div class="hr-zone-bar" style="width:${pct.toFixed(1)}%; background:${z.color};"></div></div>
                <div class="hr-zone-time"><strong>${fmtDuration(secs[i])}</strong><br><small class="sub-text">${Math.round(pct)}%</small></div>
            </div>`;
        }).join('');
    }

    function decorateSummary(act) {
        if (!act || !act.summary) return;
        window.currentOpenActivity = act;
        const s = act.summary;
        const run = s.type === 'run';
        const setLabel = (valId, txt) => {
            const box = document.getElementById(valId)?.closest('.summary-stat-box');
            if (box) box.querySelector('.label').innerText = txt;
        };

        if (run) {
            setLabel('sum-avg', 'Gem. tempo');
            document.getElementById('sum-avg').innerHTML = `${window.fmtPaceMin(60 / parseFloat(s.avgSpeed))} <small>/km</small>`;
            setLabel('sum-max', 'Beste tempo');
            document.getElementById('sum-max').innerHTML = `${window.fmtPaceMin(60 / parseFloat(s.maxSpeed))} <small>/km</small>`;
        } else {
            setLabel('sum-avg', 'Gem. Snelheid');
            setLabel('sum-max', 'Max Snelheid');
        }
        show(document.getElementById('sum-power')?.closest('.summary-stat-box'), !run);

        // Hartslag
        const hasHr = !!s.hasHr;
        show(document.getElementById('sum-hr-box'), hasHr);
        show(document.getElementById('sum-maxhr-box'), hasHr);
        const hrSection = document.getElementById('sum-hr-section');
        show(hrSection, hasHr);
        if (hasHr) {
            document.getElementById('sum-hr').innerHTML = `${s.avgHr} <small>bpm</small>`;
            document.getElementById('sum-maxhr').innerHTML = `${s.maxHr} <small>bpm</small>`;

            const { max } = window.getHrSettings();
            let secs = s.hrZones || [0, 0, 0, 0, 0];
            // Verse parse van het GPX-bestand? Dan rekenen we de zones met je huidige max. hartslag
            if (typeof currentRideData !== 'undefined' && currentRideData && currentRideData.summary === s
                && currentRideData.uiData.hr && currentRideData.uiData.hr.length) {
                secs = window.computeZoneSeconds(currentRideData.uiData.hr, currentRideData.uiData.times, max);
            }
            renderZoneBars(document.getElementById('sum-hr-zones'), secs);
        }

        // Beste afstanden voor hardlopen (1 / 5 / 10 km i.p.v. 5-km-sprints)
        if (run) {
            const box = document.getElementById('sum-segments');
            const segs = (s.segments || []);
            const pick = [1, 5, 10].map(k => segs.find(x => x.distance === k)).filter(Boolean);
            const show3 = pick.length ? pick : segs.slice(0, 3);
            box.innerHTML = show3.length
                ? show3.map(x => `<div class="summary-segment-item"><strong>Snelste ${x.distance} km</strong><span class="primary-text">${fmtDuration(x.timeMs / 1000)} (${window.fmtSpeed(x.speed, 'run')})</span></div>`).join('')
                : '<p class="sub-text">Geen segmenten berekend voor deze run.</p>';
        }

        const btn = document.getElementById('sum-sport-btn');
        if (btn) btn.innerText = run ? 'Dit was een fietsrit' : 'Dit was een hardloopsessie';
        updateZ2Button(act);
        try { renderRunDetail(act); } catch (e) { console.error(e); }
    }

    function updateZ2Button(act) {
        const b = document.getElementById('sum-z2-btn');
        if (!b) return;
        const run = !!(act && act.summary && act.summary.type === 'run');
        const eligible = run || !!(act && act.summary && act.summary.hasHr && act.summary.type !== 'route');
        show(b, eligible);
        if (!eligible) return;
        const w = run ? 'run' : 'rit';
        const v = act.summary.z2Run;
        b.innerText = v === true ? `✓ Zone 2-${w} (klik: toch geen zone 2)`
            : v === false ? `Geen zone 2-${w} (klik: wel zone 2)`
            : `Markeer als zone 2-${w}`;
    }

    window.toggleZone2ForOpenRide = function () {
        const act = window.currentOpenActivity;
        if (!act || !act.summary) return;
        window.setZone2Label(act.id, act.summary.z2Run === true ? false : true, act);
    };

    window.setZone2Label = async function (id, value, actHint) {
        const lists = [typeof allActivitiesCache !== 'undefined' ? allActivitiesCache : null, window.allActivitiesCache];
        // Zoek de rit in BEIDE caches (de cache kan tijdelijk leeg zijn na een dashboard-refresh)
        let act = null;
        for (const l of lists) { act = (l || []).find(a => a.id === id); if (act) break; }
        if (!act) act = actHint || (window.currentOpenActivity && window.currentOpenActivity.id === id ? window.currentOpenActivity : null);
        if (!act || !act.summary) {
            if (window.showToast) window.showToast('Zone 2-label: rit niet gevonden, ververs de pagina.', 'error');
            return;
        }
        const prev = act.summary.z2Run === undefined ? null : act.summary.z2Run;
        const next = prev === value ? null : value;

        const apply = v => {
            act.summary.z2Run = v;
            lists.forEach(l => (l || []).forEach(a => { if (a.id === id && a.summary) a.summary.z2Run = v; }));
            const open = window.currentOpenActivity;
            if (open && open.id === id && open.summary) open.summary.z2Run = v;
            if (typeof currentRideData !== 'undefined' && currentRideData && open && open.id === id) currentRideData.summary.z2Run = v;
            updateZ2Button(window.currentOpenActivity);
        };
        const refresh = () => {
            const chartEl = document.querySelector('.run-tab:not(.hidden)'); // welk run-subtabblad ook open staat
            if (chartEl && chartEl.offsetParent) window.updateRunningView({ keepInputs: true });
            if (window.updateCyclingView) window.updateCyclingView({ keepInputs: true, ifVisible: true });
        };
        // Reservekopie in de browser, zodat het label een F5 altijd overleeft
        const storeLocal = v => {
            try {
                const m = JSON.parse(localStorage.getItem('run_z2_labels') || '{}');
                m[id] = v; // true, false of null (= label weggehaald)
                localStorage.setItem('run_z2_labels', JSON.stringify(m));
            } catch (e) { /* negeren */ }
        };

        apply(next);
        storeLocal(next);
        refresh();
        try {
            await window.supabaseAuth.updateActivitySummary(id, { ...act.summary, z2Run: next });
        } catch (e) {
            console.error('Zone 2-label opslaan mislukt:', e);
            if (window.showToast) window.showToast('Label bewaard in je browser, maar niet in de database: ' + (e.message || e), 'error');
        }
    };

    // Na een herlaad: labels uit de browser terugzetten (en proberen alsnog in de database te krijgen)
    (function restoreZ2Labels() {
        let last = null;
        setInterval(() => {
            const cache = typeof allActivitiesCache !== 'undefined' ? allActivitiesCache : null;
            if (!cache || !cache.length || cache === last) return;
            last = cache;
            let map;
            try { map = JSON.parse(localStorage.getItem('run_z2_labels') || '{}'); } catch (e) { return; }
            const fix = cache.filter(a => a.summary && map[a.id] !== undefined && (a.summary.z2Run === undefined ? null : a.summary.z2Run) !== map[a.id]);
            if (!fix.length) return;
            fix.forEach(a => { a.summary.z2Run = map[a.id]; });
            const chartEl = document.querySelector('.run-tab:not(.hidden)'); // welk run-subtabblad ook open staat
            if (chartEl && chartEl.offsetParent) window.updateRunningView({ keepInputs: true });
            if (window.updateCyclingView) window.updateCyclingView({ keepInputs: true, ifVisible: true });
            fix.forEach(a => Promise.resolve(window.supabaseAuth.updateActivitySummary(a.id, { ...a.summary })).catch(() => {}));
        }, 1000);
    })();
    
    const _origPopulate = window.populateRideSummary;
    window.populateRideSummary = function (act) {
        if (_origPopulate) _origPopulate(act);
        decorateSummary(act);
    };

    window.toggleSportForOpenRide = function () {
        const act = window.currentOpenActivity;
        if (!act) return;
        window.setCurrentSport(act.summary.type === 'run' ? 'ride' : 'run');
    };

    // ------------------------------------------------------------------
    // 6. TAB "HARDLOPEN"
    // ------------------------------------------------------------------
    let runCharts = {};

    // Grafiekteksten leesbaar maken in elk thema (Chart.js gebruikt standaard donkergrijs)
    function applyChartTheme() {
        if (typeof Chart === 'undefined') return;
        const cs = getComputedStyle(document.documentElement);
        const txt = (cs.getPropertyValue('--text-nav') || '').trim() || '#94a3b8';
        Chart.defaults.color = txt;
        Chart.defaults.borderColor = 'rgba(148,163,184,0.18)';
        Chart.defaults.font.family = "'Inter', -apple-system, sans-serif";
        Chart.defaults.font.size = 12;
        Chart.defaults.plugins.legend.position = 'bottom';
        Chart.defaults.plugins.legend.labels.usePointStyle = true;
        Chart.defaults.plugins.legend.labels.boxWidth = 8;
        Chart.defaults.plugins.legend.labels.padding = 16;
        Chart.defaults.plugins.tooltip.padding = 10;
        Chart.defaults.plugins.tooltip.backgroundColor = 'rgba(2,6,23,0.92)';
        Chart.defaults.plugins.tooltip.titleColor = '#F8FAFC';
        Chart.defaults.plugins.tooltip.bodyColor = '#E2E8F0';
        Chart.defaults.plugins.tooltip.borderColor = 'rgba(148,163,184,0.3)';
        Chart.defaults.plugins.tooltip.borderWidth = 1;
    }
    applyChartTheme();
    // Bij themawissel opnieuw instellen en grafieken opnieuw tekenen
    new MutationObserver(() => {
        applyChartTheme();
        const v = document.getElementById('view-running');
        if (v && !v.classList.contains('hidden')) window.updateRunningView({ keepInputs: true });
    }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // Subtabs binnen "Hardlopen"
    window.switchRunTab = function (name) {
        document.querySelectorAll('.run-tab').forEach(el => el.classList.toggle('hidden', el.id !== 'run-tab-' + name));
        document.querySelectorAll('.run-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.runTab === name));
        try { localStorage.setItem('run_tab', name); } catch (e) { /* negeren */ }
        // Grafieken in een verborgen tab hebben geen breedte gehad; nu opnieuw meten
        requestAnimationFrame(() => Object.values(runCharts).forEach(c => { if (c) c.resize(); }));
    };
    document.addEventListener('DOMContentLoaded', () => {
        let saved = 'overview';
        try { saved = localStorage.getItem('run_tab') || 'overview'; } catch (e) { /* negeren */ }
        if (!document.getElementById('run-tab-' + saved)) saved = 'overview';
        window.switchRunTab(saved);
    });

    // Toon/verberg de handmatige invoer en vul die met de huidige grenzen
    window.onHrModeChange = function () {
        const custom = document.getElementById('hr-mode-select').value === 'custom';
        document.getElementById('hr-custom-box').classList.toggle('hidden', !custom);
        document.getElementById('hr-max-input').closest('label').classList.toggle('hidden', custom);
    };

    function fillHrInputs() {
        const st = window.getHrSettings();
        document.getElementById('hr-mode-select').value = st.mode;
        document.getElementById('hr-max-input').value = st.max;
        document.getElementById('hr-rest-input').value = st.rest;
        document.getElementById('hr-custom-max').value = st.max;
        const b = window.getZoneBounds();
        for (let i = 0; i < 5; i++) document.getElementById('hr-z' + (i + 1) + '-lo').value = b[i].lo;
        window.onHrModeChange();
    }

    window.saveHrSettings = function () {
        const mode = document.getElementById('hr-mode-select').value;
        const rest = parseInt(document.getElementById('hr-rest-input').value, 10);
        const restOk = rest > 20 && rest < 120 ? rest : 60;

        if (mode === 'auto') {
            const max = parseInt(document.getElementById('hr-max-input').value, 10);
            if (!(max >= 120 && max <= 230)) { alert('Vul een max. hartslag in tussen 120 en 230.'); return; }
            if (!storeHrSettings({ max, rest: restOk, mode: 'auto' })) { alert('Opslaan in de browser is mislukt (is opslag geblokkeerd?).'); return; }
        } else {
            const max = parseInt(document.getElementById('hr-custom-max').value, 10);
            const bounds = [1, 2, 3, 4, 5].map(n => parseInt(document.getElementById('hr-z' + n + '-lo').value, 10));
            if (!(max >= 120 && max <= 230)) { alert('Vul een max. hartslag in tussen 120 en 230.'); return; }
            if (bounds.some(v => !(v > 30)) || bounds.some((v, i) => i > 0 && v <= bounds[i - 1]) || bounds[4] >= max) {
                alert('De ondergrenzen moeten oplopend zijn (zone 1 < zone 2 < … < zone 5) en onder je max. hartslag liggen.');
                return;
            }
            if (!storeHrSettings({ max, rest: restOk, mode: 'custom', bounds })) { alert('Opslaan in de browser is mislukt (is opslag geblokkeerd?).'); return; }
        }
        fillHrInputs();
        renderZoneRanges();
        if (window.showToast) window.showToast('Hartslagzones opgeslagen, ritten worden bijgewerkt…', 'success');
        window.syncActivityZones();
    };

    window.resetHrZones = function () {
        const st = window.getHrSettings();
        storeHrSettings({ max: st.max, rest: st.rest, mode: 'auto' });
        fillHrInputs();
        renderZoneRanges();
        window.syncActivityZones();
    };

    function renderZoneRanges() {
        const b = window.getZoneBounds();
        const el = document.getElementById('hr-zone-ranges');
        if (!el) return;
        el.innerHTML = ZONES.map((z, i) => `<div class="hr-chip" style="border-color:${z.color};"><strong style="color:${z.color};">Z${z.n}</strong> ${b[i].lo}–${b[i].hi} bpm</div>`).join('');
    }

    function weekStart(d) {
        const x = new Date(d);
        x.setHours(0, 0, 0, 0);
        x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // maandag
        return x;
    }

    // Meerdere aanroepen vlak na elkaar (tabwissel, sync, themawissel) worden samengevoegd
    let runViewBusy = false, runViewPending = null;
    window.updateRunningView = async function (opts) {
        if (runViewBusy) { runViewPending = Object.assign({}, runViewPending || {}, opts || {}); return; }
        runViewBusy = true;
        try { await renderRunningView(opts); }
        catch (e) { console.error('Hardloop-weergave mislukt', e); }
        finally {
            runViewBusy = false;
            if (runViewPending) { const p = runViewPending; runViewPending = null; window.updateRunningView(p); }
        }
    };

    async function renderRunningView(opts) {
        if (!window.supabaseAuth || !window.supabaseAuth.getCurrentUser()) return;
        if (!allActivitiesCache) allActivitiesCache = await window.supabaseAuth.listActivities();

        if (!(opts && opts.keepInputs)) fillHrInputs();
        renderZoneRanges();

        // Runs sorteren (GPX-bestanden worden hier NIET meer opgehaald: syncActivityZones doet dat
        // op de achtergrond en slaat het resultaat op, zodat het maar één keer hoeft)
        const runs = allActivitiesCache.filter(isRun)
            .sort((a, b) => new Date(b.summary.rideDate) - new Date(a.summary.rideDate));

        // --- Totalen ---
        const now = new Date();
        const wk = weekStart(now);
        const d30 = new Date(now.getTime() - 30 * 86400000);
        let weekKm = 0, km30 = 0, totalKm = 0, totalSec = 0, hrSum = 0, hrN = 0;
        runs.forEach(a => {
            const d = new Date(a.summary.rideDate);
            const km = parseFloat(a.summary.distanceKm) || 0;
            totalKm += km;
            totalSec += a.summary.durationSec || 0;
            if (d >= wk) weekKm += km;
            if (d >= d30) km30 += km;
            if (a.summary.avgHr) { hrSum += a.summary.avgHr; hrN++; }
        });
        document.getElementById('run-week-km').innerText = weekKm.toFixed(1);
        document.getElementById('run-30d-km').innerText = km30.toFixed(1);
        document.getElementById('run-count').innerText = runs.length;
        document.getElementById('run-avg-pace').innerText = totalKm > 0 ? window.fmtPaceMin((totalSec / 60) / totalKm) : '–';
        document.getElementById('run-avg-hr').innerText = hrN ? Math.round(hrSum / hrN) : '–';

        // --- Beste prestaties ---
        const targets = [1, 2, 3, 5, 10, 15, 21.1];
        const bestEl = document.getElementById('run-best-efforts');
        const rows = [];
        targets.forEach(k => {
            let best = null;
            runs.forEach(a => {
                const seg = (a.summary.segments || []).find(x => x.distance === k);
                if (seg && (!best || seg.timeMs < best.seg.timeMs)) best = { seg, act: a };
            });
            if (best) rows.push({ k, ...best });
        });
        bestEl.innerHTML = '';
        if (!rows.length) {
            bestEl.innerHTML = '<div class="empty-state">Nog geen hardloopsessies. Upload een GPX van je Forerunner of markeer een bestaande rit hieronder als run.</div>';
        } else {
            rows.forEach(r => {
                const div = document.createElement('div');
                div.className = 'dash-list-item run-row clickable';
                div.innerHTML = `
                    <div class="run-row-left">
                        <strong>${r.k === 5 ? '★ ' : ''}${r.k} km</strong>
                        <small class="sub-text">${new Date(r.act.summary.rideDate).toLocaleDateString('nl-NL')} • ${escapeHtml(r.act.fileName)}</small>
                    </div>
                    <div class="run-row-right">
                        <strong class="run-row-main">${fmtDuration(r.seg.timeMs / 1000)}</strong>
                        <small class="sub-text">${window.fmtSpeed(r.seg.speed, 'run')}</small>
                    </div>`;
                div.addEventListener('click', () => { window.switchTab('analysis'); window.openRide(r.act); });
                bestEl.appendChild(div);
            });
        }

        // --- Grafiek 1: weekvolume + zone 2 ---
        const weeks = [];
        for (let i = 11; i >= 0; i--) {
            const w = new Date(wk); w.setDate(w.getDate() - i * 7);
            weeks.push({ start: w, km: 0, z2: 0 });
        }
        runs.forEach(a => {
            const d = new Date(a.summary.rideDate);
            const w = weeks.find(x => d >= x.start && d < new Date(x.start.getTime() + 7 * 86400000));
            if (!w) return;
            w.km += parseFloat(a.summary.distanceKm) || 0;
            if (a.summary.hrZones && window.isZone2Run(a)) w.z2 += (a.summary.hrZones[0] + a.summary.hrZones[1]) / 60;
        });
        if (runCharts.weekly) runCharts.weekly.destroy();
        const weeklyCtx = document.getElementById('runWeeklyChart');
        if (weeklyCtx) {
            runCharts.weekly = new Chart(weeklyCtx, {
                data: {
                    labels: weeks.map(w => w.start.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })),
                    datasets: [
                        { type: 'bar', label: 'Afstand (km)', data: weeks.map(w => +w.km.toFixed(1)), backgroundColor: 'rgba(0,240,255,0.6)', borderRadius: 6, yAxisID: 'y', order: 2 },
                        { type: 'line', label: 'Zone 1–2 (min)', data: weeks.map(w => Math.round(w.z2)), borderColor: '#22c55e', backgroundColor: '#22c55e', tension: 0.3, yAxisID: 'y1', order: 1 }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false, animation: false,
                    scales: {
                        y: { beginAtZero: true, title: { display: true, text: 'km' } },
                        y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'min Z1–2' } }
                    }
                }
            });
        }

        // --- Grafiek 2: tempo vs hartslag (laatste 20 runs met hartslag) ---
        const hrRuns = runs.filter(a => window.isZone2Run(a) && a.summary.avgHr && parseFloat(a.summary.avgSpeed) > 0).slice(0, 20).reverse();
        const effEmpty = document.getElementById('run-eff-empty');
        if (effEmpty) effEmpty.classList.toggle('hidden', hrRuns.length > 0);
        if (runCharts.eff) runCharts.eff.destroy();
        const effCtx = document.getElementById('runEfficiencyChart');
        if (effCtx) {
            runCharts.eff = new Chart(effCtx, {
                type: 'line',
                data: {
                    labels: hrRuns.map(a => new Date(a.summary.rideDate).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })),
                    datasets: [
                        { label: 'Gem. tempo (min/km)', data: hrRuns.map(a => 60 / parseFloat(a.summary.avgSpeed)), borderColor: '#00F0FF', backgroundColor: '#00F0FF', tension: 0.3, yAxisID: 'y' },
                        { label: 'Gem. hartslag (bpm)', data: hrRuns.map(a => a.summary.avgHr), borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0.3, yAxisID: 'y1' }
                    ]
                },
                options: {
                    responsive: true, maintainAspectRatio: false, animation: false,
                    scales: {
                        y: { reverse: true, title: { display: true, text: 'min/km' }, ticks: { callback: v => window.fmtPaceMin(v) } },
                        y1: { position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'bpm' } }
                    },
                    plugins: {
                        tooltip: { callbacks: { label: c => c.dataset.yAxisID === 'y' ? `Tempo: ${window.fmtPaceMin(c.parsed.y)} /km` : `Hartslag: ${c.parsed.y} bpm` } }
                    }
                }
            });
        }

        // --- Grafiek 3: % van elke run in zone 2 (laatste 30 runs met hartslagzones) ---
        const pctRuns = runs.filter(a => z2Share(a) !== null).slice(0, 30).reverse();
        const pctEmpty = document.getElementById('run-z2pct-empty');
        if (pctEmpty) pctEmpty.classList.toggle('hidden', pctRuns.length > 0);
        if (runCharts.z2pct) runCharts.z2pct.destroy();
        const pctCtx = document.getElementById('runZ2PctChart');
        if (pctCtx) {
            const colorOf = a => a.summary.z2Run === true ? '#22c55e' : a.summary.z2Run === false ? 'rgba(239,68,68,0.65)' : 'rgba(148,163,184,0.55)';
            runCharts.z2pct = new Chart(pctCtx, {
                type: 'bar',
                data: {
                    labels: pctRuns.map(a => new Date(a.summary.rideDate).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' })),
                    datasets: [{
                        label: '% in zone 1–2',
                        data: pctRuns.map(a => Math.round(z2Share(a))),
                        backgroundColor: pctRuns.map(colorOf),
                        borderRadius: 6
                    }]
                },
                options: {
                    responsive: true, maintainAspectRatio: false, animation: false,
                    scales: { y: { min: 0, max: 100, title: { display: true, text: '% van de rit in zone 1–2' }, ticks: { callback: v => v + '%' } } },
                    plugins: {
                        legend: { display: false },
                        tooltip: {
                            callbacks: {
                                title: items => { const a = pctRuns[items[0].dataIndex]; return `${a.fileName} • ${new Date(a.summary.rideDate).toLocaleDateString('nl-NL')}`; },
                                label: c => {
                                    const a = pctRuns[c.dataIndex];
                                    return `${c.parsed.y}% in zone 1–2 (${fmtDuration(a.summary.hrZones[0] + a.summary.hrZones[1])})`;
                                },
                                afterLabel: c => {
                                    const v = pctRuns[c.dataIndex].summary.z2Run;
                                    return v === true ? 'Gelabeld: zone 2-run' : v === false ? 'Gelabeld: geen zone 2-run' : 'Nog niet gelabeld';
                                }
                            }
                        }
                    }
                }
            });
        }

        // --- Lijst met runs ---
        const listEl = document.getElementById('run-list');
        listEl.innerHTML = '';
        const listFrag = document.createDocumentFragment();
        if (!runs.length) {
            listEl.innerHTML = '<div class="empty-state">Nog geen runs.</div>';
        } else {
            runs.slice(0, 50).forEach(a => {
                const s = a.summary;
                const share = z2Share(a);
                const v = s.z2Run;
                const load = loadOf(a);
                const chips = [
                    new Date(s.rideDate).toLocaleDateString('nl-NL'),
                    fmtDuration(s.durationSec),
                    s.avgHr ? `♥ ${s.avgHr} (max ${s.maxHr})` : null,
                    share !== null ? `${Math.round(share)}% in Z1–2` : null,
                    load !== null ? `Belasting ${load}` : null
                ].filter(Boolean).map(x => `<span class="run-chip">${x}</span>`).join('');
                const div = document.createElement('div');
                div.className = 'dash-list-item run-item clickable';
                div.innerHTML = `
                    <div class="run-item-top">
                        <strong class="run-item-title">${escapeHtml(a.fileName)}</strong>
                        <div class="run-row-right">
                            <strong class="run-row-main">${parseFloat(s.distanceKm).toFixed(2)} km</strong>
                            <small class="sub-text">${window.fmtSpeed(s.avgSpeed, 'run')}</small>
                        </div>
                    </div>
                    <div class="run-chips">${chips}</div>
                    <div class="run-item-actions">
                        <button type="button" class="btn-secondary btn-small z2-btn ${v === true ? 'is-yes' : ''}" data-v="1">Zone 2</button>
                        <button type="button" class="btn-secondary btn-small z2-btn ${v === false ? 'is-no' : ''}" data-v="0">Geen zone 2</button>
                        <button type="button" class="btn-secondary btn-small" onclick="window.forceResyncRun('${a.id}')">Synchroniseren</button>
                    </div>`;
                div.addEventListener('click', () => { window.switchTab('analysis'); window.openRide(a); });
                div.querySelectorAll('.z2-btn').forEach(b => b.addEventListener('click', e => {
                    e.stopPropagation();
                    window.setZone2Label(a.id, b.dataset.v === '1');
                }));
                listFrag.appendChild(div);
            });
            listEl.appendChild(listFrag);
        }

        try { renderRunExtras(runs, wk, !(opts && opts.keepInputs)); } catch (e) { console.error('Extra\'s renderen mislukt', e); }

        // (Zone-sync gebeurt op de achtergrond na inloggen en bij het wijzigen van de hartslagzones)
    }

    // ------------------------------------------------------------------
    // 7. BESTAANDE RITTEN DIE EIGENLIJK RUNS ZIJN OMZETTEN
    // ------------------------------------------------------------------
    let runCandidates = [];

    window.findRunCandidates = function () {
        const box = document.getElementById('run-candidates');
        runCandidates = (allActivitiesCache || []).filter(a =>
            isRide(a) && parseFloat(a.summary.avgSpeed) > 0 && parseFloat(a.summary.avgSpeed) <= 15 && parseFloat(a.summary.maxSpeed) <= 30
        );
        if (!runCandidates.length) {
            box.innerHTML = '<div class="empty-state">Geen verdachte ritten gevonden (gem. snelheid ≤ 15 km/u).</div>';
            return;
        }
        box.innerHTML = runCandidates.map((a, i) => `
            <label class="dash-list-item run-row clickable">
                <input type="checkbox" class="list-checkbox run-cand-check" data-i="${i}" checked>
                <div style="margin-left:16px; display:flex; flex-direction:column;">
                    <strong style="color:var(--text-main);">${escapeHtml(a.fileName)}</strong>
                    <small class="sub-text">${new Date(a.summary.rideDate).toLocaleDateString('nl-NL')} • ${parseFloat(a.summary.distanceKm).toFixed(1)} km • ${parseFloat(a.summary.avgSpeed).toFixed(1)} km/u gem.</small>
                </div>
            </label>`).join('') +
            '<button class="btn-primary margin-top" onclick="convertCheckedToRuns()">Markeer selectie als hardloopsessie</button>';
    };

    window.convertCheckedToRuns = async function () {
        const checked = [...document.querySelectorAll('.run-cand-check:checked')].map(c => runCandidates[parseInt(c.dataset.i, 10)]);
        if (!checked.length) return;
        const btn = event.target;
        btn.disabled = true;
        let done = 0;
        for (const act of checked) {
            btn.innerText = `Bezig… (${done}/${checked.length})`;
            try {
                const blob = await window.supabaseAuth.getActivityFile(act.id);
                const text = await blob.text();
                // Opnieuw parsen als run: geeft ook hartslag, zones en run-segmenten (1/5/10 km)
                const data = parseGPXData(text, act.fileName, true, 'run');
                if (!data) continue;
                ['z2Run', 'shoe'].forEach(k => { if (act.summary[k] !== undefined) data.summary[k] = act.summary[k]; });
                await window.supabaseAuth.updateActivitySummary(act.id, data.summary);
                act.summary = data.summary;
                done++;
            } catch (e) { console.error('Omzetten mislukt voor', act.fileName, e); }
        }
        if (window.showToast) window.showToast(`${done} rit(ten) omgezet naar hardlopen`, 'success');
        window.updateRunningView();
        document.getElementById('run-candidates').innerHTML = '';
    };

    // ------------------------------------------------------------------
    // 7b. HARTSLAGZONES OP DE KAART (aanvinkbaar bij ritten/runs met hartslag)
    // ------------------------------------------------------------------
    let hrZoneLayer = null;

    function hrZonesWanted() {
        const cb = document.getElementById('hr-zones-toggle');
        return !!(cb && cb.checked);
    }

    function currentHasHr() {
        return typeof currentRideData !== 'undefined' && currentRideData && currentRideData.uiData
            && currentRideData.uiData.hr && currentRideData.uiData.hr.length > 1
            && currentRideData.uiData.hr.length === currentRideData.uiData.latlngs.length;
    }

    window.removeHrZoneLayer = function () {
        if (hrZoneLayer && typeof map !== 'undefined' && map) map.removeLayer(hrZoneLayer);
        hrZoneLayer = null;
        if (typeof polyline !== 'undefined' && polyline) polyline.setStyle({ opacity: 1 });
    };

    function renderHrZoneLegend() {
        const el = document.getElementById('hr-zones-legend');
        if (!el) return;
        const b = window.getZoneBounds();
        el.innerHTML = ZONES.map((z, i) => `<div class="hr-chip" style="border-color:${z.color};"><strong style="color:${z.color};">Z${z.n}</strong> ${b[i].lo}–${b[i].hi} bpm</div>`).join('');
    }

    // Tekent de route opnieuw, in stukken gekleurd naar de zone van elk punt
    window.refreshHrZoneLayer = function () {
        const wrap = document.getElementById('hr-zones-toggle-wrap');
        const legend = document.getElementById('hr-zones-legend');
        const hasHr = currentHasHr();
        if (wrap) wrap.classList.toggle('hidden', !hasHr);

        window.removeHrZoneLayer();
        const on = hasHr && hrZonesWanted();
        if (legend) legend.classList.toggle('hidden', !on);
        if (!on || typeof map === 'undefined' || !map) return;
        // Tijdens het afspelen blijft de oranje groeilijn zichtbaar; de zones komen terug bij stoppen
        if (typeof isPlaying !== 'undefined' && isPlaying) return;

        const ll = currentRideData.uiData.latlngs;
        const hr = currentRideData.uiData.hr;
        const colors = ZONES.map(z => z.color);
        const group = L.layerGroup();

        let curZone = zoneIndex(hr[0] || 0);
        let path = [ll[0]];
        for (let i = 1; i < ll.length; i++) {
            const z = hr[i] ? zoneIndex(hr[i]) : curZone;
            path.push(ll[i]);
            if (z !== curZone) {
                L.polyline(path, { color: colors[curZone], weight: 5, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);
                path = [ll[i]];
                curZone = z;
            }
        }
        if (path.length > 1) L.polyline(path, { color: colors[curZone], weight: 5, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(group);

        hrZoneLayer = group.addTo(map);
        // De oranje basislijn blijft bestaan (nodig voor zoomen/afspelen), maar is onzichtbaar
        if (typeof polyline !== 'undefined' && polyline) polyline.setStyle({ opacity: 0 });
        if (typeof segmentLayer !== 'undefined' && segmentLayer) segmentLayer.bringToFront();
        renderHrZoneLegend();
    };

    // Zones tijdens het afspelen: de groeiende lijn krijgt per stuk de kleur van de zone
    let pbGroup = null, pbLive = null, pbIdx = 0, pbZone = 0, pbPath = [];

    window.resetPlaybackZones = function () {
        if (pbGroup && typeof map !== 'undefined' && map) map.removeLayer(pbGroup);
        pbGroup = null; pbLive = null; pbIdx = 0; pbPath = [];
    };

    // Geeft true terug als de zonekleuren de lijn tekenen (dan verbergt app.js de oranje lijn)
    window.updatePlaybackZones = function (idx) {
        if (!currentHasHr() || !hrZonesWanted() || typeof map === 'undefined' || !map) {
            if (pbGroup) window.resetPlaybackZones();
            return false;
        }
        const ll = currentRideData.uiData.latlngs;
        const hr = currentRideData.uiData.hr;
        const colors = ZONES.map(z => z.color);
        const mk = () => L.polyline(pbPath, { color: colors[pbZone], weight: 5, lineCap: 'round', lineJoin: 'round', interactive: false }).addTo(pbGroup);

        if (pbGroup && idx < pbIdx) window.resetPlaybackZones();   // opnieuw begonnen
        if (!pbGroup) {
            pbGroup = L.layerGroup().addTo(map);
            pbIdx = 0;
            pbZone = zoneIndex(hr[0] || 0);
            pbPath = [ll[0]];
            pbLive = mk();
        }
        for (let i = pbIdx + 1; i <= idx && i < ll.length; i++) {
            const z = hr[i] ? zoneIndex(hr[i]) : pbZone;
            pbPath.push(ll[i]);
            if (z !== pbZone) {
                pbLive.setLatLngs(pbPath);
                pbPath = [ll[i]];
                pbZone = z;
                pbLive = mk();
            }
        }
        pbIdx = Math.max(pbIdx, idx);
        pbLive.setLatLngs(pbPath);
        return true;
    };

    document.addEventListener('change', function (e) {
        if (e.target && e.target.id === 'hr-zones-toggle') { window.resetPlaybackZones(); window.refreshHrZoneLayer(); }
    });

    // ------------------------------------------------------------------
    // 8. ZONES AUTOMATISCH TOEPASSEN OP ALLE RITTEN
    // ------------------------------------------------------------------
    // Elke rit met hartslag bewaart zijn zone-tijden in de database (summary.hrZones) samen met
    // de zones waarmee die berekend zijn (summary.hrZonesSig). Wijkt dat af van je huidige
    // instelling? Dan halen we de GPX op, rekenen opnieuw en slaan het op.
    let zoneSyncRunning = false, zoneSyncAgain = false;

    function setSyncStatus(txt) {
        const el = document.getElementById('hr-sync-status');
        if (el) { el.innerText = txt; el.classList.toggle('hidden', !txt); }
    }

    // Marker van de laatste volledig geslaagde sync (zones + rekenmethode). Alleen als die afwijkt
    // van je huidige instellingen hoeven de ritten opnieuw doorgerekend te worden.
    const syncMarker = () => window.getZoneSig() + '|v' + window.METRICS_V;
    const getSyncDone = () => { try { return localStorage.getItem('zone_sync_marker'); } catch (e) { return null; } };
    const setSyncDone = m => { try { localStorage.setItem('zone_sync_marker', m); } catch (e) { /* negeren */ } };

    window.syncActivityZones = async function (force) {
        if (zoneSyncRunning) { zoneSyncAgain = true; return; }
        if (!window.supabaseAuth || !window.supabaseAuth.getCurrentUser || !window.supabaseAuth.getCurrentUser()) return;
        // Zone-instellingen ongewijzigd sinds de vorige sync: niets te doen
        if (!force && getSyncDone() === syncMarker()) return;
        zoneSyncRunning = true;
        let changed = 0, failed = 0, aborted = false;
        const noFile = [];
        try {
            do {
                zoneSyncAgain = false;
                failed = 0;
                if (!allActivitiesCache) allActivitiesCache = await window.supabaseAuth.listActivities();
                const sig = window.getZoneSig();
                const todo = allActivitiesCache
                    .filter(a => a.summary && (force || a.summary.hrZonesSig !== sig || a.summary.metricsV !== window.METRICS_V))
                    .sort((a, b) => (isRun(b) ? 1 : 0) - (isRun(a) ? 1 : 0)); // eerst de runs

                let done = 0, consecutiveFails = 0;
                for (const act of todo) {
                    if (zoneSyncAgain) break; // zones zijn intussen weer aangepast: opnieuw beginnen
                    setSyncStatus(`Zones toepassen op ritten… ${done}/${todo.length}`);
                    try {
                        const blob = await window.supabaseAuth.getActivityFile(act.id);
                        const text = await blob.text();
                        const fresh = parseGPXData(text, act.fileName, true, act.summary.type || null);
                        if (fresh && fresh.summary) {
                            const fs = fresh.summary;
                            const patch = {
                                hrZonesSig: window.getZoneSig(),
                                hrMaxUsed: fs.hrMaxUsed,
                                hrDrift: fs.hrDrift === undefined ? null : fs.hrDrift,
                                z2Speed: fs.z2Speed === undefined ? null : fs.z2Speed,
                                metricsV: window.METRICS_V
                            };
                            if (fs.hrZones) patch.hrZones = fs.hrZones;
                            // Max. snelheid van runs opnieuw (GPS-sprongen bij de start waren de oorzaak van te hoge waarden)
                            if (act.summary.type === 'run' && typeof fs.maxSpeed === 'number') patch.maxSpeed = fs.maxSpeed;
                            // Hoogtemeters van runs opnieuw (ruis in de GPS-hoogte telde mee)
                            if (act.summary.type === 'run' && typeof fs.elevationGain === 'number') patch.elevationGain = fs.elevationGain;
                            await window.supabaseAuth.updateActivitySummary(act.id, { ...act.summary, ...patch });
                            Object.assign(act.summary, patch);
                            // Andere cache (ui.js) en eventueel geopende rit meenemen
                            const other = (window.allActivitiesCache || []).find(x => x.id === act.id);
                            if (other && other.summary && other.summary !== act.summary) Object.assign(other.summary, patch);
                            const open = window.currentOpenActivity;
                            if (open && open.id === act.id) {
                                if (open.summary !== act.summary) Object.assign(open.summary, patch);
                                const el = document.getElementById('sum-hr-zones');
                                if (el && patch.hrZones) renderZoneBars(el, patch.hrZones);
                            }
                            changed++;
                            consecutiveFails = 0;
                        }
                    } catch (e) {
                        if (e && e.code === 'NO_FILE_DATA') {
                            // Geen GPX opgeslagen: niets om te herberekenen, dit is geen fout van de database
                            if (!noFile.includes(act.fileName)) noFile.push(act.fileName);
                            done++;
                            continue;
                        }
                        console.error('Zones bijwerken mislukt voor', act.fileName, e);
                        failed++;
                        // Database weigert updates? Dan niet alle ritten nutteloos blijven ophalen.
                        if (++consecutiveFails >= 3) { aborted = true; break; }
                    }
                    done++;
                }
            } while (zoneSyncAgain && !aborted);
        } catch (e) {
            console.error('Zone-sync mislukt', e);
            aborted = true;
        } finally {
            zoneSyncRunning = false;
            setSyncStatus('');
        }
        // Alleen als alles gelukt is onthouden we dat de zones toegepast zijn
        if (!failed && !aborted) setSyncDone(syncMarker());
        else if (window.showToast) window.showToast('Zones bijwerken is niet voor alle ritten gelukt (zie console).', 'error');
        if (noFile.length) {
            console.warn('Activiteiten zonder opgeslagen GPX-bestand (overgeslagen):', noFile);
            if (window.showToast) window.showToast(`${noFile.length} activiteit(en) zonder GPX-bestand overgeslagen: ${noFile.join(', ')}`, 'error', 8000);
        }
        if (changed) {
            if (window.showToast) window.showToast(`Zones toegepast op ${changed} rit(ten)`, 'success');
            // Grafieken (zone 2-tijd per week) verversen als het hardloop-tabblad openstaat
            const chartEl = document.querySelector('.run-tab:not(.hidden)'); // welk run-subtabblad ook open staat
            if (chartEl && chartEl.offsetParent) window.updateRunningView({ keepInputs: true });
            if (window.updateCyclingView) window.updateCyclingView({ keepInputs: true, ifVisible: true });
        }
    };

    // Na het inloggen één keer controleren of er ritten met oude zones zijn
    (function autoSyncOnStart() {
        let tries = 0;
        const t = setInterval(() => {
            tries++;
            const u = window.supabaseAuth && window.supabaseAuth.getCurrentUser && window.supabaseAuth.getCurrentUser();
            if (u) { clearInterval(t); setTimeout(() => window.syncActivityZones(), 2000); }
            else if (tries > 60) clearInterval(t);
        }, 1000);
    })();

    // ------------------------------------------------------------------
    // 9. EXTRA'S: statistieken per run, weekdoel, racevoorspeller, belasting,
    //    zone 2-voortgang, label-suggesties, splits
    // ------------------------------------------------------------------
    window.METRICS_V = 6; // ophogen = alle ritten krijgen vanzelf opnieuw hun statistieken

    // Hartslagdrift (efficiëntie 1e helft vs 2e helft, in %) en gemiddelde snelheid terwijl je in zone 2 zat.
    // Alleen stukken in beweging (gaten > 15 s tellen niet mee).
    window.computeRunMetrics = function (hr, times, distances) {
        const out = { hrDrift: null, z2Speed: null };
        if (!hr || hr.length < 2 || !times || !distances) return out;
        const b = window.getZoneBounds();
        const seg = [];
        for (let i = 1; i < hr.length; i++) {
            const dt = (times[i] - times[i - 1]) / 1000;
            const dd = distances[i] - distances[i - 1];
            if (!(dt > 0) || dt > 15 || !hr[i] || !(dd >= 0)) continue;
            seg.push({ dt, dd, hr: hr[i] });
        }
        const total = seg.reduce((s, x) => s + x.dt, 0);
        if (total >= 20 * 60) {
            let acc = 0;
            const h = [{ t: 0, d: 0, hs: 0 }, { t: 0, d: 0, hs: 0 }];
            seg.forEach(x => {
                const k = acc < total / 2 ? 0 : 1;
                acc += x.dt;
                h[k].t += x.dt; h[k].d += x.dd; h[k].hs += x.hr * x.dt;
            });
            const ef = k => (h[k].t > 0 && h[k].hs > 0) ? (h[k].d / (h[k].t / 3600)) / (h[k].hs / h[k].t) : null;
            const e1 = ef(0), e2 = ef(1);
            if (e1 && e2) out.hrDrift = Math.round(((e1 - e2) / e1) * 1000) / 10;
        }
        let t2 = 0, d2 = 0;
        seg.forEach(x => { if (x.hr < b[2].lo) { t2 += x.dt; d2 += x.dd; } }); // zone 1 + 2
        if (t2 >= 120 && d2 > 0) out.z2Speed = Math.round((d2 / (t2 / 3600)) * 10) / 10;
        return out;
    };

    const WEEK_MS = 7 * 86400000;
    const getRuns = () => ((typeof allActivitiesCache !== 'undefined' && allActivitiesCache) || []).filter(isRun);
    const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v === null || v === undefined ? d : v; } catch (e) { return d; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
    const fmtDay = d => new Date(d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'success'); };

    // Trainingsbelasting (Edwards): minuten in elke zone x zonenummer
    function loadOf(a) {
        const z = a && a.summary && a.summary.hrZones;
        return Array.isArray(z) ? Math.round(z.reduce((s, v, i) => s + (v / 60) * (i + 1), 0)) : null;
    }
    window.getRunLoad = loadOf;

    function mkChart(key, id, cfg) {
        if (runCharts[key]) { runCharts[key].destroy(); runCharts[key] = null; }
        const el = document.getElementById(id);
        if (el) runCharts[key] = new Chart(el, cfg);
    }

    function linTrend(ys) {
        const n = ys.length;
        if (n < 3) return null;
        const mx = (n - 1) / 2, my = ys.reduce((s, v) => s + v, 0) / n;
        let num = 0, den = 0;
        ys.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) * (x - mx); });
        const slope = den ? num / den : 0;
        return ys.map((_, x) => my + slope * (x - mx));
    }

    // Eigen velden (schoen, zone 2-label...) van meerdere ritten opslaan. Geeft het aantal mislukte terug.
    async function saveRunFields(acts, patch) {
        let fail = 0;
        for (const act of acts) {
            const old = {};
            Object.keys(patch).forEach(k => { old[k] = act.summary[k]; });
            const apply = vals => {
                Object.assign(act.summary, vals);
                (window.allActivitiesCache || []).forEach(x => { if (x.id === act.id && x.summary && x.summary !== act.summary) Object.assign(x.summary, vals); });
                const open = window.currentOpenActivity;
                if (open && open.id === act.id && open.summary !== act.summary) Object.assign(open.summary, vals);
            };
            apply(patch);
            try {
                await window.supabaseAuth.updateActivitySummary(act.id, { ...act.summary });
            } catch (e) {
                console.error(e);
                apply(old);
                fail++;
            }
        }
        return fail;
    }

    // Forceer een herberekening voor één run (handig als zone 2-procentie verkeerd staat)
    window.forceResyncRun = async function (id) {
        if (!window.supabaseAuth || !window.supabaseAuth.getCurrentUser()) return;
        // Zoek de rit in de cache
        let act = null;
        const lists = [typeof allActivitiesCache !== 'undefined' ? allActivitiesCache : null, window.allActivitiesCache];
        for (const l of lists) { act = (l || []).find(a => a.id === id); if (act) break; }
        if (!act || !act.summary) {
            if (window.showToast) window.showToast('Rit niet gevonden in cache, verfriss de pagina.', 'error');
            return;
        }
        const btn = event.target;
        if (btn) btn.innerText = "Bezig...";
        btn.disabled = true;
        try {
            const blob = await window.supabaseAuth.getActivityFile(act.id);
            const text = await blob.text();
            const fresh = parseGPXData(text, act.fileName, true, act.summary.type || null);
            if (fresh && fresh.summary) {
                // Update in beide caches
                Object.assign(act.summary, fresh.summary);
                lists.forEach(l => (l || []).forEach(a => { if (a.id === id && a.summary) a.summary.z2Run = fresh.summary.z2Run; }));
                const open = window.currentOpenActivity;
                if (open && open.id === id && open.summary) Object.assign(open.summary, fresh.summary);
                updateZ2Button(window.currentOpenActivity);
                // Update database alleen als duurtijd is gewijzigd (zoals bij openRide)
                const dbTime = act.summary.durationSec || 0;
                const realTime = fresh.summary.durationSec || 0;
                if (Math.abs(dbTime - realTime) > 60) {
                    await window.supabaseAuth.updateActivitySummary(act.id, fresh.summary);
                }
                if (window.showToast) window.showToast('Zone 2-data herberekend voor deze rit.', 'success');
            }
        } catch (e) {
            console.error('Resync mislukt:', e);
            if (window.showToast) window.showToast('Resync mislukt.', 'error');
        } finally {
            if (btn) btn.innerText = "Synchroniseren";
            btn.disabled = false;
        }
        if (window.updateRunningView) window.updateRunningView({ keepInputs: true });
    }

    function renderRunExtras(runs, wk, fill) {
        const weeks = [];
        for (let i = 11; i >= 0; i--) {
            const w = new Date(wk); w.setDate(w.getDate() - i * 7);
            weeks.push({ start: w, zs: [0, 0, 0, 0, 0], load: 0 });
        }
        runs.forEach(a => {
            const d = new Date(a.summary.rideDate);
            const w = weeks.find(x => d >= x.start && d < new Date(x.start.getTime() + WEEK_MS));
            if (!w) return;
            if (Array.isArray(a.summary.hrZones)) a.summary.hrZones.forEach((s, i) => { w.zs[i] += s / 60; });
            w.load += loadOf(a) || 0;
        });
        [
            () => renderGoals(runs, wk, fill),
            () => renderPredictor(runs),
            () => renderZoneWeeks(weeks),
            () => renderLoadWeeks(weeks),
            () => renderZ2Progress(runs),
            () => renderSuggest(runs)
        ].forEach(f => { try { f(); } catch (e) { console.error(e); } });
    }

    // ---------- Weekdoel + waarschuwing ----------
    window.saveRunGoals = function () {
        const km = Math.max(0, parseFloat(document.getElementById('goal-km-input').value) || 0);
        const z2 = Math.max(0, parseFloat(document.getElementById('goal-z2-input').value) || 0);
        if (!lsSet('run_goals', { km, z2 })) { alert('Opslaan in de browser is mislukt (is opslag geblokkeerd?).'); return; }
        toast('Weekdoel opgeslagen');
        window.updateRunningView({ keepInputs: true });
    };

    function renderGoals(runs, wk, fill) {
        const g = lsGet('run_goals', { km: 0, z2: 0 });
        if (fill) {
            const k = document.getElementById('goal-km-input'), z = document.getElementById('goal-z2-input');
            if (k) k.value = g.km || '';
            if (z) z.value = g.z2 || '';
        }
        const el = document.getElementById('run-goal-bars');
        if (!el) return;
        const sumKm = list => list.reduce((t, a) => t + (parseFloat(a.summary.distanceKm) || 0), 0);
        const weekRuns = runs.filter(a => new Date(a.summary.rideDate) >= wk);
        const km = sumKm(weekRuns);
        const z2 = weekRuns.filter(window.isZone2Run).reduce((t, a) => t + (((a.summary.hrZones || [0, 0])[0] || 0) + ((a.summary.hrZones || [0, 0])[1] || 0)) / 60, 0);
        const row = (label, val, goal, unit, color) => {
            const pct = goal > 0 ? Math.min(100, (val / goal) * 100) : 0;
            const valTxt = val.toFixed(unit === 'km' ? 1 : 0);
            const txt = goal > 0 ? `${valTxt} / ${goal} ${unit}${val >= goal ? ' ✓' : ''}` : `${valTxt} ${unit} (geen doel ingesteld)`;
            return `<div class="run-goal">
                <div class="run-goal-head"><strong>${label}</strong><span class="sub-text">${txt}</span></div>
                <div class="run-bar"><div class="run-bar-fill" style="width:${pct.toFixed(1)}%; background:${color};"></div></div></div>`;
        };
        el.innerHTML = row('Afstand deze week', km, g.km, 'km', '#00F0FF') + row('Zone 1–2 deze week', z2, g.z2, 'min', '#22c55e');

        // Volume stijgt snel? Laatste 7 dagen vs. gemiddelde van de 4 weken daarvoor
        const d7 = Date.now() - WEEK_MS;
        const t = a => new Date(a.summary.rideDate).getTime();
        const last7 = sumKm(runs.filter(a => t(a) >= d7));
        const prev = sumKm(runs.filter(a => t(a) < d7 && t(a) >= d7 - 4 * WEEK_MS)) / 4;
        const w = document.getElementById('run-load-warning');
        if (w) {
            const warn = prev > 0 && last7 > prev * 1.3 && last7 - prev >= 3;
            w.classList.toggle('hidden', !warn);
            if (warn) w.innerText = `⚠️ Je liep de afgelopen 7 dagen ${last7.toFixed(1)} km: ${Math.round((last7 / prev - 1) * 100)}% meer dan je gemiddelde van de 4 weken ervoor (${prev.toFixed(1)} km/week). Bouw rustig op om blessures te voorkomen.`;
        }
    }

    // ---------- Racevoorspeller (Riegel) ----------
    function renderPredictor(runs) {
        const el = document.getElementById('run-predictor');
        if (!el) return;
        const since = Date.now() - 120 * 86400000;
        const recent = runs.filter(a => new Date(a.summary.rideDate).getTime() >= since);
        const pool = recent.length ? recent : runs;
        const best = {};
        [3, 5, 10, 15, 21.1].forEach(k => pool.forEach(a => {
            const s = (a.summary.segments || []).find(x => x.distance === k);
            if (s && (!best[k] || s.timeMs < best[k].timeMs)) best[k] = { ...s, act: a };
        }));
        const baseK = [5, 10, 3, 15, 21.1].find(k => best[k]);
        if (!baseK) { el.innerHTML = '<div class="empty-state">Nog geen run van minstens 3 km om mee te rekenen.</div>'; return; }
        const base = best[baseK];
        const baseSec = base.timeMs / 1000;
        const targets = [{ k: 5, l: '5 km' }, { k: 10, l: '10 km' }, { k: 21.0975, l: 'Halve marathon' }, { k: 42.195, l: 'Marathon' }];
        el.innerHTML = targets.map(t => {
            const sec = baseSec * Math.pow(t.k / baseK, 1.06);
            return `<div class="dash-list-item run-row"><div class="run-row-left"><strong>${t.l}</strong></div>
                <div class="run-row-right"><strong class="run-row-main">${fmtDuration(sec)}</strong>
                <small class="sub-text">${window.fmtPaceMin(sec / 60 / t.k)} /km</small></div></div>`;
        }).join('') + `<p class="run-hint">Gebaseerd op je beste ${baseK} km (${fmtDuration(baseSec)}, ${fmtDay(base.act.summary.rideDate)})${recent.length ? ' van de laatste 120 dagen' : ''}, met de formule van Riegel. Voor de marathon is dit optimistisch als je weinig lange duurlopen doet.</p>`;
    }

    // ---------- Weekgrafieken: zoneverdeling + belasting ----------
    function renderZoneWeeks(weeks) {
        mkChart('zoneWeeks', 'runZoneWeeksChart', {
            type: 'bar',
            data: {
                labels: weeks.map(w => fmtDay(w.start)),
                datasets: ZONES.map((z, i) => ({ label: 'Z' + z.n, data: weeks.map(w => Math.round(w.zs[i])), backgroundColor: z.color }))
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, title: { display: true, text: 'minuten' } } }
            }
        });
        const last4 = weeks.slice(-4);
        const low = last4.reduce((t, w) => t + w.zs[0] + w.zs[1], 0);
        const all = last4.reduce((t, w) => t + w.zs.reduce((a, b) => a + b, 0), 0);
        const el = document.getElementById('run-zone-split');
        if (el) el.innerText = all > 0
            ? `Laatste 4 weken: ${Math.round((low / all) * 100)}% rustig (Z1–Z2) en ${Math.round(100 - (low / all) * 100)}% pittig (Z3–Z5). Een veelgebruikte richtlijn is ongeveer 80/20.`
            : 'Nog geen hartslagdata in de laatste 4 weken.';
    }

    function renderLoadWeeks(weeks) {
        const loads = weeks.map(w => Math.round(w.load));
        const avg = loads.map((_, i) => { const s = loads.slice(Math.max(0, i - 3), i + 1); return Math.round(s.reduce((a, b) => a + b, 0) / s.length); });
        mkChart('load', 'runLoadChart', {
            data: {
                labels: weeks.map(w => fmtDay(w.start)),
                datasets: [
                    { type: 'bar', label: 'Belasting', data: loads, backgroundColor: 'rgba(249,115,22,0.6)', borderRadius: 6, order: 2 },
                    { type: 'line', label: 'Gemiddelde laatste 4 weken', data: avg, borderColor: '#00F0FF', backgroundColor: '#00F0FF', tension: 0.3, order: 1 }
                ]
            },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { beginAtZero: true, title: { display: true, text: 'punten' } } } }
        });
    }

    // ---------- Zone 2-voortgang (alleen als zone 2-run gelabelde runs) ----------
    function renderZ2Progress(runs) {
        const z2Runs = runs.filter(window.isZone2Run).slice(0, 30).reverse();
        const empty = document.getElementById('run-z2prog-empty');
        if (empty) empty.classList.toggle('hidden', z2Runs.length > 0);
        const labels = list => list.map(a => fmtDay(a.summary.rideDate));
        const tooltipTitle = list => items => list[items[0].dataIndex].fileName;

        // 1. Aerobe efficiëntie: meter per minuut per hartslagslag
        const efRuns = z2Runs.filter(a => a.summary.avgHr && parseFloat(a.summary.avgSpeed) > 0);
        const ef = efRuns.map(a => +(((parseFloat(a.summary.avgSpeed) * 1000) / 60) / a.summary.avgHr).toFixed(3));
        const efTrend = linTrend(ef);
        mkChart('ef', 'runEfChart', {
            type: 'line',
            data: {
                labels: labels(efRuns),
                datasets: [
                    { label: 'Efficiëntie', data: ef, borderColor: '#22c55e', backgroundColor: '#22c55e', tension: 0.25 },
                    ...(efTrend ? [{ label: 'Trend', data: efTrend.map(v => +v.toFixed(3)), borderColor: 'rgba(148,163,184,0.8)', borderDash: [6, 6], pointRadius: 0 }] : [])
                ]
            },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { title: { display: true, text: 'm/min per bpm' } } }, plugins: { tooltip: { callbacks: { title: tooltipTitle(efRuns) } } } }
        });

        // 2. Hartslagdrift
        const drRuns = z2Runs.filter(a => typeof a.summary.hrDrift === 'number');
        const drColor = v => v <= 5 ? '#22c55e' : v <= 8 ? '#f97316' : '#ef4444';
        mkChart('drift', 'runDriftChart', {
            type: 'bar',
            data: { labels: labels(drRuns), datasets: [{ label: 'Drift (%)', data: drRuns.map(a => a.summary.hrDrift), backgroundColor: drRuns.map(a => drColor(a.summary.hrDrift)), borderRadius: 6 }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { y: { title: { display: true, text: '% drift' } } },
                plugins: { legend: { display: false }, tooltip: { callbacks: { title: tooltipTitle(drRuns), label: c => `Drift: ${c.parsed.y}%` } } }
            }
        });

        // 3. Tempo terwijl je in zone 2 zat
        const pRuns = z2Runs.filter(a => a.summary.z2Speed > 0);
        const pace = pRuns.map(a => +(60 / a.summary.z2Speed).toFixed(3));
        const pTrend = linTrend(pace);
        mkChart('z2pace', 'runZ2PaceChart', {
            type: 'line',
            data: {
                labels: labels(pRuns),
                datasets: [
                    { label: 'Tempo in zone 1–2', data: pace, borderColor: '#00F0FF', backgroundColor: '#00F0FF', tension: 0.25 },
                    ...(pTrend ? [{ label: 'Trend', data: pTrend, borderColor: 'rgba(148,163,184,0.8)', borderDash: [6, 6], pointRadius: 0 }] : [])
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { y: { reverse: true, title: { display: true, text: 'min/km' }, ticks: { callback: v => window.fmtPaceMin(v) } } },
                plugins: { tooltip: { callbacks: { title: tooltipTitle(pRuns), label: c => `${c.dataset.label}: ${window.fmtPaceMin(c.parsed.y)} /km` } } }
            }
        });
    }

    // ---------- Label-suggesties ----------
    const unlabeled = runs => runs.filter(a => (a.summary.z2Run === undefined || a.summary.z2Run === null) && z2Share(a) !== null);

    function renderSuggest(runs) {
        const el = document.getElementById('run-suggest-info');
        if (!el) return;
        const n = unlabeled(runs).length;
        el.innerText = n ? `${n} run(s) met hartslag hebben nog geen label.` : 'Alle runs met hartslag zijn gelabeld.';
        const btn = document.getElementById('run-suggest-btn');
        if (btn) btn.disabled = !n;
    }

    window.applyZ2Suggestions = async function () {
        const thr = parseFloat(document.getElementById('z2-suggest-threshold').value);
        if (!(thr > 0 && thr <= 100)) { alert('Vul een percentage in tussen 1 en 100.'); return; }
        const list = unlabeled(getRuns());
        const yes = list.filter(a => z2Share(a) >= thr);
        const no = list.filter(a => z2Share(a) < thr);
        if (!list.length) return;
        if (!confirm(`${yes.length} run(s) worden "zone 2-run" (≥ ${thr}% in zone 1–2) en ${no.length} run(s) "geen zone 2". Doorgaan?`)) return;
        const btn = document.getElementById('run-suggest-btn');
        if (btn) btn.disabled = true;
        const f1 = await saveRunFields(yes, { z2Run: true });
        const f2 = await saveRunFields(no, { z2Run: false });
        const fail = f1 + f2;
        toast(fail ? `${list.length - fail} gelabeld, ${fail} mislukt` : `${list.length} run(s) gelabeld`, fail ? 'error' : 'success');
        window.updateRunningView({ keepInputs: true });
    };

    // ---------- Detail van één run in het rit-overzicht: statistieken + kilometer-splits ----------
    function computeSplits(u) {
        const d = u.distances, t = u.times, hr = u.hr || [];
        if (!d || d.length < 2 || !t) return [];
        const mt = [0];
        for (let i = 1; i < d.length; i++) mt[i] = mt[i - 1] + Math.min(Math.max((t[i] - t[i - 1]) / 1000, 0), 15);
        const out = [];
        let boundary = 1, startMt = 0, startKm = 0, hrSum = 0, hrW = 0;
        for (let i = 1; i < d.length; i++) {
            const dt = mt[i] - mt[i - 1];
            while (d[i] >= boundary && d[i] > d[i - 1]) {
                const f = (boundary - d[i - 1]) / (d[i] - d[i - 1]);
                const tc = mt[i - 1] + f * (mt[i] - mt[i - 1]);
                out.push({ km: out.length + 1, len: 1, paceMin: (tc - startMt) / 60, hr: hrW > 0 ? Math.round(hrSum / hrW) : null });
                startMt = tc; startKm = boundary; hrSum = 0; hrW = 0;
                boundary++;
            }
            if (hr[i] && dt > 0) { hrSum += hr[i] * dt; hrW += dt; }
        }
        const rest = d[d.length - 1] - startKm;
        if (rest >= 0.2) out.push({ km: out.length + 1, len: rest, paceMin: ((mt[mt.length - 1] - startMt) / 60) / rest, hr: hrW > 0 ? Math.round(hrSum / hrW) : null, partial: true });
        return out.filter(x => isFinite(x.paceMin) && x.paceMin > 0);
    }

    function renderRunDetail(act) {
        const sec = document.getElementById('sum-splits-section');
        if (!sec) return;
        const s = act.summary || {};
        const run = s.type === 'run';
        const parts = [];
        if (typeof s.hrDrift === 'number') parts.push(`Hartslagdrift ${s.hrDrift.toFixed(1)}%`);
        const sh = z2Share(act);
        if (sh !== null) parts.push(`${Math.round(sh)}% in zone 1–2`);
        const ld = loadOf(act);
        if (ld !== null) parts.push(`Belasting ${ld}`);
        if (s.avgHr && parseFloat(s.avgSpeed) > 0) parts.push(`Efficiëntie ${(((parseFloat(s.avgSpeed) * 1000) / 60) / s.avgHr).toFixed(2)}`);

        const live = (typeof currentRideData !== 'undefined' && currentRideData && currentRideData.summary === s) ? currentRideData.uiData : null;
        const splits = run && live ? computeSplits(live) : [];

        show(sec, run && (parts.length > 0 || splits.length > 0));
        const m = document.getElementById('sum-run-metrics');
        if (m) m.innerText = parts.join(' • ');
        const body = document.getElementById('sum-splits-body');
        show(body, splits.length > 0);
        if (!splits.length) { if (runCharts.splits) { runCharts.splits.destroy(); runCharts.splits = null; } return; }

        const list = document.getElementById('sum-splits-list');
        if (list) {
            const paces = splits.map(x => x.paceMin);
            const lo = Math.min(...paces), hi = Math.max(...paces);
            list.innerHTML = splits.map(x => {
                const w = hi > lo ? 40 + 60 * (1 - (x.paceMin - lo) / (hi - lo)) : 100; // sneller = langere balk
                return `<div style="display:flex; align-items:center; gap:10px; margin:4px 0;">
                    <span class="sub-text" style="width:46px;">${x.partial && x.len < 0.95 ? x.len.toFixed(1) : x.km} km</span>
                    <div style="flex:1; height:8px; border-radius:4px; background:rgba(148,163,184,0.2);"><div style="height:100%; width:${w.toFixed(0)}%; background:#00F0FF; border-radius:4px;"></div></div>
                    <strong style="width:48px; text-align:right;">${window.fmtPaceMin(x.paceMin)}</strong>
                    <span class="sub-text" style="width:52px; text-align:right;">${x.hr ? '♥ ' + x.hr : ''}</span></div>`;
            }).join('');
        }
        mkChart('splits', 'sum-splits-chart', {
            type: 'line',
            data: {
                labels: splits.map(x => x.partial && x.len < 0.95 ? x.len.toFixed(1) : String(x.km)),
                datasets: [
                    { label: 'Tempo (min/km)', data: splits.map(x => +x.paceMin.toFixed(3)), borderColor: '#00F0FF', backgroundColor: '#00F0FF', tension: 0.25, yAxisID: 'y' },
                    { label: 'Hartslag (bpm)', data: splits.map(x => x.hr), borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0.25, yAxisID: 'y1' }
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: {
                    x: { title: { display: true, text: 'km' } },
                    y: { reverse: true, title: { display: true, text: 'min/km' }, ticks: { callback: v => window.fmtPaceMin(v) } },
                    y1: { position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'bpm' } }
                },
                plugins: { tooltip: { callbacks: { label: c => c.dataset.yAxisID === 'y' ? `Tempo: ${window.fmtPaceMin(c.parsed.y)} /km` : `Hartslag: ${c.parsed.y} bpm` } } }
            }
        });
    }
})();