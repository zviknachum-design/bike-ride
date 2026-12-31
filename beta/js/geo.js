// Distances, route analysis and slope colours, shared by the page and the trail worker.
export const RAD = Math.PI / 180;

export function dist(a, b, c, d) {
  const x = (d - b) * RAD * Math.cos((a + c) / 2 * RAD), y = (c - a) * RAD;
  return 6371000 * Math.hypot(x, y);
}

/** pts: [{lat, lon, ele}] → cumulative metres, climb with a 3 m dead band, climb still ahead from each point */
export function analyze(pts) {
  const n = pts.length, cum = new Float64Array(n), gainAt = new Float64Array(n);
  let gain = 0, loss = 0, ref = pts[0]?.ele ?? 0;
  for (let i = 1; i < n; i++) {
    cum[i] = cum[i - 1] + dist(pts[i - 1].lat, pts[i - 1].lon, pts[i].lat, pts[i].lon);
    const e = pts[i].ele ?? ref;
    if (e - ref >= 3) { gain += e - ref; ref = e } else if (ref - e >= 3) { loss += ref - e; ref = e }
    gainAt[i] = gain;
  }
  const a = pts[0], z = pts[n - 1];
  const loop = n > 1 && dist(a.lat, a.lon, z.lat, z.lon) < 400;
  return { pts, cum, gainAt, length: cum[n - 1] || 0, gain, loss, loop };
}

export function difficulty(km, gain) {
  const perKm = km > 0 ? gain / km : 0;
  return perKm < 12 ? 'קל' : perKm < 25 ? 'בינוני' : 'קשה';
}

export function driveMin(lat, lon, lat2, lon2) {
  return Math.round(dist(lat, lon, lat2, lon2) / 1000 * 1.35 / 55 * 60);
}

/** colour by grade: climbs red (darker = steeper), descents blue, flat green */
export function gradeColor(g) {
  if (g >= 0.12) return '#5e0000';
  if (g >= 0.08) return '#a51212';
  if (g >= 0.04) return '#e53935';
  if (g > -0.04) return '#2e8b3a';
  if (g > -0.08) return '#3d8fe0';
  if (g > -0.12) return '#1456b8';
  return '#0b2a66';
}

/** pieces of about 60 m with their grade: [{from, to, grade}] (indices into pts) */
export function gradeRuns(r) {
  const out = [], p = r.pts;
  let i = 0;
  while (i < p.length - 1) {
    let j = i + 1;
    while (j < p.length - 1 && r.cum[j] - r.cum[i] < 60) j++;
    const d = r.cum[j] - r.cum[i];
    const g = d > 0 ? ((p[j].ele ?? 0) - (p[i].ele ?? 0)) / d : 0;
    out.push({ from: i, to: j, grade: g });
    i = j;
  }
  return out;
}

/** runs of the same colour joined, for drawing */
export function colorRuns(r) {
  const runs = gradeRuns(r), out = [];
  for (const s of runs) {
    const c = gradeColor(s.grade), last = out[out.length - 1];
    if (last && last.color === c) last.to = s.to; else out.push({ from: s.from, to: s.to, color: c });
  }
  return out;
}

export function fmtKm(m) { return (m / 1000).toFixed(m < 10000 ? 1 : 0) }

export function toGpx(name, pts) {
  const esc = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
  const body = pts.map(p => `<trkpt lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${p.ele != null ? `<ele>${Math.round(p.ele)}</ele>` : ''}${p.t ? `<time>${new Date(p.t).toISOString()}</time>` : ''}</trkpt>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="bike-nav web" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${esc(name)}</name><trkseg>\n${body}\n</trkseg></trk></gpx>\n`;
}

export function parseGpx(text) {
  const doc = new DOMParser().parseFromString(text, 'application/xml');
  let nodes = [...doc.getElementsByTagName('trkpt')];
  if (!nodes.length) nodes = [...doc.getElementsByTagName('rtept')];
  const pts = nodes.map(n => {
    const e = n.getElementsByTagName('ele')[0];
    return { lat: +n.getAttribute('lat'), lon: +n.getAttribute('lon'), ele: e ? +e.textContent : null };
  }).filter(p => isFinite(p.lat) && isFinite(p.lon));
  const nm = doc.getElementsByTagName('name')[0]?.textContent?.trim();
  return { name: nm || 'מסלול שטענתי', pts };
}

/** Israel elevation grid (Copernicus GLO-90): "DEM1", north, west, step (f64), rows, cols (i32), int16 LE rows */
export class Dem {
  constructor(buf) {
    this.v = new DataView(buf);
    this.north = this.v.getFloat64(4, true); this.west = this.v.getFloat64(12, true); this.step = this.v.getFloat64(20, true);
    this.rows = this.v.getInt32(28, true); this.cols = this.v.getInt32(32, true);
  }
  at(r, c) {
    r = Math.min(this.rows - 1, Math.max(0, r)); c = Math.min(this.cols - 1, Math.max(0, c));
    return this.v.getInt16(36 + (r * this.cols + c) * 2, true);
  }
  ele(lat, lon) {
    const fr = (this.north - lat) / this.step - 0.5, fc = (lon - this.west) / this.step - 0.5;
    if (fr < -1 || fc < -1 || fr > this.rows || fc > this.cols) return null;
    const r = Math.floor(fr), c = Math.floor(fc), dr = fr - r, dc = fc - c;
    return this.at(r, c) * (1 - dr) * (1 - dc) + this.at(r, c + 1) * (1 - dr) * dc + this.at(r + 1, c) * dr * (1 - dc) + this.at(r + 1, c + 1) * dr * dc;
  }
}

/** seeded random numbers (mulberry32) */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 };
}
