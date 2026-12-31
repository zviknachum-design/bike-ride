// Builds new loops from the trails on the map (OpenStreetMap data in OpenFreeMap vector tiles),
// in the background so the page stays smooth. Ported from the Android app's TrailGraph.
import { dist, Dem, rng } from './geo.js';

const Z = 14;
let tileTemplate = null, dem = null;
const tileCache = new Map();

// ---------- vector tile decoding (Mapbox Vector Tile spec 2) ----------
function decodeTile(buf, layerName, points) {
  const b = new Uint8Array(buf); let pos = 0;
  const varint = () => { let r = 0, s = 0, x; do { x = b[pos++]; r += (x & 0x7f) * 2 ** s; s += 7 } while (x & 0x80); return r };
  const skip = w => { if (w === 0) varint(); else if (w === 1) pos += 8; else if (w === 2) { const l = varint(); pos += l } else if (w === 5) pos += 4 };
  const str = end => new TextDecoder().decode(b.subarray(pos, end));
  const out = [];
  while (pos < b.length) {
    const tag = varint(), f = Math.floor(tag / 8), w = tag & 7;
    if (f !== 3 || w !== 2) { skip(w); continue }
    const len = varint(), end = pos + len;
    let name = '', extent = 4096; const keys = [], vals = [], feats = [];
    while (pos < end) {
      const t = varint(), ff = Math.floor(t / 8), ww = t & 7;
      if (ff === 1 && ww === 2) { const l = varint(); name = str(pos + l); pos += l }
      else if (ff === 2 && ww === 2) { const l = varint(); feats.push([pos, pos + l]); pos += l }
      else if (ff === 3 && ww === 2) { const l = varint(); keys.push(str(pos + l)); pos += l }
      else if (ff === 4 && ww === 2) {
        const l = varint(), ve = pos + l; let v = null;
        while (pos < ve) {
          const vt = varint(), vf = Math.floor(vt / 8), vw = vt & 7;
          if (vf === 1) { const sl = varint(); v = str(pos + sl); pos += sl }
          else if (vf === 2) { v = new DataView(b.buffer, b.byteOffset + pos, 4).getFloat32(0, true); pos += 4 }
          else if (vf === 3) { v = new DataView(b.buffer, b.byteOffset + pos, 8).getFloat64(0, true); pos += 8 }
          else if (vf === 4 || vf === 5) v = varint();
          else if (vf === 6) { const z = varint(); v = z % 2 ? -(z + 1) / 2 : z / 2 }
          else if (vf === 7) v = !!varint();
          else skip(vw);
        }
        vals.push(v);
      }
      else if (ff === 5 && ww === 0) extent = varint();
      else skip(ww);
    }
    if (name === layerName) {
      for (const [s, e] of feats) {
        pos = s; let type = 0; const props = {}; let geom = [];
        while (pos < e) {
          const t = varint(), ff = Math.floor(t / 8), ww = t & 7;
          if (ff === 2 && ww === 2) { const l = varint(), pe = pos + l; while (pos < pe) { const k = varint(), v = varint(); props[keys[k]] = vals[v] } }
          else if (ff === 3) type = varint();
          else if (ff === 4 && ww === 2) { const l = varint(), pe = pos + l; while (pos < pe) geom.push(varint()) }
          else skip(ww);
        }
        if (type !== 2 && !(points && type === 1)) continue;
        const lines = []; let x = 0, y = 0, i = 0, cur = null;
        while (i < geom.length) {
          const c = geom[i++], id = c & 7, n = c >> 3;
          if (id === 1 || id === 2) for (let k = 0; k < n; k++) {
            const dx = geom[i++], dy = geom[i++];
            x += dx % 2 ? -(dx + 1) / 2 : dx / 2; y += dy % 2 ? -(dy + 1) / 2 : dy / 2;
            if (id === 1) { cur = [x, y]; lines.push(cur) } else cur.push(x, y);
          }
        }
        out.push({ props, lines, extent });
      }
    }
    pos = end;
  }
  return out;
}

async function template() {
  if (tileTemplate) return tileTemplate;
  const j = await (await fetch('https://tiles.openfreemap.org/planet')).json();
  tileTemplate = j.tiles[0];
  return tileTemplate;
}

const rawCache = new Map();
function getRaw(x, y) {
  const k = x + '/' + y;
  if (!rawCache.has(k)) rawCache.set(k, template().then(t => fetch(t.replace('{z}', Z).replace('{x}', x).replace('{y}', y))).then(r => r.ok ? r.arrayBuffer() : null).catch(() => null));
  return rawCache.get(k);
}
async function getTile(x, y) {
  const k = x + '/' + y;
  if (tileCache.has(k)) return tileCache.get(k);
  const p = getRaw(x, y).then(buf => buf ? decodeTile(buf, 'transportation') : []).catch(() => []);
  tileCache.set(k, p);
  return p;
}
/** the points of interest of one tile: springs, water, viewpoints, cafés, historic sites, peaks, parking */
const POI_HE = { viewpoint: 'תצפית', spring: 'מעיין', drinking_water: 'מי שתייה', water_point: 'מי שתייה', fountain: 'מי שתייה', cafe: 'בית קפה / אוכל', restaurant: 'בית קפה / אוכל',
  fast_food: 'בית קפה / אוכל', ruins: 'אתר היסטורי', archaeological_site: 'אתר היסטורי', castle: 'אתר היסטורי', memorial: 'אתר היסטורי', monument: 'אתר היסטורי',
  attraction: 'אטרקציה', picnic_site: 'פיקניק', cave_entrance: 'מערה', parking: 'חניה', peak: 'פסגה', nature_reserve: 'שמורה', park: 'פארק', wood: 'יער', forest: 'יער' };
async function tilePois(x, y) {
  const buf = await getRaw(x, y); if (!buf) return [];
  const out = [];
  for (const layer of ['poi', 'mountain_peak']) for (const f of decodeTile(buf, layer, true)) {
    const kind = POI_HE[f.props.subclass] || POI_HE[f.props.class] || (layer === 'mountain_peak' ? 'פסגה' : null);
    if (!kind) continue;
    const name = f.props['name:he'] || f.props.name || null;
    for (const ln of f.lines) {
      const gx = (x * f.extent + ln[0]) / f.extent, gy = (y * f.extent + ln[1]) / f.extent, n = 2 ** Z;
      out.push({ kind, name, lon: gx / n * 360 - 180, lat: Math.atan(Math.sinh(Math.PI * (1 - 2 * gy / n))) / Math.PI * 180 });
    }
  }
  return out;
}

// ---------- which ways count as what ----------
const KIND = { SINGLE: 0, DIRT: 1, OTHER: 2, ROAD: 3 };
let PREF = [1.0, 1.0, 1.2, 4.0];
const KIND_HE = ['סינגל', 'דרך עפר', 'שביל', 'כביש קטן או רחוב'];
function kindOf(p) {
  const c = p.class, s = p.subclass;
  if (p.bicycle === 'no' || p.access === 'no' || p.access === 'private') return null;
  if (c === 'path') {
    if (s === 'steps' || s === 'pedestrian' || s === 'platform') return null;
    if (p.mtb_scale != null || s === 'cycleway' || s === 'bridleway') return KIND.SINGLE;
    if (s === 'path') return p.surface === 'paved' ? KIND.OTHER : KIND.SINGLE;
    return KIND.OTHER;      // footway and the like
  }
  if (c === 'track') return KIND.DIRT;
  if (c === 'minor' || c === 'service' || c === 'tertiary') return p.surface === 'unpaved' ? KIND.DIRT : KIND.ROAD;
  return null;               // main roads are left out
}

// ---------- graph ----------
class Heap {
  constructor() { this.a = [] }
  push(d, n) { const a = this.a; a.push([d, n]); let i = a.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (a[p][0] <= a[i][0]) break;[a[p], a[i]] = [a[i], a[p]]; i = p } }
  pop() {
    const a = this.a, top = a[0], last = a.pop();
    if (a.length) { a[0] = last; let i = 0; for (; ;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < a.length && a[l][0] < a[m][0]) m = l; if (r < a.length && a[r][0] < a[m][0]) m = r; if (m === i) break;[a[m], a[i]] = [a[i], a[m]]; i = m } }
    return top;
  }
  get size() { return this.a.length }
}

class Graph {
  constructor(ways) {
    // ways: {xs: global tile units, kind, oneway}
    this.lat = []; this.lon = []; this.gx = []; this.gy = [];
    const index = new Map(), N = 2 ** Z;
    const node = (x, y) => {
      const k = Math.round(x / 2) * 67108864 + Math.round(y / 2);
      let n = index.get(k);
      if (n === undefined) {
        n = this.lat.length; index.set(k, n);
        const ext = 4096 * N;
        this.lon.push(x / ext * 360 - 180);
        this.lat.push(Math.atan(Math.sinh(Math.PI * (1 - 2 * y / ext))) / Math.PI * 180);
        this.gx.push(x); this.gy.push(y);
      }
      return n;
    };
    const segs = new Map();
    const addSeg = (a, b, kind, ow) => {
      if (a === b) return;
      const lo = Math.min(a, b), hi = Math.max(a, b), key = lo * 4194304 + hi;
      const o = ow === 0 ? 0 : (a < b ? ow : -ow);
      const prev = segs.get(key);
      if (!prev || kind < prev.kind) segs.set(key, { a: lo, b: hi, kind, ow: o });
    };
    for (const w of ways) {
      let prev = node(w.xs[0], w.xs[1]);
      for (let i = 2; i < w.xs.length; i += 2) { const n = node(w.xs[i], w.xs[i + 1]); addSeg(prev, n, w.kind, w.ow); prev = n }
    }
    // join loose ends to a trail that passes within ~6 m (the tiles drop some junction points)
    const deg = new Map();
    for (const s of segs.values()) { deg.set(s.a, (deg.get(s.a) || 0) + 1); deg.set(s.b, (deg.get(s.b) || 0) + 1) }
    const C = 100, cells = new Map();
    const cellAdd = (k, s) => { let l = cells.get(k); if (!l) cells.set(k, l = []); l.push(s) };
    for (const s of segs.values()) {
      const x0 = Math.floor(Math.min(this.gx[s.a], this.gx[s.b]) / C), x1 = Math.floor(Math.max(this.gx[s.a], this.gx[s.b]) / C);
      const y0 = Math.floor(Math.min(this.gy[s.a], this.gy[s.b]) / C), y1 = Math.floor(Math.max(this.gy[s.a], this.gy[s.b]) / C);
      for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) cellAdd(cx * 1e6 + cy, s);
    }
    const dead = new Set();
    for (const [n, d] of deg) {
      if (d !== 1) continue;
      const x = this.gx[n], y = this.gy[n], cx = Math.floor(x / C), cy = Math.floor(y / C);
      let best = null, bd = 12, bt = 0;
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const s of cells.get((cx + i) * 1e6 + cy + j) || []) {
        if (s.a === n || s.b === n || dead.has(s)) continue;
        const ax = this.gx[s.a], ay = this.gy[s.a], bx = this.gx[s.b], by = this.gy[s.b];
        const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
        const t = l2 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l2)) : 0;
        const dd = Math.hypot(ax + t * dx - x, ay + t * dy - y);
        if (dd < bd) { bd = dd; best = s; bt = t }
      }
      if (!best) continue;
      if (bt <= 0.001) addSeg(n, best.a, best.kind, 0);
      else if (bt >= 0.999) addSeg(n, best.b, best.kind, 0);
      else {
        // split the passing segment at the loose end
        const key = best.a * 4194304 + best.b;
        if (segs.get(key) !== best) continue;
        segs.delete(key); dead.add(best);
        addSeg(best.a, n, best.kind, best.ow);
        addSeg(n, best.b, best.kind, best.ow);
      }
    }
    // chains between junctions become edges
    const dg = new Map(), at = new Map();
    for (const s of segs.values()) for (const v of [s.a, s.b]) { dg.set(v, (dg.get(v) || 0) + 1); let l = at.get(v); if (!l) at.set(v, l = []); l.push(s) }
    this.edges = []; this.adj = new Map();
    const used = new Set();
    const walk = (start, first) => {
      const pts = [start]; let cur = start, s = first, len = 0;
      const ow = s.ow === 0 ? 0 : (s.a === cur ? s.ow : -s.ow), kind = s.kind;
      for (; ;) {
        used.add(s);
        const nxt = s.a === cur ? s.b : s.a;
        len += dist(this.lat[cur], this.lon[cur], this.lat[nxt], this.lon[nxt]);
        pts.push(nxt); cur = nxt;
        if (dg.get(cur) !== 2) break;
        const cont = at.get(cur).find(x => !used.has(x));
        if (!cont) break;
        const cow = cont.ow === 0 ? 0 : (cont.a === cur ? cont.ow : -cont.ow);
        if (cont.kind !== kind || cow !== ow) break;
        s = cont;
      }
      const e = { id: this.edges.length, a: pts[0], b: pts[pts.length - 1], pts, length: len, kind, ow, f: 1 };
      this.edges.push(e);
      const add = (n, v) => { let l = this.adj.get(n); if (!l) this.adj.set(n, l = []); l.push(v) };
      if (ow >= 0) add(e.a, [e.id, 1]);
      if (ow <= 0) add(e.b, [e.id, -1]);
    };
    for (const [n, d] of dg) if (d !== 2) for (const s of at.get(n)) if (!used.has(s)) walk(n, s);
    for (const s of segs.values()) if (!used.has(s)) walk(s.a, s);
  }

  cost(e) { return e.length * PREF[e.kind] * e.f }

  nearestConnected(la, lo, maxM, minNet) {
    const comp = new Map(), compLen = [], und = new Map();
    for (const e of this.edges) for (const v of [e.a, e.b]) { let l = und.get(v); if (!l) und.set(v, l = []); l.push(e) }
    for (const n0 of und.keys()) {
      if (comp.has(n0)) continue;
      const id = compLen.length; let total = 0; const st = [n0]; comp.set(n0, id); const seen = new Set();
      while (st.length) {
        const n = st.pop();
        for (const e of und.get(n)) { if (!seen.has(e.id)) { seen.add(e.id); total += e.length } const m = e.a === n ? e.b : e.a; if (!comp.has(m)) { comp.set(m, id); st.push(m) } }
      }
      compLen.push(total);
    }
    let best = -1, bd = maxM;
    for (const n of this.adj.keys()) {
      if (compLen[comp.get(n)] < minNet) continue;
      const d = dist(la, lo, this.lat[n], this.lon[n]);
      if (d < bd) { bd = d; best = n }
    }
    return best >= 0 ? best : null;
  }

  shortest(from, to, avoid, maxLen, w = 1) {
    const d = new Map([[from, 0]]), len = new Map([[from, 0]]), prev = new Map(), h = new Heap();
    h.push(0, from);
    while (h.size) {
      const [dd, n] = h.pop();
      if (dd > d.get(n)) continue;
      if (n === to) break;
      for (const [ei, dir] of this.adj.get(n) || []) {
        const e = this.edges[ei], m = dir === 1 ? e.b : e.a, nl = len.get(n) + e.length;
        if (nl > maxLen) continue;
        const c = w >= 1 ? this.cost(e) : e.length * (1 + (PREF[e.kind] * e.f - 1) * w);
        const nd = dd + c * (avoid.has(ei) ? 10 : 1);
        if (nd < (d.get(m) ?? Infinity)) { d.set(m, nd); len.set(m, nl); prev.set(m, [ei, dir]); h.push(nd, m) }
      }
    }
    if (to !== from && !prev.has(to)) return null;
    const path = []; let cur = to;
    while (cur !== from) { const p = prev.get(cur); path.push(p); const e = this.edges[p[0]]; cur = p[1] === 1 ? e.a : e.b }
    return path.reverse();
  }

  points(steps) {
    const out = [];
    for (const [ei, dir] of steps) {
      const p = this.edges[ei].pts, seq = dir === 1 ? p : p.slice().reverse();
      seq.forEach((n, k) => { if (k > 0 || !out.length) out.push({ lat: this.lat[n], lon: this.lon[n] }) });
    }
    return out;
  }

  loops(start, minM, maxM, count, tries, seed, prefer) {
    const rnd = rng(seed), target = (minM + maxM) / 2, found = [];
    const consider = all => {
      let total = 0; for (const [ei] of all) total += this.edges[ei].length;
      if (total < minM || total > maxM) return;
      const seen = new Set(); let reused = 0, liked = 0, known = 0;
      const byKind = [0, 0, 0, 0];
      for (const [ei] of all) {
        const e = this.edges[ei];
        if (seen.has(ei)) reused += e.length; else seen.add(ei);
        byKind[e.kind] += e.length;
        if (prefer.has(e.kind)) liked += e.length;
        if (e.f < 1) known += e.length;
      }
      if (reused / total > 0.3) return;
      let spurs = 0;
      for (let k = 1; k < all.length; k++) if (all[k][0] === all[k - 1][0] && this.edges[all[k][0]].length < 1500) spurs++;
      const score = Math.abs(total - target) / target + (1 - liked / total) * 0.6 + reused / total * 2.5 + spurs * 0.3 - known / total * 1.5;
      found.push({ score, steps: all, length: total, byKind, known: known / total, reuse: reused / total });
    };
    // random walks that prefer singles and known trails, closed by the cheapest way back
    for (let t = 0; t < tries; t++) {
      const steps = [], usedE = new Set(); let cur = start, walked = 0;
      const turnBack = target * (0.35 + rnd() * 0.3);
      while (walked < turnBack) {
        const opts = (this.adj.get(cur) || []).filter(o => !usedE.has(o[0]));
        if (!opts.length) break;
        const w = opts.map(([ei]) => { const e = this.edges[ei]; return 1 / (PREF[e.kind] * e.f) * (e.length > 30 ? 1 : 0.3) });
        let r = rnd() * w.reduce((a, b) => a + b, 0), pick = opts[opts.length - 1];
        for (let i = 0; i < opts.length; i++) { r -= w[i]; if (r <= 0) { pick = opts[i]; break } }
        const e = this.edges[pick[0]];
        steps.push(pick); usedE.add(e.id); walked += e.length; cur = pick[1] === 1 ? e.b : e.a;
      }
      if (walked < minM * 0.25) continue;
      const back = this.shortest(cur, start, usedE, maxM - walked + 1);
      if (back) consider(steps.concat(back));
    }
    // loops through two turning points at the right distance: works where walks hit dead ends
    const d = new Map([[start, 0]]), h = new Heap(); h.push(0, start);
    while (h.size) {
      const [dd, n] = h.pop();
      if (dd > d.get(n) || dd > target) continue;
      for (const [ei, dir] of this.adj.get(n) || []) { const e = this.edges[ei], m = dir === 1 ? e.b : e.a, nd = dd + e.length; if (nd < (d.get(m) ?? Infinity)) { d.set(m, nd); h.push(nd, m) } }
    }
    const far = [...d].filter(([, v]) => v >= target * 0.15 && v <= target * 0.45).map(([k]) => k);
    if (far.length >= 2) for (let t = 0; t < Math.max(40, tries / 8); t++) {
      const a = far[Math.floor(rnd() * far.length)], b = far[Math.floor(rnd() * far.length)];
      if (a === b) continue;
      const w = t % 3 === 0 ? 1 : 0.35;
      const p1 = this.shortest(start, a, new Set(), maxM, w); if (!p1) continue;
      const used = new Set(p1.map(s => s[0]));
      const p2 = this.shortest(a, b, used, maxM, w); if (!p2) continue;
      p2.forEach(s => used.add(s[0]));
      const p3 = this.shortest(b, start, used, maxM, w); if (!p3) continue;
      consider(p1.concat(p2, p3));
    }
    found.sort((x, y) => x.score - y.score);
    const picked = [];
    for (const l of found) {
      const ids = new Set(l.steps.map(s => s[0]));
      const similar = picked.some(p => { let s = 0; for (const id of new Set(p.steps.map(x => x[0]))) if (ids.has(id)) s += this.edges[id].length; return s > 0.6 * Math.max(l.length, p.length) });
      if (!similar) picked.push(l);
      if (picked.length >= count) break;
    }
    return picked;
  }
}

function tileOf(lat, lon) {
  const n = 2 ** Z, x = Math.floor((lon + 180) / 360 * n);
  const y = Math.floor((1 - Math.log(Math.tan(lat * Math.PI / 180) + 1 / Math.cos(lat * Math.PI / 180)) / Math.PI) / 2 * n);
  return [x, y];
}

async function loadDem() {
  if (dem) return dem;
  const r = await fetch('../../data/israel.dem');
  dem = new Dem(await r.arrayBuffer());
  return dem;
}

async function waysAround(lat, lon, radius, progress) {
  const [cx, cy] = tileOf(lat, lon);
  const tileM = 40075016 * Math.cos(lat * Math.PI / 180) / 2 ** Z;
  const k = Math.ceil(radius / tileM), list = [];
  for (let i = -k; i <= k; i++) for (let j = -k; j <= k; j++) list.push([cx + i, cy + j]);
  const ways = [];
  for (let s = 0; s < list.length; s += 8) {
    const part = list.slice(s, s + 8);
    const res = await Promise.all(part.map(([x, y]) => getTile(x, y)));
    res.forEach((feats, idx) => {
      const [x, y] = part[idx];
      for (const f of feats) {
        const kind = kindOf(f.props); if (kind == null) continue;
        const ow = f.props.oneway === 1 ? 1 : f.props.oneway === -1 ? -1 : 0;
        for (const ln of f.lines) {
          const xs = new Array(ln.length);
          for (let i = 0; i < ln.length; i += 2) { xs[i] = x * f.extent + ln[i]; xs[i + 1] = y * f.extent + ln[i + 1] }
          if (f.extent !== 4096) for (let i = 0; i < xs.length; i++) xs[i] = xs[i] * 4096 / f.extent;
          ways.push({ xs, kind, ow });
        }
      }
    });
    progress && progress(Math.min(list.length, s + 8), list.length);
  }
  return ways;
}

/** points of interest within 250 m of a route: [{kind, name, lat, lon, km}] */
async function poisAlong(q) {
  const pts = q.pts, tiles = new Map();
  for (const [la, lo] of pts) { const [x, y] = tileOf(la, lo); tiles.set(x + '/' + y, [x, y]) }
  const all = (await Promise.all([...tiles.values()].slice(0, 80).map(([x, y]) => tilePois(x, y)))).flat();
  const out = [], seen = new Set();
  for (const p of all) {
    let bd = 1e9, bkm = 0;
    for (const [la, lo, m] of pts) { const d = dist(p.lat, p.lon, la, lo); if (d < bd) { bd = d; bkm = m / 1000 } }
    if (bd > (p.kind === 'חניה' ? 150 : 250)) continue;
    const key = p.kind + (p.name || '') + Math.round(bkm * 5);
    if (seen.has(key)) continue; seen.add(key);
    out.push({ ...p, km: bkm, off: bd });
  }
  return out.sort((a, b) => a.km - b.km);
}

/** shortcuts from where he is, along the map's trails, back onto a later part of the route or to its end */
async function shortcuts(q) {
  const left = q.total - q.along;
  const ways = await waysAround(q.lat, q.lon, Math.min(Math.max(3000, left / 2), 8000));
  if (!ways.length) return { error: 'לא הצלחתי לטעון שבילים מהמפה כאן. צריך חיבור לאינטרנט.' };
  const g = new Graph(ways);
  const nodes = [...g.adj.keys()];
  const nearestNode = (la, lo, maxM) => { let b = null, bd = maxM; for (const n of nodes) { const d = dist(la, lo, g.lat[n], g.lon[n]); if (d < bd) { bd = d; b = n } } return b };
  const start = nearestNode(q.lat, q.lon, 300);
  if (start == null) return { found: [] };
  const maxLen = Math.min(left, 12000);
  const d = new Map([[start, 0]]), len = new Map([[start, 0]]), prev = new Map(), h = new Heap(); h.push(0, start);
  while (h.size) {
    const [dd, n] = h.pop(); if (dd > d.get(n)) continue;
    for (const [ei, dir] of g.adj.get(n) || []) {
      const e = g.edges[ei], m = dir === 1 ? e.b : e.a, nl = len.get(n) + e.length;
      if (nl > maxLen) continue;
      const nd = dd + g.cost(e);
      if (nd < (d.get(m) ?? Infinity)) { d.set(m, nd); len.set(m, nl); prev.set(m, [ei, dir]); h.push(nd, m) }
    }
  }
  const cands = [];
  for (const [la, lo, cum, idx] of q.targets) {
    const node = nearestNode(la, lo, 120); if (node == null || !len.has(node)) continue;
    const saved = (cum - q.along) - len.get(node);
    if (saved < 500) continue;
    cands.push({ node, cum, idx, saved, pathM: len.get(node), toEnd: cum >= q.total - 1 });
  }
  cands.sort((a, b) => b.saved - a.saved);
  const pick = [];
  const end = cands.find(c => c.toEnd); if (end) pick.push(end);
  for (const c of cands) { if (pick.length >= 3) break; if (pick.every(p => Math.abs(p.cum - c.cum) >= 1500)) pick.push(c) }
  const dm = await loadDem().catch(() => null);
  const found = pick.map(c => {
    const steps = []; let cur = c.node;
    while (cur !== start) { const p = prev.get(cur); steps.push(p); const e = g.edges[p[0]]; cur = p[1] === 1 ? e.a : e.b }
    const path = g.points(steps.reverse());
    if (dm) path.forEach(p => { p.ele = dm.ele(p.lat, p.lon) ?? 0 });
    return { path, pathM: c.pathM, savedM: c.saved, toEnd: c.toEnd, rejoinM: c.cum, idx: c.idx };
  });
  return { found };
}

self.onmessage = async ev => {
  const q = ev.data;
  if (q.mode === 'pois') { try { self.postMessage({ pois: await poisAlong(q), reqId: q.reqId }) } catch (e) { self.postMessage({ pois: [], reqId: q.reqId, error: String(e && e.message || e) }) } return }
  if (q.mode === 'shortcut') { try { self.postMessage(await shortcuts(q)) } catch (e) { self.postMessage({ error: 'חיפוש קיצורי הדרך נכשל: ' + (e && e.message || e) }) } return }
  try {
    const radius = Math.min(10000, Math.max(3000, q.maxM / 4.5));
    const [cx, cy] = tileOf(q.lat, q.lon);
    const tileM = 40075016 * Math.cos(q.lat * Math.PI / 180) / 2 ** Z;
    const k = Math.ceil(radius / tileM);
    const list = [];
    for (let i = -k; i <= k; i++) for (let j = -k; j <= k; j++) list.push([cx + i, cy + j]);
    self.postMessage({ progress: 'טוען שבילים מהמפה', done: 0, of: list.length });
    const ways = []; let done = 0;
    const demP = loadDem();
    for (let s = 0; s < list.length; s += 8) {
      const part = list.slice(s, s + 8);
      const res = await Promise.all(part.map(([x, y]) => getTile(x, y)));
      res.forEach((feats, idx) => {
        const [x, y] = part[idx];
        for (const f of feats) {
          const kind = kindOf(f.props); if (kind == null) continue;
          const ow = f.props.oneway === 1 ? 1 : f.props.oneway === -1 ? -1 : 0;
          for (const ln of f.lines) {
            const xs = new Array(ln.length);
            for (let i = 0; i < ln.length; i += 2) { xs[i] = x * f.extent + ln[i]; xs[i + 1] = y * f.extent + ln[i + 1] }
            if (f.extent !== 4096) for (let i = 0; i < xs.length; i++) xs[i] = xs[i] * 4096 / f.extent;
            ways.push({ xs, kind, ow });
          }
        }
      });
      done += part.length;
      self.postMessage({ progress: 'טוען שבילים מהמפה', done, of: list.length });
    }
    if (!ways.length) { self.postMessage({ error: 'לא הצלחתי לטעון שבילים מהמפה באזור הזה. צריך חיבור לאינטרנט.' }); return }
    self.postMessage({ progress: 'מחפש מסלול מעגלי יפה' });
    const g = new Graph(ways);
    // trails that known routes use are preferred (cost x0.55)
    if (q.known?.length) {
      const cell = (a, b) => Math.floor(a / 0.0003) * 1e6 + Math.floor(b / 0.0003);
      const grid = new Set();
      for (let i = 0; i < q.known.length; i += 2) grid.add(cell(q.known[i], q.known[i + 1]));
      for (const e of g.edges) {
        let on = 0, n = 0; const step = Math.max(1, Math.floor(e.pts.length / 10));
        for (let i = 0; i < e.pts.length; i += step) {
          n++; const la = g.lat[e.pts[i]], lo = g.lon[e.pts[i]];
          let hit = false;
          for (let a = -1; a <= 1 && !hit; a++) for (let b = -1; b <= 1 && !hit; b++) if (grid.has((Math.floor(la / 0.0003) + a) * 1e6 + Math.floor(lo / 0.0003) + b)) hit = true;
          if (hit) on++;
        }
        if (on / n >= 0.5) e.f = 0.55;
      }
    }
    const start = g.nearestConnected(q.lat, q.lon, 2500, q.minM * 0.5);
    if (start == null) { self.postMessage({ error: 'אין רשת שבילים מספיק גדולה ליד נקודת ההתחלה.' }); return }
    // surfaces he ticked, in the order ticked, are preferred (1, 1.25, 1.5); unticked cost 3x; none ticked = all equal
    const order = q.prefer || [];
    PREF = order.length ? [0, 1, 2].map(k => order.includes(k) ? 1 + 0.25 * order.indexOf(k) : 3).concat(4) : [1.0, 1.0, 1.2, 4.0];
    const prefer = new Set(order.length ? order : [0, 1, 2]);
    const many = q.minGain > 0 || q.maxGain != null;
    const loops = g.loops(start, q.minM, q.maxM, many ? 40 : 6, many ? 1500 : 500, 7 + 101 * (q.variant || 0), prefer);
    const d = await demP.catch(() => null);
    const out = loops.map(l => {
      const pts = g.points(l.steps);
      if (d) pts.forEach(p => { p.ele = d.ele(p.lat, p.lon) ?? 0 });
      return { pts, length: l.length, byKind: l.byKind, known: l.known, score: l.score };
    });
    self.postMessage({ loops: out, kinds: KIND_HE, startLat: g.lat[start], startLon: g.lon[start] });
  } catch (e) {
    self.postMessage({ error: 'בניית לולאה מהמפה נכשלה: ' + (e && e.message || e) });
  }
};
