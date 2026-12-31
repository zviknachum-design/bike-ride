// The group's shared route database for the iPhone page (Firebase Firestore over plain HTTPS, no Firebase library).
// Same server, same rules and same point format as the Android app (shared-db/android/SharedRoutes.kt).
// Off until ENABLED is true and the project values are filled in.
//
// - join(name, code): anonymous sign-in + members/{uid} doc with the group code (the server checks the code).
// - every group route is kept in IndexedDB too, so the list works with no signal.
// - upload() puts a route in an outbox; flush()/sync() send it when the phone is online again.
// - built-in routes are never uploaded (canShare).

// from Firebase console > Project settings > Your apps > Web app config (not secrets). Filling in both turns it on.
const API_KEY = 'AIzaSyC6VmHdS5r2cQOC3BGnPKel1gh7-iEAQqU';
const PROJECT_ID = 'bike-nav-e5d0a';
export const ENABLED = !!(API_KEY && PROJECT_ID);

const DOCS = () => `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/(default)/documents`;
const DUP_SHARE = 0.9, DUP_METERS = 30, THIN_METERS = 10;

const meta = {
  get(k, d) { try { const v = localStorage.getItem('shared.' + k); return v == null ? d : JSON.parse(v) } catch { return d } },
  set(k, v) { localStorage.setItem('shared.' + k, JSON.stringify(v)) },
};

// ---------- IndexedDB: routes and outbox ----------
let dbp;
function db() {
  return dbp ||= new Promise((ok, bad) => {
    const r = indexedDB.open('bike-shared', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('routes', { keyPath: 'id' }); r.result.createObjectStore('outbox', { keyPath: 'id' }) };
    r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
  });
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((ok, bad) => {
    const t = d.transaction(store, mode), s = t.objectStore(store); let out;
    const req = fn(s); if (req) req.onsuccess = () => { out = req.result };
    t.oncomplete = () => ok(out); t.onerror = () => bad(t.error);
  });
}
const all = store => tx(store, 'readonly', s => s.getAll());

// ---------- sign-in ----------
export const isJoined = () => !!meta.get('uid') && meta.get('member', false);
export const myName = () => meta.get('name', '');
export const myUid = () => meta.get('uid', null);

async function token() {
  if (meta.get('idToken') && Date.now() < meta.get('expires', 0) - 60000) return meta.get('idToken');
  const refresh = meta.get('refresh');
  const res = refresh
    ? await fetch(`https://securetoken.googleapis.com/v1/token?key=${API_KEY}`, { method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'grant_type=refresh_token&refresh_token=' + encodeURIComponent(refresh) })
    : await fetch(`https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${API_KEY}`, { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: '{"returnSecureToken":true}' });
  if (!res.ok) throw new Error('אין חיבור לשרת המסלולים (' + res.status + ')');
  const j = await res.json();
  meta.set('idToken', j.idToken || j.id_token); meta.set('refresh', j.refreshToken || j.refresh_token);
  meta.set('uid', j.localId || j.user_id); meta.set('expires', Date.now() + (+(j.expiresIn || j.expires_in || 3600)) * 1000);
  return meta.get('idToken');
}

async function call(path, body, method = 'POST') {
  const res = await fetch(DOCS() + path, { method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + await token() },
    body: body == null ? undefined : JSON.stringify(body) });
  return { status: res.status, json: res.ok ? await res.json() : null };
}

/** joins the group with its code; false when the code is wrong */
export async function join(name, code) {
  await token();
  name = name.trim().slice(0, 40);
  const r = await call(`/members?documentId=${meta.get('uid')}`,
    { fields: { name: S(name), code: S(code.trim()), joined: I(Date.now()) } });
  if (r.status >= 200 && r.status < 300 || r.status === 409) { meta.set('member', true); meta.set('name', name); return true }
  if (r.status === 403) return false;
  throw new Error('אין חיבור לשרת המסלולים (' + r.status + ')');
}

// ---------- the local copy ----------
/** the group's routes kept on this phone, newest first: {id, name, by, byUid, km, gain, lat, lon, updated, pts:[[lat,lon,ele]...]} */
export async function routes() { return (await all('routes')).sort((a, b) => b.updated - a.updated) }

/** "המסלול הנבחר": the one the group rides, kept as a mark at the start of its name (same as the Android app v45) */
export const CHOSEN = '★ ';
export const isChosen = r => (r.name || '').startsWith(CHOSEN);
export const plainName = n => (n || '').startsWith(CHOSEN) ? n.slice(CHOSEN.length) : (n || '');
/** the chosen one first, then newest first */
export async function groupList() { return (await routes()).sort((a, b) => (isChosen(b) - isChosen(a)) || b.updated - a.updated) }
/** the group admin (set in the console) may take anyone's route out of the group; others only their own */
export const isAdmin = () => meta.get('admin', false);
export const canRemove = r => r.byUid === myUid() || isAdmin();

/** picks the route the group rides: it goes up again as "★ name" from the same start and parking, and every other
 *  route he may take out is taken out. Returns how many stayed (friends' routes, for a non-admin). */
export async function choose(r) {
  const keep = isChosen(r) && r.byUid === myUid() ? r.id : await upload(CHOSEN + plainName(r.name), r.pts, r.km, r.gain, [r.lat, r.lon]);
  let left = 0;
  for (const o of await routes()) if (o.id !== keep) { if (canRemove(o)) await remove(o.id, true); else left++ }
  await sync().catch(() => 0);
  return left;
}
/** after the group rode: the group's routes he may take out are taken out, so the list is clean next time */
export async function clearAfterRide() {
  let n = 0;
  for (const o of await routes()) if (canRemove(o)) { try { await remove(o.id, true); n++ } catch { } }
  return n;
}

/** brings the group's list from the server and makes the copy on this phone the same as the server (routes that
 *  never reached the server, or were taken off it, drop out). Returns how many changed. */
export async function sync() {
  if (!ENABLED || !isJoined()) return 0;
  try { await flush() } catch (e) { if (e.rejected) throw e }
  // admin or not (the console sets it): decides who may take others' routes out of the group
  try { const m = await call(`/members/${myUid()}`, null, 'GET'); if (m.json) meta.set('admin', m.json.fields?.admin?.booleanValue === true) } catch { }
  const server = new Map(); let since = 0;
  for (;;) {
    const r = await call(':runQuery', { structuredQuery: {
      from: [{ collectionId: 'routes' }],
      where: { fieldFilter: { field: { fieldPath: 'updated' }, op: 'GREATER_THAN', value: I(since) } },
      orderBy: [{ field: { fieldPath: 'updated' } }], limit: 300 } });
    if (r.status === 403) { meta.set('member', false); throw new Error('אתה כבר לא בקבוצה. צריך להצטרף שוב עם הקוד') }
    if (!r.json) throw new Error('אין חיבור לשרת המסלולים (' + r.status + ')');
    const docs = r.json.filter(x => x.document);
    for (const { document: d } of docs) {
      const id = d.name.split('/').pop(), f = d.fields, updated = +f.updated.integerValue;
      since = Math.max(since, updated);
      if (f.deleted?.booleanValue) { server.delete(id); continue }
      server.set(id, { id, name: f.name.stringValue, by: f.by?.stringValue || '', byUid: f.byUid.stringValue, km: num(f.km), gain: +f.gain.integerValue,
        lat: num(f.lat), lon: num(f.lon), updated, pts: decode(f.pts.stringValue) });
    }
    if (docs.length < 300) break;
  }
  const waiting = new Set((await all('outbox')).map(o => o.id));
  const local = await all('routes');
  let n = 0;
  for (const l of local) if (!server.has(l.id) && !waiting.has(l.id)) n++;
  for (const [id, r] of server) { const l = local.find(x => x.id === id); if (!l || l.updated !== r.updated) n++ }
  await tx('routes', 'readwrite', s => {
    for (const l of local) if (!server.has(l.id) && !waiting.has(l.id)) s.delete(l.id);
    for (const r of server.values()) s.put(r);
  });
  meta.set('lastSync', since);
  return n;
}

/** true when the route is on the server now (read back after sending) */
export async function onServer(id) {
  const r = await call(`/routes/${id}`, null, 'GET');
  return r.status === 200 && r.json?.fields?.deleted?.booleanValue !== true;
}

// ---------- upload ----------
/** the name of a group route that is the same way (90% of points within 30 m), or null */
export async function duplicateOf(pts) {
  if (pts.length < 2) return null;
  const step = Math.max(1, Math.floor(pts.length / 300)), sample = pts.filter((_, i) => i % step === 0);
  const key = (la, lo) => Math.floor(la / 0.0005) + ':' + Math.floor(lo / 0.0005);
  for (const o of await routes()) {
    const grid = new Map();
    for (const p of o.pts) { const k = key(p[0], p[1]); (grid.get(k) || grid.set(k, []).get(k)).push(p) }
    let near = 0;
    for (const p of sample) {
      let hit = false;
      for (let dy = -1; dy <= 1 && !hit; dy++) for (let dx = -1; dx <= 1 && !hit; dx++)
        for (const q of grid.get(key(p[0] + dy * 0.0005, p[1] + dx * 0.0005)) || []) if (meters(p[0], p[1], q[0], q[1]) < DUP_METERS) { hit = true; break }
      if (hit) near++;
    }
    if (near >= sample.length * DUP_SHARE) return o.name;
  }
  return null;
}

/** true when a route may go to the group: one he built, loaded or rode, never a built-in one */
export const canShare = item => true;   // every route can go to the group (Android v42+)

/** puts a route ([[lat,lon,ele]...], km, gain) in the outbox and sends it when possible. Ask about duplicateOf() first. */
export async function upload(name, pts, km, gain, park) {
  if (!ENABLED || !isJoined()) throw new Error('צריך להצטרף לקבוצה קודם');
  const t = thin(pts), now = Date.now();
  const id = (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + now).replace(/-/g, '').slice(0, 20);
  const fields = { name: S((name.trim() || 'מסלול').slice(0, 80)), by: S(myName()), byUid: S(meta.get('uid')),
    km: D(Math.round(km * 10) / 10), gain: I(Math.round(gain)), lat: D(park ? park[0] : t[0][0]), lon: D(park ? park[1] : t[0][1]),
    pts: S(encode(t)), n: I(t.length), created: I(now), updated: I(now), deleted: { booleanValue: false }, app: S('web') };
  await tx('outbox', 'readwrite', s => s.put({ id, fields }));
  // in his own group list right away, before any sync
  await tx('routes', 'readwrite', s => s.put({ id, name: fields.name.stringValue, by: myName(), byUid: meta.get('uid'), km: Math.round(km * 10) / 10,
    gain: Math.round(gain), lat: park ? park[0] : t[0][0], lon: park ? park[1] : t[0][1], updated: now, pts: t }));
  try { await flush() } catch (e) { if (e.rejected) throw e }   // no signal: it stays in the outbox and goes up later
  return id;
}

export async function pending() { return (await all('outbox')).length }
/** ids of the routes still waiting to go up */
export async function waitingIds() { return new Set((await all('outbox')).map(o => o.id)) }

/** sends what waits in the outbox; stops at the first network failure */
export async function flush() {
  for (const item of await all('outbox')) {
    const r = await call(`/routes?documentId=${item.id}`, { fields: item.fields });
    if (r.status >= 200 && r.status < 300 || r.status === 409) { await tx('outbox', 'readwrite', s => s.delete(item.id)); continue }
    if (r.status === 400 || r.status === 403) {
      // the server refused it: it will never go up, so it leaves the outbox and his list, and he is told (it was silent before)
      await tx('outbox', 'readwrite', s => s.delete(item.id));
      await tx('routes', 'readwrite', s => s.delete(item.id));
      const e = new Error(`השרת לא קיבל את המסלול "${item.fields.name.stringValue}" (קוד ${r.status}). הוא לא נשלח לקבוצה.`);
      e.rejected = true; throw e;
    }
    throw new Error('אין חיבור לשרת המסלולים (' + r.status + ')');
  }
}

// ---------- change and delete ----------
export const remove = (id, noSync) => patch(id, { deleted: { booleanValue: true } }, 'deleted', noSync);
export const rename = (id, name) => patch(id, { name: S(name.trim().slice(0, 80)) }, 'name');
async function patch(id, fields, field, noSync) {
  fields.updated = I(Date.now());
  const r = await call(`/routes/${id}?updateMask.fieldPaths=${field}&updateMask.fieldPaths=updated`, { fields }, 'PATCH');
  if (r.status === 403) throw new Error('אפשר לשנות רק מסלולים שהעלית');
  if (!r.json) throw new Error('אין חיבור לשרת המסלולים (' + r.status + ')');
  if (field === 'deleted') await tx('routes', 'readwrite', s => s.delete(id));
  if (!noSync) await sync();
}

// ---------- rochvim-kavuh routes: on the server for group members only (their permission for this group, 30.12.2026) ----------
// Never in the public site's files. Kept on the phone after the first load; loaded again only when pack/_meta changes.
let pdb;
function packDb() {
  return pdb ||= new Promise((ok, bad) => {
    const r = indexedDB.open('bike-pack', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('routes', { keyPath: 'id' });
    r.onsuccess = () => ok(r.result); r.onerror = () => bad(r.error);
  });
}
async function packTx(mode, fn) {
  const d = await packDb();
  return new Promise((ok, bad) => {
    const t = d.transaction('routes', mode), st = t.objectStore('routes'); let out;
    const req = fn(st); if (req) req.onsuccess = () => { out = req.result };
    t.oncomplete = () => ok(out); t.onerror = () => bad(t.error);
  });
}
/** the pack kept on this phone: {id, name, region, km, gain, pts:[[lat,lon,ele]...]} */
export async function packRoutes() { if (!isJoined()) return []; try { return await packTx('readonly', s => s.getAll()) || [] } catch { return [] } }

/** loads the pack from the server when it changed; returns how many routes came */
export async function syncPack() {
  if (!ENABLED || !isJoined()) return 0;
  const m = await call('/pack/_meta', null, 'GET');
  if (m.status === 404) return 0;
  if (!m.json) throw new Error('אין חיבור לשרת המסלולים (' + m.status + ')');
  const version = +m.json.fields.version.integerValue;
  if (version === meta.get('packVersion', 0) && (await packRoutes()).length) return 0;
  const got = []; let page = '';
  do {
    const r = await call('/pack?pageSize=200' + (page ? '&pageToken=' + encodeURIComponent(page) : ''), null, 'GET');
    if (!r.json) throw new Error('אין חיבור לשרת המסלולים (' + r.status + ')');
    for (const d of r.json.documents || []) {
      const id = d.name.split('/').pop(), f = d.fields;
      if (id.startsWith('_')) continue;
      got.push({ id, name: f.name.stringValue, region: f.region?.stringValue || '', km: num(f.km), gain: +f.gain.integerValue, pts: decode(f.pts.stringValue) });
    }
    page = r.json.nextPageToken || '';
  } while (page);
  await packTx('readwrite', st => { st.clear(); for (const x of got) st.put(x) });
  meta.set('packVersion', version);
  return got.length;
}

// ---------- helpers ----------
const S = v => ({ stringValue: v }), I = v => ({ integerValue: String(v) }), D = v => ({ doubleValue: v });
const num = v => v ? +(v.doubleValue ?? v.integerValue ?? 0) : 0;
function meters(a, b, c, d) {
  const R = 6371000, r = Math.PI / 180, x = (d - b) * r * Math.cos((a + c) / 2 * r), y = (c - a) * r;
  return Math.sqrt(x * x + y * y) * R;
}
function thin(pts) {
  if (pts.length < 3) return pts;
  const out = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) { const l = out[out.length - 1]; if (meters(l[0], l[1], pts[i][0], pts[i][1]) >= THIN_METERS) out.push(pts[i]) }
  out.push(pts[pts.length - 1]); return out;
}

// Google's encoded polyline with a third value, height in whole metres (same as Android).
export function encode(pts) {
  let s = '', pa = 0, po = 0, pe = 0;
  const put = v => { let x = v < 0 ? ~(v * 2) : v * 2; while (x >= 0x20) { s += String.fromCharCode((0x20 | (x & 0x1f)) + 63); x = Math.floor(x / 32) } s += String.fromCharCode(x + 63) };
  for (const p of pts) {
    const a = Math.round(p[0] * 1e5), o = Math.round(p[1] * 1e5), e = Math.round(p[2] || 0);
    put(a - pa); put(o - po); put(e - pe); pa = a; po = o; pe = e;
  }
  return s;
}
export function decode(s) {
  const out = []; let i = 0, a = 0, o = 0, e = 0;
  const next = () => { let shift = 0, res = 0, b; do { b = s.charCodeAt(i++) - 63; res += (b & 0x1f) * 2 ** shift; shift += 5 } while (b >= 0x20); return res % 2 ? -(res + 1) / 2 : res / 2 };
  while (i < s.length) { a += next(); o += next(); e += next(); out.push([a / 1e5, o / 1e5, e]) }
  return out;
}
