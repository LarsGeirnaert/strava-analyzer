// analysis-extras.js - Fase 2 in beeld: klimlijst (onder de grafiek + in de 3D-vlucht), tempo-/snelheidszones,
// eerste vs tweede helft en weercontext (Open-Meteo). Laadt NA running.js en activity-feed.js.
// De berekeningen zelf staan in analysis-core.js (summary.climbs / paceZones / halves);
// het weer wordt per rit eenmalig opgehaald en bewaard in de IndexedDB-store 'weather' (AppCache).

(function () {
    'use strict';

    const $ = id => document.getElementById(id);
    const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    const nl1 = (v, d = 1) => (+v).toFixed(d).replace('.', ',');
    const fmtTime = sec => {
        sec = Math.max(0, Math.round(sec));
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
    };
    const fmtKm = m => m >= 1000 ? nl1(m / 1000, 1) + ' km' : Math.round(m) + ' m';
    const fmtPace = kmh => { // km/u -> m:ss /km
        if (!(kmh > 0)) return '–';
        const s = Math.round(3600 / kmh);
        return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
    };
    const isRun = d => d && d.summary && d.summary.type === 'run';

    // ---------- Stijl ----------
    const css = `
    #climbs-panel { flex-shrink: 0; display: flex; align-items: stretch; gap: 8px; overflow-x: auto; padding: 8px 12px; background: var(--bg-card);
        border-top: 1px solid var(--border-color); position: relative; z-index: 2; scrollbar-width: thin; }
    #climbs-panel.hidden { display: none; }
    .ax-climbs-title { flex: 0 0 auto; align-self: center; font-size: .72rem; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--text-muted); padding-right: 4px; }
    .ax-climb { flex: 0 0 auto; text-align: left; cursor: pointer; font: inherit; color: var(--text-main); background: var(--input-bg, rgba(255,255,255,.04));
        border: 1px solid var(--border-color); border-left: 3px solid #f59e0b; border-radius: var(--radius-sm, 8px); padding: 6px 10px; line-height: 1.3; min-width: 150px; }
    .ax-climb:hover { background: var(--hover-bg); }
    .ax-climb.active { border-color: #f59e0b; background: color-mix(in srgb, #f59e0b 14%, transparent); }
    .ax-climb strong { font-size: .84rem; }
    .ax-climb small { display: block; color: var(--text-muted); font-size: .74rem; }
    .ax-cat { font-size: .66rem; font-weight: 700; padding: 1px 6px; border-radius: 999px; background: #f59e0b; color: #111; margin-left: 4px; }
    .flight-climbs { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: none; }
    .flight-climbs.hidden { display: none; }
    .flight-climbs button { flex: 0 0 auto; cursor: pointer; font: inherit; font-size: .74rem; font-weight: 600; color: #fff; background: rgba(255,255,255,.1);
        border: 1px solid rgba(255,255,255,.18); border-radius: 999px; padding: 4px 11px; white-space: nowrap; }
    .flight-climbs button:hover { background: rgba(255,255,255,.2); }
    #extras-section .ax-block { margin-bottom: 4px; }
    .ax-zone { display: grid; grid-template-columns: 92px 1fr 46px; gap: 8px; align-items: center; padding: 3px 0; font-size: .8rem; }
    .ax-zone-bar { height: 8px; background: var(--input-bg, rgba(255,255,255,.06)); border-radius: 999px; overflow: hidden; }
    .ax-zone-bar i { display: block; height: 100%; border-radius: 999px; min-width: 2px; }
    .ax-zone span:last-child { text-align: right; color: var(--text-muted); }
    .ax-table { width: 100%; border-collapse: collapse; font-size: .8rem; }
    .ax-table th { text-align: right; font-weight: 600; color: var(--text-muted); padding: 3px 0 3px 8px; }
    .ax-table td { text-align: right; padding: 3px 0 3px 8px; }
    .ax-table th:first-child, .ax-table td:first-child { text-align: left; padding-left: 0; color: var(--text-muted); }
    .ax-verdict { margin-top: 8px; font-size: .82rem; line-height: 1.4; }
    .ax-wx { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
    .ax-wx > div { background: var(--input-bg, rgba(255,255,255,.04)); border-radius: var(--radius-sm, 8px); padding: 8px 10px; }
    .ax-wx small { display: block; color: var(--text-muted); font-size: .72rem; }
    .ax-wx strong { font-size: 1rem; }
    .ax-wx .ax-wide { grid-column: 1 / -1; }`;
    const st = document.createElement('style');
    st.textContent = css;
    document.head.appendChild(st);

    // ---------- Klimmen ----------
    let climbLayer = null, activeClimb = -1, shownFor = null;

    function ensureClimbsPanel() {
        let p = $('climbs-panel');
        if (!p) {
            const anchor = $('chartsPanel');
            if (!anchor || !anchor.parentNode) return null;
            p = document.createElement('div');
            p.id = 'climbs-panel';
            p.className = 'hidden';
            p.setAttribute('aria-label', 'Klimmen in deze rit');
            anchor.parentNode.insertBefore(p, anchor.nextSibling);
        }
        return p;
    }

    function clearClimbLayer() {
        if (climbLayer && typeof map !== 'undefined' && map) { try { map.removeLayer(climbLayer); } catch (e) { /* negeren */ } }
        climbLayer = null; activeClimb = -1;
        document.querySelectorAll('.ax-climb.active').forEach(b => b.classList.remove('active'));
    }

    function focusClimb(i) {
        const d = typeof currentRideData !== 'undefined' ? currentRideData : null;
        const c = d && d.summary.climbs && d.summary.climbs[i];
        if (!c) return;
        // 3D-vlucht open? Dan springt de camera naar het begin van de klim
        if (window.isFlightOpen && window.isFlightOpen()) { window.flightSeekToIdx(c.startIdx); return; }
        if (typeof map === 'undefined' || !map || !map.fitBounds) return;
        if (activeClimb === i) { // nogmaals klikken: selectie opheffen
            clearClimbLayer();
            try { if (typeof polyline !== 'undefined' && polyline) map.fitBounds(polyline.getBounds()); } catch (e) { /* negeren */ }
            return;
        }
        clearClimbLayer();
        const path = d.uiData.latlngs.slice(c.startIdx, c.endIdx + 1);
        if (path.length < 2) return;
        climbLayer = L.polyline(path, { color: '#f59e0b', weight: 7, opacity: 1, lineCap: 'round' }).addTo(map);
        climbLayer.bringToFront();
        map.fitBounds(climbLayer.getBounds(), { padding: [50, 50], maxZoom: 16, animate: true });
        activeClimb = i;
        const btn = document.querySelector(`.ax-climb[data-i="${i}"]`);
        if (btn) { btn.classList.add('active'); btn.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }); }
    }
    window.focusClimb = focusClimb;

    function renderClimbs(d) {
        const climbs = (d.summary.climbs || []);
        const panel = ensureClimbsPanel();
        if (panel) {
            if (!climbs.length) panel.classList.add('hidden');
            else {
                panel.innerHTML = '<div class="ax-climbs-title">Klimmen</div>' + climbs.map((c, i) => `
                    <button type="button" class="ax-climb" data-i="${i}" title="Toon deze klim op de kaart">
                        <strong>Klim ${i + 1}</strong>${c.cat ? `<span class="ax-cat">Cat ${esc(c.cat)}</span>` : ''}
                        <small>${fmtKm(c.lengthM)} · gem. ${nl1(c.avgGrade)}% · max ${nl1(c.maxGrade)}%</small>
                        <small>+${c.gainM} m · ${c.timeSec ? fmtTime(c.timeSec) : '–'}</small>
                    </button>`).join('');
                panel.classList.remove('hidden');
                panel.onclick = e => { const b = e.target.closest('.ax-climb'); if (b) focusClimb(+b.dataset.i); };
            }
            // De kaart moet na een hoogteverandering opnieuw opgemeten worden
            setTimeout(() => { try { if (typeof map !== 'undefined' && map && map.invalidateSize) map.invalidateSize(); } catch (e) { /* negeren */ } }, 60);
        }
        renderFlightClimbs(d);
    }

    function renderFlightClimbs(d) {
        const box = $('flight-climbs');
        if (!box) return;
        const climbs = (d && d.summary.climbs) || [];
        if (!climbs.length) { box.classList.add('hidden'); box.innerHTML = ''; return; }
        box.innerHTML = climbs.map((c, i) =>
            `<button type="button" data-i="${i}" title="Vlieg naar het begin van deze klim">▲ ${i + 1} · ${fmtKm(c.lengthM)} · ${nl1(c.avgGrade)}%</button>`).join('');
        box.classList.remove('hidden');
        box.onclick = e => {
            const b = e.target.closest('button');
            if (b && window.flightSeekToIdx) window.flightSeekToIdx(climbs[+b.dataset.i].startIdx);
        };
    }
    document.addEventListener('flight-opened', () => {
        if (typeof currentRideData !== 'undefined' && currentRideData) renderFlightClimbs(currentRideData);
    });

    // ---------- Zijbalk: zones, helften, weer ----------
    const ZONE_COLORS = ['#94a3b8', '#22c55e', '#eab308', '#f97316', '#ef4444'];

    function ensureSidebar() {
        let s = $('extras-section');
        if (!s) {
            const anchor = $('current-segments-section');
            if (!anchor || !anchor.parentNode) return null;
            s = document.createElement('div');
            s.id = 'extras-section';
            s.className = 'hidden';
            s.innerHTML = `
                <div class="sidebar-divider"></div>
                <div id="ax-weather" class="ax-block hidden"><h3 class="margin-bottom">Weer</h3><div id="ax-weather-body"></div></div>
                <div id="ax-pace" class="ax-block hidden"><div class="sidebar-divider"></div><h3 class="margin-bottom" id="ax-pace-title">Zones</h3><div id="ax-pace-body"></div></div>
                <div id="ax-halves" class="ax-block hidden"><div class="sidebar-divider"></div><h3 class="margin-bottom">Eerste vs tweede helft</h3><div id="ax-halves-body"></div></div>`;
            anchor.parentNode.insertBefore(s, anchor);
        }
        return s;
    }

    function paceLabels(pz) {
        if (pz.kind === 'run') return ['> 7:00 /km', '6:00 – 7:00', '5:30 – 6:00', '5:00 – 5:30', '< 5:00 /km'];
        const b = pz.bounds;
        return [`< ${b[1]} km/u`, `${b[1]} – ${b[2]}`, `${b[2]} – ${b[3]}`, `${b[3]} – ${b[4]}`, `> ${b[4]} km/u`];
    }

    function renderPace(d) {
        const box = $('ax-pace'), body = $('ax-pace-body');
        const pz = d.summary.paceZones;
        // Met hartslag zijn de hartslagzones de maatstaf: tempo-zones zijn bedoeld voor ritten zonder band
        if (!pz || !pz.secs || d.summary.hasHr) { box.classList.add('hidden'); return false; }
        const total = pz.secs.reduce((a, b) => a + b, 0);
        if (!total) { box.classList.add('hidden'); return false; }
        $('ax-pace-title').textContent = pz.kind === 'run' ? 'Tempo-zones' : 'Snelheidszones';
        const labels = paceLabels(pz);
        body.innerHTML = pz.secs.map((s, i) => `
            <div class="ax-zone"><span>${labels[i]}</span>
            <div class="ax-zone-bar"><i style="width:${(s / total * 100).toFixed(1)}%;background:${ZONE_COLORS[i]}"></i></div>
            <span>${fmtTime(s)}</span></div>`).join('') +
            '<small class="sub-text">Alleen tijd in beweging. Geen hartslag in deze rit, daarom op basis van tempo.</small>';
        box.classList.remove('hidden');
        return true;
    }

    function renderHalves(d) {
        const box = $('ax-halves'), body = $('ax-halves-body');
        const h = d.summary.halves;
        if (!h || !h.first || !h.second) { box.classList.add('hidden'); return false; }
        const run = isRun(d), A = h.first, B = h.second;
        const spd = v => run ? fmtPace(v) + ' /km' : nl1(v) + ' km/u';
        const hasHr = A.avgHr && B.avgHr;
        const rows = [
            ['Afstand', nl1(A.distKm, 2) + ' km', nl1(B.distKm, 2) + ' km'],
            ['Tijd', fmtTime(A.timeSec), fmtTime(B.timeSec)],
            [run ? 'Tempo' : 'Snelheid', spd(A.speed), spd(B.speed)],
            hasHr ? ['Hartslag', A.avgHr + ' bpm', B.avgHr + ' bpm'] : null,
            (A.gainM != null) ? ['Stijgen', '+' + A.gainM + ' m', '+' + B.gainM + ' m'] : null
        ].filter(Boolean);
        const ch = h.speedChangePct;
        let verdict;
        if (ch >= 2) verdict = `Negatieve split: de tweede helft was ${nl1(ch)}% ${run ? 'sneller' : 'sneller'}.`;
        else if (ch <= -2) verdict = `Verval: de tweede helft was ${nl1(Math.abs(ch))}% ${'langzamer'}.`;
        else verdict = `Heel gelijkmatig: het verschil tussen de helften is ${nl1(Math.abs(ch))}%.`;
        if (h.efficiencyChangePct != null && Math.abs(h.efficiencyChangePct) >= 2) {
            verdict += h.efficiencyChangePct < 0
                ? ` Je efficiëntie (snelheid per hartslag) zakte ${nl1(Math.abs(h.efficiencyChangePct))}%: tekenen van vermoeidheid.`
                : ` Je efficiëntie (snelheid per hartslag) steeg ${nl1(h.efficiencyChangePct)}%.`;
        }
        if (A.gainM != null && Math.abs(A.gainM - B.gainM) > Math.max(30, 0.5 * Math.max(A.gainM, B.gainM))) {
            verdict += ' Let op: de helften verschillen sterk in hoogtemeters, dat verklaart een deel van het verschil.';
        }
        body.innerHTML = `<table class="ax-table"><thead><tr><th></th><th>1e helft</th><th>2e helft</th></tr></thead><tbody>${
            rows.map(r => `<tr><td>${r[0]}</td><td>${r[1]}</td><td>${r[2]}</td></tr>`).join('')}</tbody></table>
            <p class="ax-verdict">${verdict}</p>`;
        box.classList.remove('hidden');
        return true;
    }

    // ---------- Weer (Open-Meteo) ----------
    const WX = { 0: ['Helder', '☀️'], 1: ['Overwegend helder', '🌤️'], 2: ['Half bewolkt', '⛅'], 3: ['Bewolkt', '☁️'], 45: ['Mist', '🌫️'], 48: ['Rijpmist', '🌫️'],
        51: ['Lichte motregen', '🌦️'], 53: ['Motregen', '🌦️'], 55: ['Dichte motregen', '🌧️'], 56: ['IJzel', '🌧️'], 57: ['IJzel', '🌧️'],
        61: ['Lichte regen', '🌦️'], 63: ['Regen', '🌧️'], 65: ['Zware regen', '🌧️'], 66: ['Ijsregen', '🌧️'], 67: ['Ijsregen', '🌧️'],
        71: ['Lichte sneeuw', '🌨️'], 73: ['Sneeuw', '🌨️'], 75: ['Zware sneeuw', '❄️'], 77: ['Sneeuwkorrels', '🌨️'],
        80: ['Lichte buien', '🌦️'], 81: ['Buien', '🌧️'], 82: ['Zware buien', '⛈️'], 85: ['Sneeuwbuien', '🌨️'], 86: ['Zware sneeuwbuien', '🌨️'],
        95: ['Onweer', '⛈️'], 96: ['Onweer met hagel', '⛈️'], 99: ['Zwaar onweer met hagel', '⛈️'] };
    const COMPASS = ['N', 'NNO', 'NO', 'ONO', 'O', 'OZO', 'ZO', 'ZZO', 'Z', 'ZZW', 'ZW', 'WZW', 'W', 'WNW', 'NW', 'NNW'];
    const compass = deg => COMPASS[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
    const rad = Math.PI / 180;
    const weatherJobs = new Map();

    function bearing(a, b) {
        const y = Math.sin((b[1] - a[1]) * rad) * Math.cos(b[0] * rad);
        const x = Math.cos(a[0] * rad) * Math.sin(b[0] * rad) - Math.sin(a[0] * rad) * Math.cos(b[0] * rad) * Math.cos((b[1] - a[1]) * rad);
        return (Math.atan2(y, x) / rad + 360) % 360;
    }

    async function loadWeather(d) {
        const ll = d.uiData.latlngs, times = d.uiData.times;
        if (!ll || ll.length < 2 || !times || !times.length) return null;
        const t0 = times[0], t1 = times[times.length - 1];
        if (!(t0 instanceof Date) || isNaN(t0) || isNaN(t1)) return null;
        // Zonder echte tijdstempels (de parser verzint ze dan vanaf 'nu') is er geen historisch weer te koppelen
        if (Math.abs(Date.now() - t0) < 120000 && (t1 - t0) <= (ll.length + 2) * 1000) return null;
        const mid = ll[Math.floor(ll.length / 2)];
        const key = `wx2:${t0.toISOString().slice(0, 13)}:${mid[0].toFixed(2)},${mid[1].toFixed(2)}:${Math.round((t1 - t0) / 3600000)}`;
        const cache = window.AppCache;
        if (cache) { const c = await cache.get('weather', key); if (c && c.v === 1) return c; }
        if (weatherJobs.has(key)) return weatherJobs.get(key);
        const job = (async () => {
            if (navigator.onLine === false) return null;
            const ageDays = (Date.now() - t1) / 864e5;
            const base = ageDays > 6 ? 'https://archive-api.open-meteo.com/v1/archive' : 'https://api.open-meteo.com/v1/forecast';
            const url = `${base}?latitude=${mid[0].toFixed(4)}&longitude=${mid[1].toFixed(4)}` +
                `&start_date=${t0.toISOString().slice(0, 10)}&end_date=${t1.toISOString().slice(0, 10)}` +
                `&hourly=temperature_2m,apparent_temperature,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,weather_code` +
                `&wind_speed_unit=kmh&timezone=GMT` +
                (base.includes('archive-api') ? '&models=era5_seamless' : '');
            const ctrl = new AbortController();
            const to = setTimeout(() => ctrl.abort(), 12000);
            try {
                const r = await fetch(url, { signal: ctrl.signal });
                if (!r.ok) return null;
                const j = await r.json();
                const res = summarizeWeather(j, d);
                if (res && cache) await cache.put('weather', key, res);
                return res;
            } catch (e) { return null; } finally { clearTimeout(to); }
        })().finally(() => weatherJobs.delete(key));
        weatherJobs.set(key, job);
        return job;
    }

    function summarizeWeather(j, d) {
        const H = j && j.hourly;
        if (!H || !H.time || !H.time.length) return null;
        const ll = d.uiData.latlngs, times = d.uiData.times, n = ll.length;
        const hourIdx = new Map(H.time.map((t, i) => [t.slice(0, 13), i]));   // 'YYYY-MM-DDTHH' (GMT)
        const at = i => hourIdx.get(times[i].toISOString().slice(0, 13));
        const hv = (arr, i) => (arr && arr[i] != null) ? arr[i] : null;
        const sampleN = Math.min(300, n - 1), stride = Math.max(1, Math.floor((n - 1) / sampleN));
        let cnt = 0, sT = 0, sF = 0, sW = 0, gMax = 0, vx = 0, vy = 0, tail = 0, tailN = 0;
        const codes = {}, hoursSeen = new Set();
        for (let i = 0; i < n - 1; i += stride) {
            const hi = at(i);
            if (hi == null) continue;
            const T = hv(H.temperature_2m, hi), W = hv(H.wind_speed_10m, hi), D = hv(H.wind_direction_10m, hi);
            if (T == null || W == null || D == null) continue;
            cnt++; sT += T; sF += hv(H.apparent_temperature, hi) ?? T; sW += W;
            gMax = Math.max(gMax, hv(H.wind_gusts_10m, hi) || 0);
            vx += W * Math.sin(D * rad); vy += W * Math.cos(D * rad);
            const c = hv(H.weather_code, hi); if (c != null) codes[c] = (codes[c] || 0) + 1;
            hoursSeen.add(hi);
            // Wind uit richting D waait naar D+180; de component langs je rijrichting is positief bij rugwind
            const j2 = Math.min(n - 1, i + Math.max(stride, 3));
            const moved = Math.hypot((ll[j2][0] - ll[i][0]) * 111.2, (ll[j2][1] - ll[i][1]) * 111.2 * Math.cos(ll[i][0] * rad));
            if (moved > 0.02) {
                const brg = bearing(ll[i], ll[j2]);
                tail += W * Math.cos((((D + 180) - brg) * rad)); tailN++;
            }
        }
        if (!cnt) return null;
        // Temperatuurbereik over alle uren van de rit, ook pauzes
        const h0 = at(0), h1 = at(n - 1);
        const temps = (h0 != null && h1 != null ? H.temperature_2m.slice(h0, h1 + 1) : []).filter(v => v != null);
        if (!temps.length) temps.push(sT / cnt);
        let precip = 0;
        hoursSeen.forEach(hi => { precip += hv(H.precipitation, hi) || 0; });
        // Dominante weercode: de zwaarste die minstens 25% van de tijd voorkwam
        let code = null;
        Object.keys(codes).map(Number).sort((a, b) => b - a).forEach(c => { if (code == null && codes[c] / cnt >= 0.25) code = c; });
        if (code == null) code = +Object.keys(codes).sort((a, b) => codes[b] - codes[a])[0];
        return {
            v: 1, temp: +(sT / cnt).toFixed(1), feels: +(sF / cnt).toFixed(1), tempMin: Math.min(...temps), tempMax: Math.max(...temps), wind: +(sW / cnt).toFixed(1), gust: Math.round(gMax),
            windDir: Math.round((Math.atan2(vx, vy) / rad + 360) % 360), tail: tailN ? +(tail / tailN).toFixed(1) : null,
            precip: +precip.toFixed(1), code
        };
    }

    function renderWeather(d, wx) {
        const box = $('ax-weather'), body = $('ax-weather-body');
        if (!wx) { box.classList.add('hidden'); return false; }
        const [desc, icon] = WX[wx.code] || ['', '🌡️'];
        const tailTxt = wx.tail == null ? '' : (Math.abs(wx.tail) < 1.5 ? 'Nauwelijks invloed op je route'
            : (wx.tail > 0 ? `Gemiddeld ${nl1(wx.tail)} km/u rugwind` : `Gemiddeld ${nl1(-wx.tail)} km/u tegenwind`));
        body.innerHTML = `
            <div class="ax-wx">
                <div class="ax-wide"><small>${esc(desc)}</small><strong>${icon} ${nl1(wx.temp)}°C</strong> <small style="display:inline">· ${Math.round(wx.tempMin)}°–${Math.round(wx.tempMax)}°C ·</small> <small style="display:inline">voelt als ${nl1(wx.feels, 0)}°</small></div>
                <div><small>Wind</small><strong>${nl1(wx.wind, 0)} km/u</strong><small>uit ${compass(wx.windDir)} (${wx.windDir}°)</small></div>
                <div><small>Windstoten</small><strong>${wx.gust} km/u</strong><small>${wx.precip > 0 ? nl1(wx.precip) + ' mm neerslag' : 'droog'}</small></div>
                ${tailTxt ? `<div class="ax-wide"><small>${esc(tailTxt)}</small></div>` : ''}
            </div>
            <small class="sub-text">Bron: Open-Meteo (modelschatting per uur op het midden van je route).</small>`;
        box.classList.remove('hidden');
        return true;
    }

    // ---------- Hoofdroutine ----------
    function refresh(d) {
        if (!d || !d.summary || !d.uiData) return;
        const s = d.summary;
        if (shownFor !== d) window.currentRideWeather = null;
        // Soort veranderd (fiets <-> run)? Dan zijn de tempo-zones van het andere type
        if (window.AnalysisCore && (!s.paceZones || s.paceZones.kind !== (isRun(d) ? 'run' : 'ride'))) {
            s.paceZones = window.AnalysisCore.computePaceZones(d.uiData.speeds, d.uiData.times, isRun(d));
        }
        if (shownFor !== d) clearClimbLayer();
        shownFor = d;
        renderClimbs(d);

        const side = ensureSidebar();
        if (!side) return;
        const a = renderPace(d), b = renderHalves(d);
        // Het weer is asynchroon: eerst verbergen, dan invullen als de rit nog open staat
        $('ax-weather').classList.add('hidden');
        side.classList.toggle('hidden', !(a || b));
        loadWeather(d).then(wx => {
            if (typeof currentRideData === 'undefined' || currentRideData !== d) return;
            window.currentRideWeather = wx;
            const w = renderWeather(d, wx);
            side.classList.toggle('hidden', !(a || b || w));
        }).catch(() => { /* weer is optioneel */ });
    }

    // Aanhaken op de bestaande updateRideExtras (running.js), die processGPXAndRender na elke rit aanroept
    function install() {
        const prev = window.updateRideExtras;
        if (typeof prev !== 'function' || prev._axWrapped) return !!(prev && prev._axWrapped);
        const wrapped = function (data) {
            const out = prev.apply(this, arguments);
            try { refresh(data); } catch (e) { console.warn('analysis-extras:', e); }
            return out;
        };
        wrapped._axWrapped = true;
        window.updateRideExtras = wrapped;
        return true;
    }
    if (!install()) {
        let tries = 0;
        const t = setInterval(() => { if (install() || ++tries > 40) clearInterval(t); }, 250);
    }
})();