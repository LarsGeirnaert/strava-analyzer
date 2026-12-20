// gpx-worker.js - GPX-parsing en -analyse buiten de hoofdthread.
// Een Web Worker heeft geen DOMParser: de XML wordt hier met een regex-scanner gelezen.
// De berekeningen zijn een 1-op-1 port van parseGPXData() in app.js (zelfde resultaat, zelfde velden),
// zodat de hoofdthread bij ritten van 150+ km niet meer vastloopt.
// Instellingen die normaal uit window komen (hartslagzones, gewichten, METRICS_V) komen mee in `cfg`.
//
// Berichten:  { id, op: 'analyze', xml, fileName, isExisting, forceType, cfg }  -> { id, ok, data }
//             { id, op: 'route',   xml, step }                                  -> { id, ok, data: [[lat,lng],...] }
// Fase 2 (klimdetectie, pace-zones, helften) zit in analysis-core.js en wordt in analyze() aangeroepen.

'use strict';

// Gedeelde analyse (klimmen, pace-zones, helften): zelfde bestand als op de hoofdthread, dus identiek resultaat
try { importScripts('analysis-core.js'); } catch (e) { /* zonder core: geen extra's, de rest werkt gewoon */ }

// ---------- XML lezen ----------
const decodeXml = s => s.replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

const RE_LAT = /\blat\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const RE_LON = /\blon\s*=\s*(?:"([^"]*)"|'([^']*)')/;
const RE_ELE = /<ele>\s*([^<]*?)\s*<\/ele>/;
const RE_TIME = /<time>\s*([^<]*?)\s*<\/time>/;
const RE_HR = /<(?:[\w.-]+:)?hr>\s*([^<]*?)\s*<\/(?:[\w.-]+:)?hr>/;
const RE_NAME = /<name\b[^>]*>([\s\S]*?)<\/name>/;

function scanPoints(xml) {
    for (const tag of ['trkpt', 'rtept']) {
        const re = new RegExp('<' + tag + '\\b([^>]*?)(?:\\/>|>([\\s\\S]*?)<\\/' + tag + '>)', 'g');
        const out = [];
        let m;
        while ((m = re.exec(xml))) {
            const a = m[1], inner = m[2] || '';
            const lat = RE_LAT.exec(a), lon = RE_LON.exec(a);
            const ele = RE_ELE.exec(inner), time = RE_TIME.exec(inner), hr = RE_HR.exec(inner);
            out.push({
                lat: lat ? (lat[1] != null ? lat[1] : lat[2]) : NaN,
                lon: lon ? (lon[1] != null ? lon[1] : lon[2]) : NaN,
                ele: ele ? ele[1] : undefined,
                time: time ? time[1] : undefined,
                hr: hr ? hr[1] : undefined
            });
        }
        if (out.length) return out;
    }
    return [];
}

// ---------- Hulpfuncties (port van app.js) ----------
function distKm(lat1, lon1, lat2, lon2) {
    const p = Math.PI / 180;
    const a = 0.5 - Math.cos((lat2 - lat1) * p) / 2 + Math.cos(lat1 * p) * Math.cos(lat2 * p) * (1 - Math.cos((lon2 - lon1) * p)) / 2;
    return 12742 * Math.asin(Math.sqrt(a));
}

function applyMedianFilter(data, windowSize) {
    const result = [];
    const half = Math.floor(windowSize / 2);
    for (let i = 0; i < data.length; i++) {
        const start = Math.max(0, i - half), end = Math.min(data.length, i + half + 1);
        const slice = data.slice(start, end).filter(v => !isNaN(v));
        if (slice.length === 0) { result.push(0); continue; }
        slice.sort((a, b) => a - b);
        result.push(slice[Math.floor(slice.length / 2)]);
    }
    return result;
}

function smoothArray(data, windowSize) {
    return data.map((val, idx, arr) => {
        if (val === undefined || val === null || isNaN(val)) return 0;
        const start = Math.max(0, idx - windowSize), end = Math.min(arr.length, idx + windowSize + 1);
        let sum = 0, count = 0;
        for (let k = start; k < end; k++) { if (!isNaN(arr[k])) { sum += arr[k]; count++; } }
        return count > 0 ? sum / count : 0;
    });
}

function computeRunMaxSpeed(distances, times) {
    const WIN_MS = 15000, SKIP_MS = 60000, CAP_KMH = 32;
    if (!distances || !times || times.length < 2) return 0;
    const t0 = times[0].getTime();
    let best = 0, j = 0;
    for (let i = 1; i < times.length; i++) {
        const ti = times[i].getTime();
        if (ti - t0 < SKIP_MS) continue;
        while (j + 1 < i && ti - times[j + 1].getTime() >= WIN_MS) j++;
        const dtMs = ti - times[j].getTime();
        if (dtMs < WIN_MS) continue;
        const v = (distances[i] - distances[j]) / (dtMs / 3600000);
        if (v > best && v < CAP_KMH) best = v;
    }
    return best;
}

function computeSmoothedGain(elevations) {
    const n = elevations ? elevations.length : 0;
    if (n < 3) return 0;
    const HALF = 7, THRESHOLD_M = 3;
    const pre = [0];
    for (let i = 0; i < n; i++) pre.push(pre[i] + (elevations[i] || 0));
    const sm = new Array(n);
    for (let i = 0; i < n; i++) {
        const lo = Math.max(0, i - HALF), hi = Math.min(n - 1, i + HALF);
        sm[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
    }
    let gain = 0, ref = sm[0];
    for (let i = 1; i < n; i++) {
        const diff = sm[i] - ref;
        if (diff >= THRESHOLD_M) { gain += diff; ref = sm[i]; }
        else if (diff <= -THRESHOLD_M) { ref = sm[i]; }
    }
    return gain;
}

function calculateFastestSegments(distances, times, isRun) {
    const results = [];
    if (!distances || distances.length === 0) return results;
    const totalDist = distances[distances.length - 1];
    const kList = isRun
        ? [1, 2, 3, 5, 10, 15, 21.1, 30, 42.2]
        : Array.from({ length: 20 }, (_, n) => (n + 1) * 5);
    for (const k of kList) {
        if (totalDist < k) break;
        let bestTimeMs = Infinity, bestStartIdx = 0, bestEndIdx = 0, found = false;
        let startIdx = 0, endIdx = 1;
        while (endIdx < distances.length) {
            const currentDist = distances[endIdx] - distances[startIdx];
            if (currentDist >= k) {
                const timeDiff = times[endIdx] - times[startIdx];
                if (timeDiff < bestTimeMs) { bestTimeMs = timeDiff; bestStartIdx = startIdx; bestEndIdx = endIdx; found = true; }
                startIdx++;
            } else {
                endIdx++;
            }
        }
        if (found) {
            results.push({ distance: k, timeMs: bestTimeMs, speed: k / (bestTimeMs / 3600000), startIdx: bestStartIdx, endIdx: bestEndIdx });
        }
    }
    return results;
}

// ---------- Hartslagzones (port van running.js; grenzen komen uit cfg.bounds) ----------
function zoneIndex(hr, bounds) {
    for (let i = 4; i > 0; i--) if (hr >= bounds[i].lo) return i;
    return 0;
}
function computeZoneSeconds(hr, times, bounds) {
    const secs = [0, 0, 0, 0, 0];
    if (!hr || hr.length < 2 || !times) return secs;
    for (let i = 1; i < hr.length; i++) {
        const dt = Math.min((times[i] - times[i - 1]) / 1000, 15);
        if (!(dt > 0) || !hr[i]) continue;
        secs[zoneIndex(hr[i], bounds)] += dt;
    }
    return secs.map(s => Math.round(s));
}
function computeRunMetrics(hr, times, distances, bounds) {
    const out = { hrDrift: null, z2Speed: null };
    if (!hr || hr.length < 2 || !times || !distances) return out;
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
    seg.forEach(x => { if (x.hr < bounds[2].lo) { t2 += x.dt; d2 += x.dd; } });
    if (t2 >= 120 && d2 > 0) out.z2Speed = Math.round((d2 / (t2 / 3600)) * 10) / 10;
    return out;
}

function detectSport(nameStr, avgSpeed, maxSpeed) {
    if (/hardloop|\brun\b|running|joggen|\bjog\b/i.test(nameStr || '')) return 'run';
    if (avgSpeed > 0 && avgSpeed <= 14 && maxSpeed <= 26) return 'run';
    return 'ride';
}

// ---------- Hoofdberekening ----------
function processTrackPoints(pts, cfg) {
    const latlngs = [], elevations = [], distances = [], times = [];
    const rawSpeeds = [], rawPowers = [], rawHr = [];
    let totalDist = 0, elevationGain = 0, startTime = null, endTime = null, movingTimeMs = 0;
    const totalWeight = (cfg.riderWeight || 75) + (cfg.bikeWeight || 9);
    const now = Date.now();

    for (let i = 0; i < pts.length; i++) {
        const p = pts[i];
        const lat = parseFloat(p.lat), lon = parseFloat(p.lon);
        if (isNaN(lat) || isNaN(lon)) continue;
        const ele = parseFloat(p.ele || 0);
        const t = new Date(p.time || now + i * 1000);
        const n = latlngs.length;   // index van dit punt in de (gefilterde) reeksen

        latlngs.push([lat, lon]); elevations.push(ele); times.push(t);
        const hrVal = p.hr !== undefined ? parseInt(p.hr, 10) : NaN;
        rawHr.push(hrVal >= 30 && hrVal <= 230 ? hrVal : null);

        let currentSpeed = 0, currentPower = 0;
        if (n === 0) {
            startTime = t;
            rawSpeeds.push(0); rawPowers.push(0);
        } else {
            const distDiff = distKm(latlngs[n - 1][0], latlngs[n - 1][1], lat, lon);
            totalDist += distDiff;
            const eleDiff = ele - elevations[n - 1];
            if (eleDiff > 0) elevationGain += eleDiff;

            const timeDiffMs = t - times[n - 1];
            const timeDiffHours = timeDiffMs / 3600000;
            if (timeDiffHours > 0.0000001 && distDiff > 0) currentSpeed = distDiff / timeDiffHours;
            if (currentSpeed > 100 || isNaN(currentSpeed)) currentSpeed = rawSpeeds[n - 1] || 0;
            if (currentSpeed > 2.0) movingTimeMs += timeDiffMs;

            const v = currentSpeed / 3.6;
            const grade = (distDiff * 1000) > 0 ? eleDiff / (distDiff * 1000) : 0;
            if (v > 1) {
                const pRolling = 9.8 * totalWeight * v * 0.005;
                const pGravity = 9.8 * totalWeight * v * grade;
                const pDrag = 0.5 * 1.225 * 0.4 * v * v * v;
                currentPower = Math.max(0, pRolling + pGravity + pDrag);
            }
            rawSpeeds.push(currentSpeed); rawPowers.push(currentPower);
        }
        endTime = t;
        distances.push(totalDist);
    }
    return { latlngs, elevations, distances, times, rawSpeeds, rawPowers, rawHr, totalDist, elevationGain, startTime, endTime, movingTimeMs };
}

function processHeartrateData(rawHr, times, smoothSpeeds, distances, cfg) {
    const validHr = rawHr.filter(v => v !== null);
    const hrMaxSetting = cfg.hrMax || 190;
    let hrSmooth = [], avgHr = 0, maxHr = 0, hrZones = null;

    if (validHr.length > Math.max(10, rawHr.length * 0.3)) {
        let last = validHr[0];
        const filled = rawHr.map(v => { if (v !== null) last = v; return last; });
        hrSmooth = smoothArray(applyMedianFilter(filled, 5), 2).map(v => Math.round(v));
        avgHr = Math.round(hrSmooth.reduce((s, v) => s + v, 0) / hrSmooth.length);
        let mx = -Infinity;
        for (let i = 0; i < hrSmooth.length; i++) if (hrSmooth[i] > mx) mx = hrSmooth[i];   // geen Math.max(...spread): crasht bij zeer lange ritten
        maxHr = mx;
        hrZones = cfg.bounds ? computeZoneSeconds(hrSmooth, times, cfg.bounds) : null;
    }
    const runMetrics = (hrSmooth.length && cfg.bounds) ? computeRunMetrics(hrSmooth, times, distances, cfg.bounds) : null;
    return {
        hasHr: hrSmooth.length > 0, avgHr, maxHr, hrZones, hrSmooth,
        hrDrift: runMetrics ? runMetrics.hrDrift : null,
        z2Speed: runMetrics ? runMetrics.z2Speed : null,
        metricsV: cfg.metricsV || 2,
        hrMaxUsed: hrSmooth.length ? hrMaxSetting : null
    };
}

function analyze(msg) {
    const { xml, fileName, isExisting, forceType } = msg;
    const cfg = msg.cfg || {};

    let displayName = fileName;
    if (!isExisting) {
        const nm = RE_NAME.exec(xml);
        if (nm) displayName = decodeXml(nm[1]).trim();
    }

    const pts = scanPoints(xml);
    if (!pts.length) return null;
    const tp = processTrackPoints(pts, cfg);
    const { latlngs, elevations, distances, times, rawSpeeds, rawPowers, rawHr, totalDist, elevationGain, startTime, endTime, movingTimeMs } = tp;
    if (!latlngs.length) return null;

    // Snelheid en vermogen gladstrijken
    const cleanSpeeds = applyMedianFilter(rawSpeeds, 5);
    const smoothSpeeds = smoothArray(cleanSpeeds, 4);
    const smoothPowers = smoothArray(rawPowers, 6);
    let rideMaxSpeed = 0;
    for (let i = 0; i < smoothSpeeds.length; i++) {
        const s = smoothSpeeds[i];
        if (!isNaN(s) && s < 85 && s > rideMaxSpeed) rideMaxSpeed = s;
    }

    // Soort activiteit, gemiddelde en max. snelheid
    const movingHours = movingTimeMs / 3600000;
    const avgSpeed = movingHours > 0 ? totalDist / movingHours : 0;
    const sport = forceType || detectSport(`${displayName} ${displayName}`, avgSpeed, Math.min(avgSpeed * 1.5, 50));
    let maxSpeed = rideMaxSpeed;
    if (sport === 'run') {
        const runMax = computeRunMaxSpeed(distances, times);
        maxSpeed = runMax > 0 ? runMax : Math.min(rideMaxSpeed, avgSpeed * 1.5);
    }

    const hrData = processHeartrateData(rawHr, times, smoothSpeeds, distances, cfg);
    hrData.hrZonesSig = cfg.zoneSig || null;
    const extras = self.AnalysisCore
        ? self.AnalysisCore.analyzeExtras(distances, elevations, times, smoothSpeeds, hrData.hrSmooth, sport === 'run')
        : {};

    return {
        fileName: displayName,
        summary: {
            distanceKm: totalDist.toFixed(2),
            elevationGain: Math.round(sport === 'run' ? computeSmoothedGain(elevations) : elevationGain),
            avgSpeed: avgSpeed.toFixed(1),
            maxSpeed: maxSpeed,
            durationSec: movingTimeMs / 1000,
            elapsedSec: (endTime - startTime) / 1000,
            rideDate: startTime ? startTime.toISOString() : new Date().toISOString(),
            segments: calculateFastestSegments(distances, times, sport === 'run'),
            type: sport,
            hasHr: hrData.hasHr,
            avgHr: hrData.avgHr,
            maxHr: hrData.maxHr,
            hrZones: hrData.hrZones,
            hrZonesSig: hrData.hrZonesSig,
            hrDrift: hrData.hrDrift,
            z2Speed: hrData.z2Speed,
            metricsV: hrData.metricsV,
            hrMaxUsed: hrData.hrMaxUsed,
            climbs: extras.climbs || [],
            paceZones: extras.paceZones || null,
            halves: extras.halves || null
        },
        uiData: { latlngs, elevations, distances, speeds: smoothSpeeds, powers: smoothPowers, durationMs: movingTimeMs, times, hr: hrData.hrSmooth }
    };
}

// Alleen de route (elke `step`-e punt, 5 decimalen): veel lichter dan een volledige analyse
function routeOnly(xml, step) {
    step = Math.max(1, step | 0 || 5);
    const out = [];
    let k = 0;
    for (const p of scanPoints(xml)) {
        const lat = parseFloat(p.lat), lon = parseFloat(p.lon);
        if (isNaN(lat) || isNaN(lon)) continue;
        if (k % step === 0) out.push([+lat.toFixed(5), +lon.toFixed(5)]);
        k++;
    }
    return out;
}

self.onmessage = function (e) {
    const msg = e.data || {};
    try {
        const data = msg.op === 'route' ? routeOnly(msg.xml, msg.step) : analyze(msg);
        self.postMessage({ id: msg.id, ok: true, data });
    } catch (err) {
        self.postMessage({ id: msg.id, ok: false, error: String(err && err.message || err) });
    }
};