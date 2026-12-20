// analysis-core.js - Gedeelde rit-analyse (Fase 2): klimdetectie, pace-/snelheidszones, eerste vs tweede helft.
// Wordt zowel in de Web Worker (importScripts) als op de hoofdthread (<script>, vóór app.js) geladen,
// zodat worker en terugval exact hetzelfde resultaat geven. Geen DOM, geen window-afhankelijkheden.
// Resultaten komen in summary.climbs / summary.paceZones / summary.halves.

(function (root) {
    'use strict';

    // ---------- Klimdetectie ----------
    const CLIMB = {
        MIN_LEN_M: 500,     // minimale lengte
        MIN_AVG: 3,         // minimaal gemiddeld % (stijging / lengte)
        MIN_GAIN_M: 15,     // minimale hoogtewinst (filtert GPS-ruis)
        DROP_M: 10,         // een daling van zoveel meter vanaf de top beëindigt de klim
        STEP_M: 20,         // raster waarop de hoogte wordt herberekend
        SMOOTH_HALF: 3,     // gladstrijken: ±3 rasterpunten (±60 m), 2 keer
        MAX_GRID: 20000
    };

    // Categorie zoals Strava: score = lengte (m) x gemiddeld %
    function climbCategory(lenM, avg) {
        const score = lenM * avg;
        if (score >= 80000) return 'HC';
        if (score >= 64000) return '1';
        if (score >= 32000) return '2';
        if (score >= 16000) return '3';
        if (score >= 8000) return '4';
        return '';
    }

    function boxBlur(a, half) {
        const n = a.length, pre = new Float64Array(n + 1), out = new Array(n);
        for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + a[i];
        for (let i = 0; i < n; i++) {
            const lo = Math.max(0, i - half), hi = Math.min(n - 1, i + half);
            out[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
        }
        return out;
    }

    // distances in km (oplopend), elevations in m, times = Date[]
    function detectClimbs(distances, elevations, times) {
        const n = distances ? distances.length : 0;
        if (n < 10 || !elevations || elevations.length !== n) return [];
        const totalM = distances[n - 1] * 1000;
        if (!(totalM >= CLIMB.MIN_LEN_M)) return [];

        let eMin = Infinity, eMax = -Infinity;
        for (let i = 0; i < n; i++) { const v = elevations[i]; if (v < eMin) eMin = v; if (v > eMax) eMax = v; }
        if (!(eMax - eMin >= CLIMB.MIN_GAIN_M)) return [];   // geen (bruikbare) hoogtedata

        const step = Math.max(CLIMB.STEP_M, totalM / CLIMB.MAX_GRID);
        const g = Math.floor(totalM / step) + 1;
        let e = new Array(g), idx = new Array(g);
        let j = 0;
        for (let k = 0; k < g; k++) {
            const d = (k * step) / 1000;
            while (j + 1 < n - 1 && distances[j + 1] < d) j++;
            const d0 = distances[j], d1 = distances[Math.min(j + 1, n - 1)];
            const f = d1 > d0 ? Math.min(1, Math.max(0, (d - d0) / (d1 - d0))) : 0;
            const e0 = elevations[j] || 0, e1 = elevations[Math.min(j + 1, n - 1)] || 0;
            e[k] = e0 + (e1 - e0) * f;
            idx[k] = f > 0.5 ? Math.min(j + 1, n - 1) : j;
        }
        e = boxBlur(boxBlur(e, CLIMB.SMOOTH_HALF), CLIMB.SMOOTH_HALF);

        const win = Math.max(1, Math.round(100 / step));   // maximale helling over 100 m
        const out = [];

        function evalClimb(s, p) {
            // Vlak stuk vooraan eraf: de klim begint bij het laatste punt dat nog op 'dalniveau' (+2 m) ligt
            const base = e[s] + 2;
            let k = s;
            for (let i = s; i < p; i++) if (e[i] <= base) k = i;
            s = k;
            const lenM = (p - s) * step, gain = e[p] - e[s];
            if (lenM < CLIMB.MIN_LEN_M || gain < CLIMB.MIN_GAIN_M) return;
            const avg = (gain / lenM) * 100;
            if (avg < CLIMB.MIN_AVG) return;
            let maxG = 0;
            for (let i = s; i + win <= p; i++) {
                const gr = ((e[i + win] - e[i]) / (win * step)) * 100;
                if (gr > maxG) maxG = gr;
            }
            const a = idx[s], b = idx[p];
            const tSec = (times && times[a] && times[b]) ? Math.max(0, (times[b] - times[a]) / 1000) : 0;
            out.push({
                startIdx: a, endIdx: b,
                startKm: +(s * step / 1000).toFixed(2),
                lengthM: Math.round(lenM),
                gainM: Math.round(gain),
                avgGrade: +avg.toFixed(1),
                maxGrade: +Math.min(maxG, 35).toFixed(1),
                timeSec: Math.round(tSec),
                startEle: Math.round(e[s]),
                topEle: Math.round(e[p]),
                cat: climbCategory(lenM, avg)
            });
        }

        let s = 0, p = 0;
        for (let i = 1; i < g; i++) {
            if (e[i] > e[p]) p = i;
            else if (p === s) { if (e[i] < e[s]) { s = i; p = i; } }
            else if (e[p] - e[i] >= CLIMB.DROP_M) { evalClimb(s, p); s = i; p = i; }
        }
        if (p > s) evalClimb(s, p);
        return out;
    }

    // ---------- Pace-/snelheidszones (voor ritten zonder hartslag) ----------
    // Ondergrenzen in km/u. Hardlopen: <7:00, 6:00-7:00, 5:30-6:00, 5:00-5:30, <5:00 min/km.
    const PACE_BOUNDS = { ride: [2, 15, 20, 25, 30], run: [2, 8.6, 10, 10.9, 12] };

    function computePaceZones(speeds, times, isRun) {
        const kind = isRun ? 'run' : 'ride';
        const b = PACE_BOUNDS[kind];
        const secs = [0, 0, 0, 0, 0];
        if (!speeds || !times || speeds.length < 2) return { v: 1, kind, bounds: b, secs };
        for (let i = 1; i < speeds.length; i++) {
            const dt = Math.min((times[i] - times[i - 1]) / 1000, 15);
            const v = speeds[i];
            if (!(dt > 0) || !(v >= b[0])) continue;
            let z = 0;
            for (let k = 4; k > 0; k--) if (v >= b[k]) { z = k; break; }
            secs[z] += dt;
        }
        return { v: 1, kind, bounds: b, secs: secs.map(Math.round) };
    }

    // ---------- Eerste vs tweede helft (pacing / verval) ----------
    function smoothedGain(el) {
        const n = el.length;
        if (n < 3) return 0;
        const HALF = 7, TH = 3, pre = [0];
        for (let i = 0; i < n; i++) pre.push(pre[i] + (el[i] || 0));
        const sm = new Array(n);
        for (let i = 0; i < n; i++) {
            const lo = Math.max(0, i - HALF), hi = Math.min(n - 1, i + HALF);
            sm[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
        }
        let gain = 0, ref = sm[0];
        for (let i = 1; i < n; i++) {
            const d = sm[i] - ref;
            if (d >= TH) { gain += d; ref = sm[i]; } else if (d <= -TH) ref = sm[i];
        }
        return gain;
    }

    // Splitsing op bewegende tijd (stilstand telt niet mee), zodat pauzes het resultaat niet scheeftrekken
    function computeHalves(distances, times, hr, elevations) {
        const n = distances ? distances.length : 0;
        if (n < 20 || !times) return null;
        const seg = [];
        let total = 0;
        for (let i = 1; i < n; i++) {
            const dt = (times[i] - times[i - 1]) / 1000, dd = distances[i] - distances[i - 1];
            const mov = dt > 0 && dt <= 15 && dd >= 0 && (dd / (dt / 3600)) > 2;
            seg.push(mov ? dt : 0);
            if (mov) total += dt;
        }
        if (total < 10 * 60) return null;     // te kort om iets zinnigs te zeggen
        const h = [{ t: 0, d: 0, hs: 0, ht: 0 }, { t: 0, d: 0, hs: 0, ht: 0 }];
        let acc = 0, split = -1;
        for (let i = 1; i < n; i++) {
            const dt = seg[i - 1];
            if (!dt) continue;
            const k = acc < total / 2 ? 0 : 1;
            if (k === 1 && split < 0) split = i;
            acc += dt;
            h[k].t += dt; h[k].d += distances[i] - distances[i - 1];
            if (hr && hr[i]) { h[k].hs += hr[i] * dt; h[k].ht += dt; }
        }
        if (split < 0 || h[0].t <= 0 || h[1].t <= 0) return null;
        const el = elevations || [];
        const part = (k, a, b) => ({
            distKm: +h[k].d.toFixed(2),
            timeSec: Math.round(h[k].t),
            speed: +(h[k].d / (h[k].t / 3600)).toFixed(1),
            avgHr: h[k].ht > 0 ? Math.round(h[k].hs / h[k].ht) : null,
            gainM: el.length ? Math.round(smoothedGain(el.slice(a, b))) : null
        });
        const A = part(0, 0, split), B = part(1, split, n);
        const out = { v: 1, splitIdx: split, first: A, second: B,
            speedChangePct: +(((B.speed / A.speed) - 1) * 100).toFixed(1),
            hrChangePct: (A.avgHr && B.avgHr) ? +(((B.avgHr / A.avgHr) - 1) * 100).toFixed(1) : null };
        // Efficiëntie (snelheid per hartslagslag) alleen als er hartslag is
        if (A.avgHr && B.avgHr) {
            const e1 = A.speed / A.avgHr, e2 = B.speed / B.avgHr;
            out.efficiencyChangePct = +(((e2 / e1) - 1) * 100).toFixed(1);
        }
        return out;
    }

    function analyzeExtras(distances, elevations, times, speeds, hrSmooth, isRun) {
        return {
            climbs: detectClimbs(distances, elevations, times),
            paceZones: computePaceZones(speeds, times, isRun),
            halves: computeHalves(distances, times, hrSmooth, elevations)
        };
    }

    root.AnalysisCore = { detectClimbs, computePaceZones, computeHalves, analyzeExtras, PACE_BOUNDS, CLIMB };
})(typeof self !== 'undefined' ? self : this);