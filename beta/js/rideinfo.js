// What the Android app shows while riding (core/Route.kt): the route in climbs, descents and flat stretches
// (grade over ±80 m, 3% threshold, stretches shorter than 150 m folded into their neighbour), the sharp turns
// (heading changes over 60° within 25 m), and the look-ahead line "בעוד 300 מ': עלייה של 1.2 ק"מ, +80 מ' (7%)".
const R = Math.PI / 180;
function gradeAround(r, i, half) {
  const n = r.pts.length; let a = i, b = i;
  while (a > 0 && r.cum[i] - r.cum[a] < half) a--;
  while (b < n - 1 && r.cum[b] - r.cum[i] < half) b++;
  const d = r.cum[b] - r.cum[a];
  return d < 5 ? 0 : ((r.pts[b].ele ?? 0) - (r.pts[a].ele ?? 0)) / d * 100;
}
function interp(r, arr, d) {
  let lo = 0, hi = r.cum.length - 1;
  if (d <= 0) return arr(0); if (d >= r.cum[hi]) return arr(hi);
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (r.cum[m] <= d) lo = m; else hi = m }
  const s = r.cum[hi] - r.cum[lo], t = s > 0 ? (d - r.cum[lo]) / s : 0;
  return arr(lo) + (arr(hi) - arr(lo)) * t;
}
export const eleAt = (r, d) => interp(r, i => r.pts[i].ele ?? 0, d);
export const gainAt = (r, d) => interp(r, i => r.gainAt[i], d);

/** [{s, e, t: 1 climb | -1 descent | 0 flat, length, net, gradePct}] */
export function segments(r) {
  if (r._segs) return r._segs;
  const n = r.pts.length, out = [];
  if (n < 2) return r._segs = out;
  const types = new Int8Array(n);
  for (let i = 0; i < n; i++) { const g = gradeAround(r, i, 80); types[i] = g >= 3 ? 1 : g <= -3 ? -1 : 0 }
  const runs = []; let s = 0;
  for (let i = 1; i < n; i++) if (types[i] !== types[i - 1] || i === n - 1) {
    const e = i === n - 1 ? r.cum[i] : (r.cum[i - 1] + r.cum[i]) / 2;
    runs.push({ s, e, t: types[i - 1] }); s = e;
  }
  for (let changed = true; changed && runs.length > 1;) {
    changed = false; let idx = -1, shortest = 150;
    runs.forEach((x, k) => { if (x.e - x.s < shortest) { shortest = x.e - x.s; idx = k } });
    if (idx < 0) break;
    const left = runs[idx - 1], right = runs[idx + 1], x = runs[idx];
    const target = !left ? right : !right ? left : left.t === right.t ? left : (left.e - left.s) >= (right.e - right.s) ? left : right;
    if (target === left) { left.e = x.e; runs.splice(idx, 1); if (right && right.t === left.t) { left.e = right.e; runs.splice(runs.indexOf(right), 1) } }
    else { right.s = x.s; runs.splice(idx, 1) }
    changed = true;
  }
  for (let k = 1; k < runs.length;) { if (runs[k].t === runs[k - 1].t) { runs[k - 1].e = runs[k].e; runs.splice(k, 1) } else k++ }
  for (const x of runs) { const len = x.e - x.s, net = eleAt(r, x.e) - eleAt(r, x.s); out.push({ ...x, length: len, net, gradePct: len > 0 ? net / len * 100 : 0 }) }
  return r._segs = out;
}

/** distances along the route of the sharp turns */
export function turns(r) {
  if (r._turns) return r._turns;
  const p = r.pts, c = r.cum, n = p.length, out = [];
  const bearing = (a, b) => (Math.atan2(Math.sin((b.lon - a.lon) * R) * Math.cos(b.lat * R), Math.cos(a.lat * R) * Math.sin(b.lat * R) - Math.sin(a.lat * R) * Math.cos(b.lat * R) * Math.cos((b.lon - a.lon) * R)) / R + 360) % 360;
  let a = 0, b = 0, last = -1e9;
  for (let i = 1; i < n - 1; i++) {
    while (a < i && c[i] - c[a] > 25) a++;
    if (b < i) b = i;
    while (b < n - 1 && c[b] - c[i] < 25) b++;
    if (c[i] - c[a] < 15 || c[b] - c[i] < 15) continue;
    let d = Math.abs(bearing(p[i], p[b]) - bearing(p[a], p[i])); if (d > 180) d = 360 - d;
    if (d > 60 && c[i] - last > 60) { out.push(c[i]); last = c[i] }
  }
  return r._turns = out;
}
export function nextTurnAfter(r, d) { for (const t of turns(r)) if (t > d) return t - d; return null }

export const fmtDist = m => m < 1000 ? `${Math.floor(m / 10) * 10} מ'` : `${(m / 1000).toFixed(1)} ק"מ`;
export const pct = g => `${Math.abs(g).toFixed(0)}%`;
export const TYPE_HE = { 1: 'עלייה', '-1': 'ירידה', 0: 'מישור' };

/** where he is along the route: the stretch now, what is left of it, the next one, and the look-ahead line */
export function stats(r, along) {
  const segs = segments(r);
  let k = segs.findIndex(x => along < x.e); if (k < 0) k = segs.length - 1;
  const seg = segs[k], next = segs[k + 1] || null;
  const left = seg ? Math.max(0, seg.e - along) : 0;
  let look;
  if (!next) look = `עוד ${fmtDist(Math.max(0, r.length - along))} לסיום`;
  else {
    const what = next.t === 1 ? `עלייה של ${fmtDist(next.length)}, ‎+${Math.max(0, Math.round(next.net))} מ' (${pct(next.gradePct)})`
      : next.t === -1 ? `ירידה של ${fmtDist(next.length)}, ‎-${Math.max(0, Math.round(-next.net))} מ' (${pct(next.gradePct)})` : `מישור של ${fmtDist(next.length)}`;
    look = `בעוד ${fmtDist(left)}: ${what}`;
  }
  return { seg, next, left, look };
}
