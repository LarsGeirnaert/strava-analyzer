// cycling.js - Hartslag & zone 2 voor fietsritten (tegenhanger van het hardloop-tabblad)
// Wordt geladen NA running.js. Gebruikt dezelfde hartslagzones als bij hardlopen.

(function () {
    const ZONE_COLORS = ['#94a3b8', '#22c55e', '#eab308', '#f97316', '#ef4444'];
    const WEEK_MS = 7 * 86400000;
    const charts = {};

    // ---------- helpers ----------
    const cache = () => (typeof allActivitiesCache !== 'undefined' && allActivitiesCache) || [];
    const getRides = () => cache().filter(a => window.isRide && window.isRide(a));
    const hasZones = a => !!(a && a.summary && a.summary.hasHr && Array.isArray(a.summary.hrZones));
    const lsGet = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v === null || v === undefined ? d : v; } catch (e) { return d; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
    const toast = (m, t) => { if (window.showToast) window.showToast(m, t || 'success'); };
    const fmtDay = d => new Date(d).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' });
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const el = id => document.getElementById(id);
    const viewVisible = () => { const v = el('view-cycling'); return !!v && !v.classList.contains('hidden'); };

    function fmtDuration(sec) {
        sec = Math.round(sec || 0);
        const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
        return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
    }
    function weekStart(d) {
        const x = new Date(d); x.setHours(0, 0, 0, 0);
        x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); // maandag
        return x;
    }
    function z2Share(a) {
        const z = a && a.summary && a.summary.hrZones;
        if (!Array.isArray(z)) return null;
        const total = z.reduce((x, y) => x + y, 0);
        return total > 0 ? (100 * ((z[0] || 0) + (z[1] || 0))) / total : null;
    }
    function loadOf(a) {
        const z = a && a.summary && a.summary.hrZones;
        return Array.isArray(z) ? Math.round(z.reduce((s, v, i) => s + (v / 60) * (i + 1), 0)) : null;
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
    function mk(key, id, cfg) {
        if (charts[key]) { charts[key].destroy(); charts[key] = null; }
        const c = el(id);
        if (c && typeof Chart !== 'undefined') charts[key] = new Chart(c, cfg);
    }

    // ---------- subtabs ----------
    window.switchCycTab = function (name) {
        document.querySelectorAll('.cyc-tab').forEach(e => e.classList.toggle('hidden', e.id !== 'cyc-tab-' + name));
        document.querySelectorAll('.cyc-tab-btn').forEach(b => b.classList.toggle('active', b.dataset.cycTab === name));
        try { localStorage.setItem('cyc_tab', name); } catch (e) { /* negeren */ }
        requestAnimationFrame(() => Object.values(charts).forEach(c => { if (c) c.resize(); }));
    };
    document.addEventListener('DOMContentLoaded', () => {
        let saved = 'overview';
        try { saved = localStorage.getItem('cyc_tab') || 'overview'; } catch (e) { /* negeren */ }
        if (!el('cyc-tab-' + saved)) saved = 'overview';
        window.switchCycTab(saved);
    });
    // Themawissel: grafieken opnieuw tekenen
    new MutationObserver(() => { if (viewVisible()) setTimeout(() => window.updateCyclingView({ keepInputs: true }), 50); })
        .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // ---------- hoofdfunctie ----------
    window.updateCyclingView = async function (opts) {
        opts = opts || {};
        if (opts.ifVisible && !viewVisible()) return;
        if (!window.supabaseAuth || !window.supabaseAuth.getCurrentUser()) return;
        if (typeof allActivitiesCache !== 'undefined' && !allActivitiesCache) {
            allActivitiesCache = await window.supabaseAuth.listActivities();
        }

        const rides = getRides().sort((a, b) => new Date(b.summary.rideDate) - new Date(a.summary.rideDate));
        const hrRides = rides.filter(hasZones);
        const wk = weekStart(new Date());

        renderKpis(rides, hrRides, wk);
        renderZoneRanges();

        const weeks = [];
        for (let i = 11; i >= 0; i--) {
            const w = new Date(wk); w.setDate(w.getDate() - i * 7);
            weeks.push({ start: w, km: 0, z2: 0, zs: [0, 0, 0, 0, 0], load: 0 });
        }
        const weekOf = a => { const d = new Date(a.summary.rideDate); return weeks.find(x => d >= x.start && d < new Date(x.start.getTime() + WEEK_MS)); };
        rides.forEach(a => { const w = weekOf(a); if (w) w.km += parseFloat(a.summary.distanceKm) || 0; });
        hrRides.forEach(a => {
            const w = weekOf(a); if (!w) return;
            a.summary.hrZones.forEach((s, i) => { w.zs[i] += s / 60; });
            w.load += loadOf(a) || 0;
            if (a.summary.z2Run === true) w.z2 += (a.summary.hrZones[0] + a.summary.hrZones[1]) / 60;
        });

        [
            () => renderGoals(rides, wk, !opts.keepInputs),
            () => renderWeekly(weeks),
            () => renderZ2Progress(hrRides),
            () => renderZoneWeeks(weeks),
            () => renderLoad(weeks),
            () => renderSuggest(hrRides),
            () => renderList(hrRides)
        ].forEach(f => { try { f(); } catch (e) { console.error('Fiets-weergave:', e); } });
    };

    // ---------- KPI's & zones ----------
    function renderKpis(rides, hrRides, wk) {
        const sumKm = l => l.reduce((t, a) => t + (parseFloat(a.summary.distanceKm) || 0), 0);
        const d30 = Date.now() - 30 * 86400000;
        const set = (id, v) => { const e = el(id); if (e) e.innerText = v; };
        set('cyc-week-km', sumKm(rides.filter(a => new Date(a.summary.rideDate) >= wk)).toFixed(1));
        set('cyc-30d-km', sumKm(rides.filter(a => new Date(a.summary.rideDate).getTime() >= d30)).toFixed(1));
        set('cyc-count', hrRides.length);
        const withAvg = hrRides.filter(a => a.summary.avgHr);
        set('cyc-avg-hr', withAvg.length ? Math.round(withAvg.reduce((t, a) => t + a.summary.avgHr, 0) / withAvg.length) : '–');
    }

    function renderZoneRanges() {
        const box = el('cyc-zone-ranges');
        if (!box || !window.getZoneBounds) return;
        const b = window.getZoneBounds();
        box.innerHTML = b.map((z, i) => `<div class="hr-chip" style="border-color:${ZONE_COLORS[i]};"><strong style="color:${ZONE_COLORS[i]};">Z${i + 1}</strong> ${z.lo}–${z.hi} bpm</div>`).join('');
    }

    // ---------- Weekdoel ----------
    window.saveCycGoals = function () {
        const km = Math.max(0, parseFloat(el('cyc-goal-km-input').value) || 0);
        const z2 = Math.max(0, parseFloat(el('cyc-goal-z2-input').value) || 0);
        if (!lsSet('ride_goals', { km, z2 })) { alert('Opslaan in de browser is mislukt (is opslag geblokkeerd?).'); return; }
        toast('Weekdoel opgeslagen');
        window.updateCyclingView({ keepInputs: true });
    };

    function renderGoals(rides, wk, fill) {
        const g = lsGet('ride_goals', { km: 0, z2: 0 });
        if (fill) {
            const k = el('cyc-goal-km-input'), z = el('cyc-goal-z2-input');
            if (k) k.value = g.km || '';
            if (z) z.value = g.z2 || '';
        }
        const box = el('cyc-goal-bars');
        if (!box) return;
        const week = rides.filter(a => new Date(a.summary.rideDate) >= wk);
        const km = week.reduce((t, a) => t + (parseFloat(a.summary.distanceKm) || 0), 0);
        const z2 = week.filter(a => a.summary.z2Run === true && Array.isArray(a.summary.hrZones))
            .reduce((t, a) => t + ((a.summary.hrZones[0] || 0) + (a.summary.hrZones[1] || 0)) / 60, 0);
        const row = (label, val, goal, unit, color) => {
            const pct = goal > 0 ? Math.min(100, (val / goal) * 100) : 0;
            const v = val.toFixed(unit === 'km' ? 1 : 0);
            const txt = goal > 0 ? `${v} / ${goal} ${unit}${val >= goal ? ' ✓' : ''}` : `${v} ${unit} (geen doel ingesteld)`;
            return `<div class="run-goal"><div class="run-goal-head"><strong>${label}</strong><span class="sub-text">${txt}</span></div>
                <div class="run-bar"><div class="run-bar-fill" style="width:${pct.toFixed(1)}%; background:${color};"></div></div></div>`;
        };
        box.innerHTML = row('Afstand deze week', km, g.km, 'km', '#00F0FF') + row('Zone 1–2 deze week', z2, g.z2, 'min', '#22c55e');
    }

    // ---------- Overzicht: weekvolume + zone 2 ----------
    function renderWeekly(weeks) {
        mk('weekly', 'cycWeeklyChart', {
            data: {
                labels: weeks.map(w => fmtDay(w.start)),
                datasets: [
                    { type: 'bar', label: 'Kilometers', data: weeks.map(w => +w.km.toFixed(1)), backgroundColor: 'rgba(0,240,255,0.45)', borderRadius: 6, yAxisID: 'y', order: 2 },
                    { type: 'line', label: 'Zone 1–2 (min)', data: weeks.map(w => Math.round(w.z2)), borderColor: '#22c55e', backgroundColor: '#22c55e', tension: 0.3, yAxisID: 'y1', order: 1 }
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: {
                    y: { beginAtZero: true, title: { display: true, text: 'km' } },
                    y1: { beginAtZero: true, position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'min Z1–2' } }
                }
            }
        });
    }

    // ---------- Zone 2-tab ----------
    function renderZ2Progress(hrRides) {
        // Aandeel zone 2 per rit (laatste 30 met zones), gekleurd op label
        const pct = hrRides.filter(a => z2Share(a) !== null).slice(0, 30).reverse();
        const pe = el('cyc-z2pct-empty'); if (pe) pe.classList.toggle('hidden', pct.length > 0);
        const colorOf = a => a.summary.z2Run === true ? '#22c55e' : a.summary.z2Run === false ? 'rgba(239,68,68,0.65)' : 'rgba(148,163,184,0.55)';
        mk('z2pct', 'cycZ2PctChart', {
            type: 'bar',
            data: { labels: pct.map(a => fmtDay(a.summary.rideDate)), datasets: [{ label: '% in zone 1–2', data: pct.map(a => Math.round(z2Share(a))), backgroundColor: pct.map(colorOf), borderRadius: 6 }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { y: { min: 0, max: 100, title: { display: true, text: '% van de rit in zone 1–2' }, ticks: { callback: v => v + '%' } } },
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            title: items => pct[items[0].dataIndex].fileName,
                            label: c => `${c.parsed.y}% in zone 1–2 (${fmtDuration(pct[c.dataIndex].summary.hrZones[0] + pct[c.dataIndex].summary.hrZones[1])})`,
                            afterLabel: c => { const v = pct[c.dataIndex].summary.z2Run; return v === true ? 'Gelabeld: zone 2-rit' : v === false ? 'Gelabeld: geen zone 2' : 'Nog niet gelabeld'; }
                        }
                    }
                }
            }
        });

        // Vanaf hier alleen gelabelde zone 2-ritten
        const z2Rides = hrRides.filter(a => a.summary.z2Run === true).slice(0, 30).reverse();
        const empty = el('cyc-z2prog-empty'); if (empty) empty.classList.toggle('hidden', z2Rides.length > 0);
        const labels = l => l.map(a => fmtDay(a.summary.rideDate));
        const title = l => items => l[items[0].dataIndex].fileName;
        const trendLine = d => ({ label: 'Trend', data: d, borderColor: 'rgba(148,163,184,0.8)', borderDash: [6, 6], pointRadius: 0 });

        // Snelheid vs hartslag
        const sv = z2Rides.filter(a => a.summary.avgHr && parseFloat(a.summary.avgSpeed) > 0);
        mk('speedhr', 'cycEfficiencyChart', {
            type: 'line',
            data: {
                labels: labels(sv),
                datasets: [
                    { label: 'Gem. snelheid (km/u)', data: sv.map(a => parseFloat(a.summary.avgSpeed)), borderColor: '#00F0FF', backgroundColor: '#00F0FF', tension: 0.25, yAxisID: 'y' },
                    { label: 'Gem. hartslag (bpm)', data: sv.map(a => a.summary.avgHr), borderColor: '#ef4444', backgroundColor: '#ef4444', tension: 0.25, yAxisID: 'y1' }
                ]
            },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { y: { title: { display: true, text: 'km/u' } }, y1: { position: 'right', grid: { drawOnChartArea: false }, title: { display: true, text: 'bpm' } } },
                plugins: { tooltip: { callbacks: { title: title(sv) } } }
            }
        });

        // Aerobe efficiëntie: meter per minuut per hartslagslag
        const ef = sv.map(a => +(((parseFloat(a.summary.avgSpeed) * 1000) / 60) / a.summary.avgHr).toFixed(3));
        const efT = linTrend(ef);
        mk('ef', 'cycEfChart', {
            type: 'line',
            data: { labels: labels(sv), datasets: [{ label: 'Efficiëntie', data: ef, borderColor: '#22c55e', backgroundColor: '#22c55e', tension: 0.25 }, ...(efT ? [trendLine(efT.map(v => +v.toFixed(3)))] : [])] },
            options: { responsive: true, maintainAspectRatio: false, scales: { y: { title: { display: true, text: 'm/min per bpm' } } }, plugins: { tooltip: { callbacks: { title: title(sv) } } } }
        });

        // Hartslagdrift
        const dr = z2Rides.filter(a => typeof a.summary.hrDrift === 'number');
        const drColor = v => v <= 5 ? '#22c55e' : v <= 8 ? '#f97316' : '#ef4444';
        mk('drift', 'cycDriftChart', {
            type: 'bar',
            data: { labels: labels(dr), datasets: [{ label: 'Drift (%)', data: dr.map(a => a.summary.hrDrift), backgroundColor: dr.map(a => drColor(a.summary.hrDrift)), borderRadius: 6 }] },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { y: { title: { display: true, text: '% drift' } } },
                plugins: { legend: { display: false }, tooltip: { callbacks: { title: title(dr), label: c => `Drift: ${c.parsed.y}%` } } }
            }
        });

        // Snelheid terwijl je in zone 2 zat
        const zs = z2Rides.filter(a => a.summary.z2Speed > 0);
        const sp = zs.map(a => a.summary.z2Speed);
        const spT = linTrend(sp);
        mk('z2speed', 'cycZ2SpeedChart', {
            type: 'line',
            data: { labels: labels(zs), datasets: [{ label: 'Snelheid in zone 1–2', data: sp, borderColor: '#00F0FF', backgroundColor: '#00F0FF', tension: 0.25 }, ...(spT ? [trendLine(spT)] : [])] },
            options: {
                responsive: true, maintainAspectRatio: false,
                scales: { y: { title: { display: true, text: 'km/u' } } },
                plugins: { tooltip: { callbacks: { title: title(zs), label: c => `${c.dataset.label}: ${(+c.parsed.y).toFixed(1)} km/u` } } }
            }
        });
    }

    // ---------- Training-tab ----------
    function renderZoneWeeks(weeks) {
        mk('zoneWeeks', 'cycZoneWeeksChart', {
            type: 'bar',
            data: { labels: weeks.map(w => fmtDay(w.start)), datasets: ZONE_COLORS.map((c, i) => ({ label: 'Z' + (i + 1), data: weeks.map(w => Math.round(w.zs[i])), backgroundColor: c })) },
            options: { responsive: true, maintainAspectRatio: false, scales: { x: { stacked: true }, y: { stacked: true, beginAtZero: true, title: { display: true, text: 'minuten' } } } }
        });
        const last4 = weeks.slice(-4);
        const low = last4.reduce((t, w) => t + w.zs[0] + w.zs[1], 0);
        const all = last4.reduce((t, w) => t + w.zs.reduce((a, b) => a + b, 0), 0);
        const p = el('cyc-zone-split');
        if (p) p.innerText = all > 0
            ? `Laatste 4 weken: ${Math.round((low / all) * 100)}% rustig (Z1–Z2) en ${Math.round(100 - (low / all) * 100)}% pittig (Z3–Z5). Een veelgebruikte richtlijn is ongeveer 80/20.`
            : 'Nog geen hartslagdata in de laatste 4 weken.';
    }

    function renderLoad(weeks) {
        const loads = weeks.map(w => Math.round(w.load));
        const avg = loads.map((_, i) => { const s = loads.slice(Math.max(0, i - 3), i + 1); return Math.round(s.reduce((a, b) => a + b, 0) / s.length); });
        mk('load', 'cycLoadChart', {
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

    // ---------- Label-suggesties ----------
    const unlabeled = l => l.filter(a => (a.summary.z2Run === undefined || a.summary.z2Run === null) && z2Share(a) !== null);

    function renderSuggest(hrRides) {
        const info = el('cyc-suggest-info');
        if (!info) return;
        const n = unlabeled(hrRides).length;
        info.innerText = n ? `${n} rit(ten) met hartslag hebben nog geen label.` : 'Alle ritten met hartslag zijn gelabeld.';
        const btn = el('cyc-suggest-btn'); if (btn) btn.disabled = !n;
    }

    async function saveFields(acts, patch) {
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
            try { await window.supabaseAuth.updateActivitySummary(act.id, { ...act.summary }); }
            catch (e) { console.error(e); apply(old); fail++; }
        }
        return fail;
    }

    window.applyCycZ2Suggestions = async function () {
        const thr = parseFloat(el('cyc-z2-suggest-threshold').value);
        if (!(thr > 0 && thr <= 100)) { alert('Vul een percentage in tussen 1 en 100.'); return; }
        const list = unlabeled(getRides().filter(hasZones));
        if (!list.length) return;
        const yes = list.filter(a => z2Share(a) >= thr), no = list.filter(a => z2Share(a) < thr);
        if (!confirm(`${yes.length} rit(ten) worden "zone 2-rit" (≥ ${thr}% in zone 1–2) en ${no.length} rit(ten) "geen zone 2". Doorgaan?`)) return;
        const btn = el('cyc-suggest-btn'); if (btn) btn.disabled = true;
        const fail = (await saveFields(yes, { z2Run: true })) + (await saveFields(no, { z2Run: false }));
        toast(fail ? `${list.length - fail} gelabeld, ${fail} mislukt` : `${list.length} rit(ten) gelabeld`, fail ? 'error' : 'success');
        window.updateCyclingView({ keepInputs: true });
    };

    // ---------- Lijst met ritten ----------
    function renderList(hrRides) {
        const box = el('cyc-list');
        if (!box) return;
        box.innerHTML = '';
        if (!hrRides.length) { box.innerHTML = '<div class="empty-state">Nog geen fietsritten met hartslag. Upload een GPX met hartslagdata.</div>'; return; }
        hrRides.slice(0, 50).forEach(a => {
            const s = a.summary, share = z2Share(a), v = s.z2Run, load = loadOf(a);
            const chips = [
                new Date(s.rideDate).toLocaleDateString('nl-NL'),
                fmtDuration(s.durationSec),
                parseFloat(s.avgSpeed) > 0 ? `${parseFloat(s.avgSpeed).toFixed(1)} km/u` : null,
                s.avgHr ? `♥ ${s.avgHr} (max ${s.maxHr})` : null,
                share !== null ? `${Math.round(share)}% in Z1–2` : null,
                load !== null ? `Belasting ${load}` : null
            ].filter(Boolean).map(x => `<span class="run-chip">${x}</span>`).join('');
            const div = document.createElement('div');
            div.className = 'dash-list-item run-item clickable';
            div.innerHTML = `
                <div class="run-item-top">
                    <strong class="run-item-title">${esc(a.fileName)}</strong>
                    <div class="run-row-right"><strong class="run-row-main">${parseFloat(s.distanceKm).toFixed(1)} km</strong></div>
                </div>
                <div class="run-chips">${chips}</div>
                <div class="run-item-actions">
                    <button type="button" class="btn-secondary btn-small z2-btn ${v === true ? 'is-yes' : ''}" data-v="1">Zone 2</button>
                    <button type="button" class="btn-secondary btn-small z2-btn ${v === false ? 'is-no' : ''}" data-v="0">Geen zone 2</button>
                </div>`;
            div.addEventListener('click', () => { window.switchTab('analysis'); window.openRide(a); });
            div.querySelectorAll('.z2-btn').forEach(b => b.addEventListener('click', e => {
                e.stopPropagation();
                window.setZone2Label(a.id, b.dataset.v === '1', a);
            }));
            box.appendChild(div);
        });
    }

    window.openHrSettings = function () {
        window.switchTab('running');
        if (window.switchRunTab) window.switchRunTab('settings');
    };
})();