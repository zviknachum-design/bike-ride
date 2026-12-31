// Suggestions from the route collection, ported from the Android app's RouteBuilder:
// 1 a known route as it is, 2 a known route lightly changed (trimmed, doubled, or joined with another).
import { dist, analyze, difficulty, driveMin, rng } from './geo.js';

export const SRC_HE = { mine: 'מסלולים מוכרים', kkl: 'קק"ל', osm: 'מפת OSM', imported: 'מסלול שטענת', built: 'מסלול שבנית' };

function typeOf(r) { return r.loop ? 'מעגלי' : 'בכיוון אחד' }

function firstPart(r, d) {
  const out = [];
  for (let i = 0; i < r.pts.length; i++) {
    if (r.cum[i] <= d) out.push(r.pts[i]);
    else {
      const a = r.pts[i - 1], b = r.pts[i], t = (d - r.cum[i - 1]) / (r.cum[i] - r.cum[i - 1]);
      out.push({ lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (b.lon - a.lon) * t, ele: (a.ele ?? 0) + ((b.ele ?? 0) - (a.ele ?? 0)) * t });
      break;
    }
  }
  return out;
}
const outAndBack = p => p.concat(p.slice(0, -1).reverse());
const slice = (p, i, j) => i <= j ? p.slice(i, j + 1) : p.slice(i).concat(p.slice(0, j + 1));

export function variants(lib, q) {
  const out = [], target = (q.minKm + q.maxKm) / 2 * 1000;
  for (const lr of lib) {
    const r = lr.r;
    if (r.pts.length < 2) continue;
    out.push({ lr, how: 'asis', pts: r.pts });
    if (r.length > q.maxKm * 1000) {
      const d = Math.min(target / 2, r.length);
      out.push({ lr, how: 'trim', note: `${(d / 1000).toFixed(1)} ק"מ מתחילת המסלול וחזרה באותה דרך`, pts: outAndBack(firstPart(r, d)) });
    }
    if (!r.loop && r.length * 2 >= q.minKm * 1000 && r.length < q.minKm * 1000)
      out.push({ lr, how: 'double', note: 'הלוך וחזור על כל המסלול', pts: outAndBack(r.pts) });
  }
  crossings(lib, out, (q.minKm - 3) * 1000, (q.maxKm + 3) * 1000);
  for (const a of lib) for (const b of lib) {
    if (a === b) continue;
    const ae = a.r.pts[a.r.pts.length - 1], bs = b.r.pts[0], be = b.r.pts[b.r.pts.length - 1];
    let join = null;
    if (dist(ae.lat, ae.lon, bs.lat, bs.lon) < 300) join = a.r.pts.concat(b.r.pts);
    else if (dist(ae.lat, ae.lon, be.lat, be.lon) < 300 && !b.r.loop) join = a.r.pts.concat(b.r.pts.slice().reverse());
    if (join) out.push({ lr: a, how: 'join', other: b, pts: join });
  }
  return out;
}

function crossings(lib, out, minM, maxM) {
  if (lib.length < 2) return;
  const key = (a, b) => Math.floor(a / 0.001) * 100000 + Math.floor(b / 0.001);
  const grid = new Map();
  const samples = lib.map(lr => {
    const r = lr.r, idx = []; let last = -1e9;
    for (let i = 0; i < r.pts.length; i++) if (r.cum[i] - last >= 60) { idx.push(i); last = r.cum[i] }
    return idx;
  });
  samples.forEach((idx, n) => idx.forEach(i => {
    const p = lib[n].r.pts[i], k = key(p.lat, p.lon);
    let l = grid.get(k); if (!l) grid.set(k, l = []); l.push([n, i]);
  }));
  samples.forEach((idx, na) => {
    const a = lib[na].r, found = new Map();
    for (const i of idx) {
      if (a.cum[i] < 300 || a.length - a.cum[i] < 300) continue;
      const p = a.pts[i], c0 = Math.floor(p.lat / 0.001), c1 = Math.floor(p.lon / 0.001);
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        for (const [nb, j] of grid.get((c0 + dy) * 100000 + c1 + dx) || []) {
          if (nb === na || found.has(nb)) continue;
          const q = lib[nb].r.pts[j];
          if (dist(p.lat, p.lon, q.lat, q.lon) < 40) found.set(nb, [i, j]);
        }
      }
    }
    for (const [nb, [i, j]] of found) {
      const b = lib[nb].r;
      const len = a.loop && b.loop ? a.length + b.length : a.cum[i] + b.length - b.cum[j];
      if (len < minM || len > maxM) continue;
      let pts;
      if (a.loop && b.loop) pts = slice(a.pts, 0, i).concat(slice(b.pts, j, j === 0 ? b.pts.length - 1 : j - 1), a.pts.slice(i));
      else if (b.length - b.cum[j] > 1000) pts = a.pts.slice(0, i + 1).concat(b.pts.slice(j));
      else continue;
      out.push({ lr: lib[na], how: 'join', other: lib[nb], pts });
    }
  });
}

export function label(lr) { return lr.generic ? `מסלול מ${SRC_HE[lr.src] || 'המאגר'}` : lr.name }

/** every candidate from the collection, scored (lower = better) */
export function candidates(lib0, q, variant = 0) {
  const lib = lib0.filter(lr => {
    if (lr.closed) return false;
    const p = lr.r.pts[0];
    return (!q.region || lr.region === q.region) && (q.lat == null || driveMin(q.lat, q.lon, p.lat, p.lon) <= q.maxDrive + 15);
  });
  const rnd = rng(variant * 7919 + 1), all = [];
  for (const v of variants(lib, q)) {
    const s = v.pts[0];
    const drive = q.lat != null ? driveMin(q.lat, q.lon, s.lat, s.lon) : null;
    if (drive != null && drive > q.maxDrive) continue;
    if (v.how !== 'asis') {
      let m = 0; const step = Math.max(1, Math.floor(v.pts.length / 300));
      for (let k = 0; k + step < v.pts.length; k += step) m += dist(v.pts[k].lat, v.pts[k].lon, v.pts[k + step].lat, v.pts[k + step].lon);
      const km0 = m / 1000, off0 = km0 < q.minKm ? q.minKm - km0 : km0 > q.maxKm ? km0 - q.maxKm : 0;
      if (off0 > Math.max(5, q.maxKm - q.minKm) + 3) continue;
    }
    const r = v.how === 'asis' ? v.lr.r : analyze(v.pts);
    const km = r.length / 1000;
    const type = v.how === 'trim' || v.how === 'double' ? 'הלוך-חזור' : typeOf(r);
    if (q.type && q.type !== type) continue;
    const diff = difficulty(km, r.gain);
    if (q.diff && q.diff !== diff) continue;
    const kmOff = km < q.minKm ? q.minKm - km : km > q.maxKm ? km - q.maxKm : 0;
    if (kmOff > Math.max(5, q.maxKm - q.minKm)) continue;
    const gOff = r.gain < q.minGain ? q.minGain - r.gain : q.maxGain != null && r.gain > q.maxGain ? r.gain - q.maxGain : 0;
    const slack = Math.max(80, ((q.maxGain ?? q.minGain + 400) - q.minGain) * 0.25);
    if (gOff > slack) continue;
    let score = kmOff * 2 + Math.abs(km - (q.minKm + q.maxKm) / 2) * 0.1 + gOff / 40;
    if (drive != null) score += drive / 15;
    if (v.how !== 'asis') score += 0.3;
    if (variant > 0) score += rnd() * 1.6;
    let parts;
    if (v.how === 'asis') parts = `מסלול מוכן מ${SRC_HE[v.lr.src] || 'המאגר'}`;
    else if (v.how === 'join') parts = `מסלול משולב משני מסלולים: ${label(v.lr)} + ${label(v.other)}`;
    else parts = `חלק ממסלול: ${label(v.lr)}. ${v.note}`;
    all.push({
      kind: v.how === 'asis' ? 'asis' : 'changed', title: v.how === 'asis' ? v.lr.name : `${v.lr.name} (גרסה)`,
      base: v.lr.id, parts, r, km, gain: Math.round(r.gain), type, diff, drive, score, outOfRange: kmOff > 0 || gOff > 0
    });
  }
  return all.sort((a, b) => a.score - b.score);
}
