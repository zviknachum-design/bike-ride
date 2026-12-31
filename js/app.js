// The iPhone page of the off-road riding app, laid out like the Android app (v45): a home screen with the same buttons,
// "המסלולים שלי", "הרכיבות שלי", "בנה לי מסלול" with two result tabs, the group's list (cards, chosen route, add and
// remove), and a full-screen map with a side tools tab and a data panel that slides up.
import { dist, analyze, difficulty, driveMin, colorRuns, gradeRuns, gradeColor, fmtKm, toGpx, parseGpx, Dem } from './geo.js';
import { candidates, label, SRC_HE } from './builder.js';
import * as G from './shared.js';
import * as RT from './ridetime.js';
import { ourStyle, setAllTrails } from './ourmap.js';
import { stats as rideStats, nextTurnAfter, gainAt, fmtDist, pct, TYPE_HE } from './rideinfo.js';
SRC_HE.shared = 'הקבוצה';
SRC_HE.rochvim = 'רוכבים קבוע';
SRC_HE.ride = 'רכיבה שהקלטת';

export const VERSION = '0.1.45 · אתר 9';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { toast('אין מקום לשמור בטלפון'); return false } }
};
const flat = pts => pts.flatMap(p => [+p.lat.toFixed(5), +p.lon.toFixed(5), Math.round(p.ele ?? 0)]);
const unflat = a => { const o = []; for (let i = 0; i < a.length; i += 3) o.push({ lat: a[i], lon: a[i + 1], ele: a[i + 2] }); return o };
const km1 = m => (m / 1000).toFixed(1);
const settings = () => Object.assign({ screen: 'on', offM: 60, offSound: true }, store.get('bike.set', {}));
const home = () => store.get('bike.home', null);

let lib = [], me = null, dem = null, parkGrid = null;

function toast(t, ms = 3000) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms) }

/** a dialog: buttons [{t, cls}], body HTML; resolves {i, el} (i = -1 when closed by tapping outside) */
function dialog(title, text, buttons, body = '', onOpen) {
  return new Promise(res => {
    $('dlgTitle').textContent = title || ''; $('dlgText').textContent = text || '';
    $('dlgBody').innerHTML = body;
    $('dlgBtns').innerHTML = buttons.map((b, i) => `<button data-i="${i}" class="${b.cls || 'ghost'}">${esc(b.t)}</button>`).join('');
    $('dialog').hidden = false;
    const done = i => { $('dialog').hidden = true; $('dlgBtns').onclick = null; $('dialog').onclick = null; res({ i, el: $('dlgBody') }) };
    $('dlgBtns').onclick = e => { const i = e.target.closest('[data-i]')?.dataset.i; if (i != null) done(+i) };
    $('dialog').onclick = e => { if (e.target === $('dialog')) done(-1) };
    onOpen && onOpen($('dlgBody'));
  });
}
const choose = (title, items, text = '') => dialog(title, text, items.map(t => ({ t }))).then(r => r.i);

// ---------- screens and back ----------
const SCREENS = ['home', 'listScreen', 'ridesScreen', 'builder', 'settings', 'mapScreen'];
let screenNow = 'home', mapShown = false;
function showScreen(s) {
  screenNow = s;
  for (const id of SCREENS) $(id).hidden = id !== s;
  if (s === 'mapScreen') {
    const first = !mapShown, c = map.getCenter(), z = map.getZoom();
    mapShown = true; map.invalidateSize({ pan: false });
    if (first) map.setView(c, z, { animate: false });
    setTimeout(() => map.invalidateSize({ pan: false }), 60);
  }
  if (s === 'home') renderHome();
  if (s !== 'mapScreen') stopWatchIfIdle();
}
function nav(s) { history.pushState({ s }, ''); showScreen(s) }
addEventListener('popstate', e => {
  if (pick.res) { const p = pick.pending; pick.pending = null; showScreen(e.state?.s || 'home'); endPick(p); return }
  if (!$('dialog').hidden) $('dialog').hidden = true;
  showScreen(e.state?.s || 'home');
});
document.addEventListener('click', e => { if (e.target.closest('[data-back]')) history.back() });

// ---------- map ----------
let map, baseLayer, glLayer = null, routeLayer = null, allLayer = null, riddenLayer = null, meMarker = null, parkMarker = null;
const LAYERS = {
  ours: { he: 'המפה שלנו · אופני שטח', make: () => { glLayer = L.maplibreGL({ style: ourStyle(store.get('bike.allTrails', false)), attribution: '© OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap' }); return glLayer } },
  cyclosm: { he: 'מפת אופניים (CyclOSM)', make: () => L.tileLayer('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', { maxZoom: 20, subdomains: 'abc', attribution: '© OpenStreetMap contributors · CyclOSM · OSM France' }) },
  topo: { he: 'מפה טופוגרפית (OpenTopoMap)', make: () => L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxNativeZoom: 17, maxZoom: 20, subdomains: 'abc', attribution: '© OpenStreetMap contributors · SRTM · © OpenTopoMap (CC-BY-SA)' }) },
  osm: { he: 'מפת OSM רגילה', make: () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 20, attribution: '© OpenStreetMap contributors' }) },
};
function setLayer(name) {
  if (!LAYERS[name]) name = 'cyclosm';
  if (baseLayer) map.removeLayer(baseLayer);
  glLayer = null;
  try { baseLayer = LAYERS[name].make().addTo(map) }
  catch (e) {
    // "המפה שלנו" draws with WebGL; where the browser has none, the bike map stands in
    if (baseLayer) try { map.removeLayer(baseLayer) } catch { }
    glLayer = null; toast('המפה שלנו לא נפתחה בדפדפן הזה (' + (e?.message || e) + '). מציג את מפת האופניים.', 6000);
    name = 'cyclosm'; baseLayer = LAYERS.cyclosm.make().addTo(map);
  }
  baseLayer.bringToBack?.();
  store.set('bike.layer', name);
  const credit = document.querySelector('#dataPanel .credit');
  if (credit) credit.textContent = { ours: '© OpenStreetMap contributors · © OpenMapTiles · OpenFreeMap', cyclosm: '© OpenStreetMap contributors · CyclOSM', topo: '© OpenStreetMap contributors · SRTM · © OpenTopoMap (CC-BY-SA)', osm: '© OpenStreetMap contributors' }[name];
}
async function layersDialog() {
  const keys = Object.keys(LAYERS), now = store.get('bike.layer', 'cyclosm');
  const i = await choose('שכבת מפה', keys.map(k => (k === now ? '✓ ' : '') + LAYERS[k].he).concat('שכבות נוספות'));
  if (i < 0) return;
  if (i < keys.length) { setLayer(keys[i]); renderHome(); return }
  const all = store.get('bike.allTrails', false), ridden = store.get('bike.ridden', false), every = !!allLayer;
  const r = await dialog('שכבות נוספות', '', [{ t: 'אישור', cls: 'primary' }, { t: 'ביטול' }],
    `<label class="lbl"><input type="checkbox" id="xAll" ${all ? 'checked' : ''}> כל השבילים והסינגלים (במפה שלנו)</label>
     <label class="lbl"><input type="checkbox" id="xRidden" ${ridden ? 'checked' : ''}> השבילים שאנחנו רוכבים</label>
     <label class="lbl"><input type="checkbox" id="xEvery" ${every ? 'checked' : ''}> כל המסלולים שבאפליקציה על המפה</label>`);
  if (r.i !== 0) return;
  const a = r.el.querySelector('#xAll').checked, rd = r.el.querySelector('#xRidden').checked, ev = r.el.querySelector('#xEvery').checked;
  store.set('bike.allTrails', a);
  if (glLayer) setAllTrails(glLayer.getMaplibreMap(), a); else if (a) toast('כל השבילים מופיעים במפה שלנו. בוחרים אותה ב"שכבות מפה".');
  store.set('bike.ridden', rd); drawRidden(rd);
  drawAll(ev);
}
function drawAll(on) {
  if (allLayer) { map.removeLayer(allLayer); allLayer = null }
  if (!on) return;
  const g = L.featureGroup();
  for (const lr of lib) {
    const ll = []; for (let i = 0; i < lr.r.pts.length; i += 6) ll.push([lr.r.pts[i].lat, lr.r.pts[i].lon]);
    L.polyline(ll, { color: lr.src === 'rochvim' ? '#6a1b9a' : lr.src === 'shared' ? '#00897b' : '#1565c0', weight: 3, opacity: lr.closed ? 0.35 : 0.7 })
      .on('click', () => openLib(lr)).addTo(g);
  }
  allLayer = g.addTo(map);
}
/** "השבילים שאנחנו רוכבים": his rides and the group's routes, thin orange */
function drawRidden(on) {
  if (riddenLayer) { map.removeLayer(riddenLayer); riddenLayer = null }
  if (!on) return;
  const g = L.featureGroup();
  const tracks = store.get('bike.rides', []).map(r => unflat(r.p)).concat(lib.filter(l => l.src === 'shared').map(l => l.r.pts));
  if (!tracks.length) { toast('עוד אין שבילים שרכבנו עליהם. הם מגיעים מהרכיבות שהקלטת ומהמסלולים שחברי הקבוצה שלחו.'); return }
  for (const t of tracks) { const ll = []; for (let i = 0; i < t.length; i += 3) ll.push([t[i].lat, t[i].lon]); L.polyline(ll, { color: '#ef6c00', weight: 2.5, opacity: 0.85, interactive: false }).addTo(g) }
  riddenLayer = g.addTo(map);
}

function showMe(p) {
  if (!meMarker) meMarker = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }), zIndexOffset: 1000 }).addTo(map);
  else meMarker.setLatLng([p.lat, p.lon]);
}
function locate(cb, quiet) {
  if (!navigator.geolocation) { if (!quiet) toast('הטלפון לא נותן מיקום לדף הזה'); cb && cb(null); return }
  navigator.geolocation.getCurrentPosition(p => { me = { lat: p.coords.latitude, lon: p.coords.longitude }; showMe(me); cb && cb(me) },
    err => { if (!quiet) toast(err.code === 1 ? 'צריך לאשר לספארי גישה למיקום (הגדרות > פרטיות > שירותי מיקום > Safari)' : 'לא הצלחתי לקבל מיקום'); cb && cb(null) },
    { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
}
const getMe = () => new Promise(ok => me ? ok(me) : locate(ok));

function drawRoute(r, fit = true) {
  if (routeLayer) map.removeLayer(routeLayer);
  routeLayer = null;
  if (!r) return;
  const g = L.featureGroup();
  const ll = r.pts.map(p => [p.lat, p.lon]);
  L.polyline(ll, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(g);
  for (const run of colorRuns(r)) L.polyline(ll.slice(run.from, run.to + 1), { color: run.color, weight: 5, opacity: 1, interactive: false }).addTo(g);
  const pin = (p, c) => L.marker(p, { icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${c}"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(g);
  if (!r.loop) pin(ll[ll.length - 1], '#c62828');
  pin(ll[0], '#2e7d32');
  for (let i = 1, next = 1500; i < r.pts.length; i++) if (r.cum[i] >= next) {
    next += 2000;
    const a = r.pts[i - 1], b = r.pts[i], ang = Math.atan2(b.lon - a.lon, b.lat - a.lat) * 180 / Math.PI;
    L.marker([b.lat, b.lon], { interactive: false, icon: L.divIcon({ className: '', html: `<div style="transform:rotate(${ang}deg);color:#fff;font-size:14px;text-shadow:0 0 3px #000;line-height:14px">▲</div>`, iconSize: [14, 14], iconAnchor: [7, 7] }) }).addTo(g);
  }
  routeLayer = g.addTo(map);
  if (fit) fitRoute();
}
function fitRoute() { if (routeLayer) map.fitBounds(routeLayer.getBounds(), { paddingTopLeft: [30, 70], paddingBottomRight: [30, 90] }) }
function drawPark(p) {
  if (parkMarker) { map.removeLayer(parkMarker); parkMarker = null }
  if (p) parkMarker = L.marker(p, { icon: L.divIcon({ className: '', html: '<div class="park">P</div>', iconSize: [22, 22], iconAnchor: [11, 11] }) }).addTo(map);
}

function drawProfile(cv, r, at) {
  const w = cv.clientWidth || 300, h = cv.clientHeight || 70, dpr = devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
  const e = r.pts.map(p => p.ele ?? 0), lo = Math.min(...e), hi = Math.max(...e), span = Math.max(30, hi - lo);
  const X = d => 34 + (w - 40) * d / (r.length || 1), Y = v => h - 16 - (h - 26) * (v - lo) / span;
  for (const g of gradeRuns(r)) {
    c.fillStyle = gradeColor(g.grade); c.beginPath(); c.moveTo(X(r.cum[g.from]), h - 16);
    for (let i = g.from; i <= g.to; i++) c.lineTo(X(r.cum[i]), Y(e[i]));
    c.lineTo(X(r.cum[g.to]), h - 16); c.closePath(); c.fill();
  }
  c.fillStyle = '#333'; c.font = '11px sans-serif'; c.textAlign = 'left';
  c.fillText(Math.round(hi) + "מ'", 2, 12); c.fillText(Math.round(lo) + "מ'", 2, h - 18);
  c.textAlign = 'center'; c.fillText('0', X(0), h - 3); c.fillText(fmtKm(r.length) + ' ק"מ', X(r.length) - 18, h - 3);
  if (at != null) { c.strokeStyle = '#000'; c.lineWidth = 2; c.beginPath(); c.moveTo(X(at), 4); c.lineTo(X(at), h - 16); c.stroke() }
}

function downloadGpx(name, pts) {
  const file = new File([toGpx(name, pts)], name.replace(/[\\/:*?"<>|]/g, '_') + '.gpx', { type: 'application/gpx+xml' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => { }); return }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const waze = p => window.open(`https://waze.com/ul?ll=${p[0].toFixed(6)},${p[1].toFixed(6)}&navigate=yes`, '_blank');
async function loadDem() { if (dem) return dem; try { dem = new Dem(await (await fetch('data/israel.dem')).arrayBuffer()) } catch { } return dem }

// ---------- parking (from the route database, OSM) and where a loop starts ----------
async function loadParking() {
  if (parkGrid) return parkGrid;
  parkGrid = new Map();
  try {
    const a = await (await fetch('data/parking.json')).json();
    for (let i = 0; i < a.length; i += 2) { const k = Math.floor(a[i] / 0.02) + ':' + Math.floor(a[i + 1] / 0.02); (parkGrid.get(k) || parkGrid.set(k, []).get(k)).push([a[i], a[i + 1]]) }
  } catch { }
  return parkGrid;
}
function parksAround(lat, lon, rM) {
  const out = [], n = Math.ceil(rM / 2000) + 1, a = Math.floor(lat / 0.02), b = Math.floor(lon / 0.02);
  for (let dy = -n; dy <= n; dy++) for (let dx = -n; dx <= n; dx++) for (const p of parkGrid?.get((a + dy) + ':' + (b + dx)) || []) if (dist(lat, lon, p[0], p[1]) <= rM) out.push(p);
  return out;
}
const isLoop = pts => pts.length >= 10 && dist(pts[0].lat, pts[0].lon, pts[pts.length - 1].lat, pts[pts.length - 1].lon) <= 400;
/** the loop's start for someone leaving from [from]: the parking next to the route that's closest to them, else the
 *  route point closest to them (same as the Android app when it has no road map); the loop keeps its direction. */
function loopStart(pts, from) {
  if (!isLoop(pts)) return null;
  const step = Math.max(1, Math.floor(pts.length / 600));
  const nearest = (lat, lon) => { let bi = 0, bd = Infinity; for (let i = 0; i < pts.length; i += step) { const d = dist(lat, lon, pts[i].lat, pts[i].lon); if (d < bd) { bd = d; bi = i } } return [bi, bd] };
  const mid = pts[Math.floor(pts.length / 2)];
  let maxR = 0; for (let i = 0; i < pts.length; i += step) maxR = Math.max(maxR, dist(mid.lat, mid.lon, pts[i].lat, pts[i].lon));
  const parks = parksAround(mid.lat, mid.lon, maxR + 500).map(p => { const [i, d] = nearest(p[0], p[1]); return d <= 250 ? { p, i, d } : null }).filter(Boolean);
  let idx, target = null, parking = false;
  const pk = from ? parks.sort((a, b) => dist(from.lat, from.lon, a.p[0], a.p[1]) - dist(from.lat, from.lon, b.p[0], b.p[1]))[0] : parks.sort((a, b) => a.d - b.d)[0];
  if (pk) { idx = pk.i; target = pk.p; parking = true }
  else if (from) idx = nearest(from.lat, from.lon)[0];
  else return null;
  const t = target || [pts[idx].lat, pts[idx].lon];
  const minutes = from ? driveMin(from.lat, from.lon, t[0], t[1]) : null;
  if (dist(pts[idx].lat, pts[idx].lon, pts[0].lat, pts[0].lon) < 150) return { pts, target: t, parking, minutes, moved: false };
  return { pts: pts.slice(idx).concat(pts.slice(1, idx + 1)), target: t, parking, minutes, moved: true };
}

// ---------- home ----------
function renderHome() {
  $('resumeBar').hidden = !ride.rec;
  $('mapLine').textContent = `המפה: ${LAYERS[store.get('bike.layer', 'cyclosm')]?.he || ''} (מהאינטרנט)\nלחץ להחלפת מפה.`;
  $('verLine').textContent = `גרסה ${VERSION} · נתוני מפה © OpenStreetMap contributors · גובה: Copernicus DEM © DLR, Airbus, ESA`;
}

// ---------- the route list ----------
const titles = () => store.get('bike.titles', {});
const shownName = lr => titles()[lr.id] || lr.name;
let listMode = 'routes', listShown = 80;
function savedRoutes() {
  return store.get('bike.saved', []).map(s => {
    s.id ||= 's' + Math.random().toString(36).slice(2, 9);
    return { id: s.id, name: s.name, km: s.km, gain: s.gain ?? 0, region: s.sub || SRC_HE[s.src] || 'שלי', src: s.src || 'imported', saved: true, get r() { return this._r ||= analyze(unflat(s.p)) } };
  });
}
function allRoutes() {
  const hidden = new Set(store.get('bike.hidden', []));
  return savedRoutes().concat(lib).filter(l => !hidden.has(l.id));
}
function openList(mode) { listMode = mode; listShown = 80; $('search').value = ''; nav('listScreen'); renderList() }
function renderList() {
  const pick = listMode === 'pickGroup';
  $('listTitle').textContent = pick ? 'איזה מסלול לשלוח לקבוצה?' : 'המסלולים שלי';
  $('listHint').hidden = !pick;
  const s = $('search').value.trim();
  let items = allRoutes().filter(lr => !s || shownName(lr).includes(s) || lr.name.includes(s) || (lr.region || '').includes(s));
  if (me) {
    const saved = items.filter(l => l.saved), rest = items.filter(l => !l.saved);
    rest.sort((a, b) => dist(me.lat, me.lon, a.r.pts[0].lat, a.r.pts[0].lon) - dist(me.lat, me.lon, b.r.pts[0].lat, b.r.pts[0].lon));
    items = saved.concat(rest);
  }
  const html = items.slice(0, listShown).map(lr => {
    const n = shownName(lr);
    return `<div class="rcard" data-id="${esc(lr.id)}"><h4>${esc(n)}</h4><p>${(+lr.km).toFixed(1)} ק"מ · טיפוס ${lr.gain} מ' · ${RT.text(+lr.km, lr.gain, lr.gain)} · ${esc(lr.region)}${n !== lr.name ? ' · ' + esc(lr.name) : ''}</p>${lr.closed ? `<p>⛔ סגור ${esc(lr.closed)}</p>` : ''}${pick ? '' : `<button class="menu" data-menu="${esc(lr.id)}" aria-label="אפשרויות">⋯</button>`}</div>`;
  }).join('');
  $('routeList').innerHTML = (items.length ? html : '<p class="muted">אין מסלולים. אפשר לטעון GPX ממסך הבית.</p>') +
    (items.length > listShown ? `<button class="ghost go" id="listMore">ועוד ${items.length - listShown}: להציג עוד</button>` : '');
}
const findRoute = id => allRoutes().find(l => l.id === id);
async function listClick(e) {
  if (e.target.id === 'listMore') { listShown += 200; renderList(); return }
  const m = e.target.closest('[data-menu]');
  if (m) { e.stopPropagation(); routeMenu(findRoute(m.dataset.menu)); return }
  const c = e.target.closest('.rcard'); if (!c) return;
  const lr = findRoute(c.dataset.id); if (!lr) return;
  if (lr.closed) {
    const { i } = await dialog('המסלול סגור', `לפי קק"ל המסלול סגור ${lr.closed}.\n\nאפשר להציג אותו על המפה, אבל כדאי לבדוק באתר קק"ל לפני שיוצאים.`, [{ t: 'להציג בכל זאת', cls: 'primary' }, { t: 'ביטול' }]);
    if (i !== 0) return;
  }
  openLib(lr, listMode === 'pickGroup');
}
async function routeMenu(lr) {
  if (!lr) return;
  if (lr.src === 'shared') return groupRouteMenu(lr);
  const i = await choose(shownName(lr), ['שינוי שם', 'מחיקה מהרשימה', 'שלח לקבוצה']);
  if (i === 0) {
    const r = await dialog('שם המסלול', '', [{ t: 'שמור', cls: 'primary' }, { t: 'ביטול' }], `<input class="inp" id="nm" value="${esc(shownName(lr))}">`);
    const v = r.el.querySelector('#nm')?.value.trim();
    if (r.i === 0 && v) { const t = titles(); t[lr.id] = v; store.set('bike.titles', t); renderList() }
  } else if (i === 1) {
    if (lr.saved) store.set('bike.saved', store.get('bike.saved', []).filter(s => s.id !== lr.id));
    else store.set('bike.hidden', store.get('bike.hidden', []).concat(lr.id));
    renderList();
  } else if (i === 2) { if (await joinedOrTell()) openLib(lr, true) }
}
async function groupRouteMenu(lr) {
  const mine = lr.byUid === G.myUid();
  const items = mine ? ['שינוי שם לכולם', 'מחיקה לכולם'] : ['מחיקה לכולם (רק מנהל הקבוצה)'];
  const i = await choose(`${shownName(lr)} · העלה ${lr.by || 'חבר'}`, items);
  try {
    if (mine && i === 0) {
      const r = await dialog('שם חדש לכולם', '', [{ t: 'שמור', cls: 'primary' }, { t: 'ביטול' }], `<input class="inp" id="nm" value="${esc(G.plainName(lr.name))}">`);
      const v = r.el.querySelector('#nm')?.value.trim(); if (r.i !== 0 || !v) return;
      await G.rename(lr.gid, (G.isChosen(lr) ? G.CHOSEN : '') + v); toast('עודכן');
    } else if ((mine && i === 1) || (!mine && i === 0)) {
      const { i: ok } = await dialog('', `למחוק את "${G.plainName(lr.name)}" מהקבוצה? הוא יימחק אצל כל החברים.`, [{ t: 'מחק', cls: 'danger' }, { t: 'ביטול' }]);
      if (ok !== 0) return;
      await G.remove(lr.gid); toast('עודכן');
    } else return;
    await addGroupToLib(); renderList();
  } catch (e) { toast(e.message || 'לא הצלחתי') }
}

// ---------- recorded rides ----------
function renderRides() {
  const rides = store.get('bike.rides', []);
  $('ridesList').innerHTML = rides.length ? rides.map((s, i) => {
    const d = new Date(s.t), dur = s.secs ? ` · ${Math.floor(s.secs / 3600)}:${String(Math.floor(s.secs / 60) % 60).padStart(2, '0')} שעות` : '';
    return `<div class="rcard" data-ride="${i}"><h4>${esc(s.name)}</h4><p>${d.toLocaleDateString('he-IL')} ${d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })} · ${s.km} ק"מ · טיפוס ${s.gain ?? 0} מ'${dur}</p></div>`;
  }).join('') : '<p class="muted">עוד אין הקלטות. בסיום רכיבה בוחרים "שמור".</p>';
}
async function rideClick(e) {
  const c = e.target.closest('[data-ride]'); if (!c) return;
  const rides = store.get('bike.rides', []), s = rides[+c.dataset.ride]; if (!s) return;
  const i = await choose(s.name, ['שיתוף / ייצוא GPX', 'רכיבה על המסלול הזה', 'מחיקה', 'הוספה למאגר המסלולים', 'שלח לקבוצה']);
  const pts = unflat(s.p);
  if (i === 0) downloadGpx(s.name, pts);
  else if (i === 1) openRoute({ name: s.name, r: analyze(pts), src: 'ride' }, { ask: true });
  else if (i === 2) { const { i: ok } = await dialog('', `למחוק את ההקלטה "${s.name}"?`, [{ t: 'מחק', cls: 'danger' }, { t: 'ביטול' }]); if (ok === 0) { rides.splice(+c.dataset.ride, 1); store.set('bike.rides', rides); renderRides() } }
  else if (i === 3) { addSaved(s.name, pts, 'ride'); toast('נוסף למאגר המסלולים') }
  else if (i === 4) { if (await joinedOrTell()) openRoute({ name: s.name, r: analyze(pts), src: 'ride' }, { ask: true, send: true }) }
}
function addSaved(name, pts, src = 'imported') {
  const r = analyze(pts), saved = store.get('bike.saved', []);
  const id = 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  saved.unshift({ id, name, sub: SRC_HE[src] || 'שלי', src, km: +(r.length / 1000).toFixed(1), gain: Math.round(r.gain), p: flat(pts) });
  store.set('bike.saved', saved);
  return id;
}

// ---------- loading GPX files (with the duplicate check of the Android app) ----------
function dupOf(pts) {
  const step = Math.max(1, Math.floor(pts.length / 200)), sample = pts.filter((_, i) => i % step === 0);
  const la = sample.map(p => p.lat), lo = sample.map(p => p.lon);
  const box = [Math.min(...la) - 0.01, Math.max(...la) + 0.01, Math.min(...lo) - 0.01, Math.max(...lo) + 0.01];
  const key = (a, b) => Math.floor(a / 0.0005) + ':' + Math.floor(b / 0.0005);
  const near = (grid, p) => { for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) for (const q of grid.get(key(p.lat + dy * 0.0005, p.lon + dx * 0.0005)) || []) if (dist(p.lat, p.lon, q.lat, q.lon) < 30) return true; return false };
  const mine = new Map(); for (const p of pts) { const k = key(p.lat, p.lon); (mine.get(k) || mine.set(k, []).get(k)).push(p) }
  for (const lr of allRoutes()) {
    const o = lr.r.pts, p0 = o[0];
    if (p0.lat < box[0] - 0.3 || p0.lat > box[1] + 0.3 || p0.lon < box[2] - 0.3 || p0.lon > box[3] + 0.3) continue;
    const grid = new Map(); for (const q of o) { const k = key(q.lat, q.lon); (grid.get(k) || grid.set(k, []).get(k)).push(q) }
    const a = sample.filter(p => near(grid, p)).length / sample.length;
    if (a < 0.9) continue;
    const os = Math.max(1, Math.floor(o.length / 200)), osample = o.filter((_, i) => i % os === 0);
    const b = osample.filter(p => near(mine, p)).length / osample.length;
    return { same: b >= 0.9, name: shownName(lr), lr };
  }
  return null;
}
async function loadFiles(files) {
  const got = [], dups = []; let failed = 0;
  toast(files.length === 1 ? 'טוען את המסלול ובודק אם הוא כבר קיים במאגר...' : `טוען ${files.length} מסלולים ובודק אם הם כבר קיימים במאגר...`);
  for (const f of files) {
    try {
      const g = parseGpx(await f.text());
      if (g.pts.length < 2) { failed++; continue }
      if (g.pts.some(p => p.ele == null)) { const d = await loadDem(); g.pts.forEach(p => p.ele = p.ele ?? d?.ele(p.lat, p.lon) ?? 0) }
      const d = dupOf(g.pts);
      (d ? dups : got).push({ name: g.name || f.name.replace(/\.gpx$/i, ''), pts: g.pts, d });
    } catch { failed++ }
  }
  const add = list => list.map(t => ({ id: addSaved(t.name, t.pts), t }));
  let added = add(got);
  if (dups.length) {
    const lines = dups.map(t => `• ${t.name}: ` + (t.d.same ? `כבר קיים במאגר בשם "${t.d.name}"` : `חלק מהמסלול "${t.d.name}" שכבר במאגר`)).join('\n');
    const { i } = await dialog(dups.length === 1 ? 'המסלול כבר במאגר' : `${dups.length} מסלולים כבר במאגר`, lines + (got.length ? `\n\n${got.length} מסלולים אחרים נוספו למאגר.` : ''),
      [{ t: 'להשתמש בקיים', cls: 'primary' }, { t: 'להוסיף בכל זאת' }, { t: 'ביטול' }]);
    if (i === 0 && dups.length === 1 && !got.length) { openLib(dups[0].d.lr); return }
    if (i === 1) added = added.concat(add(dups));
  }
  if (!added.length) { if (failed) toast('לא הצלחתי לקרוא את הקובץ'); return }
  if (added.length === 1) { toast(`נטען ונוסף למאגר: ${added[0].t.name}`); openLib(findRoute(added[0].id)) }
  else { toast(`נטענו ${added.length} מסלולים, הם בראש "המסלולים שלי"` + (failed ? `, ${failed} קבצים לא נקראו` : '')); openList('routes') }
}

// ---------- the builder ----------
const GAIN_STEPS = 40;
const bq = Object.assign({ where: home() ? 'area' : 'map', areaKm: 20, radiusKm: 10, minKm: 20, maxKm: 35, minG: 0, maxG: GAIN_STEPS, type: '', surf: [], picked: null }, store.get('bike.bq', {}));
const TYPES = [['', 'הכול'], ['מעגלי', 'מעגלי'], ['הלוך-חזור', 'הלוך-חזור'], ['בכיוון אחד', 'בכיוון אחד']];
const SURF = ['סינגלים', 'דרכי עפר', 'שבילים אחרים וכבישים קטנים'];
const WISHES = [['מעיין', ['מעיין']], ['תצפית', ['תצפית']], ['בית קפה', ['בית קפה / אוכל']], ['מי שתייה', ['מי שתייה']], ['אתר היסטורי', ['אתר היסטורי', 'אטרקציה']], ['יער או שמורה', ['יער', 'שמורה', 'פארק']]];
bq.wishes ||= [];
function saveBq() { const { picked, ...rest } = bq; store.set('bike.bq', { ...rest, picked }) }
function slider(key, max, fmt, after) {
  return `<div class="slider"><span id="t_${key}">${esc(fmt(bq[key]))}</span><input type="range" min="0" max="${max}" value="${bq[key]}" data-sl="${key}" data-max="${max}"></div>`;
}
const FMT = {
  areaKm: v => `התחלה עד ${Math.max(v, 2)} ק"מ מהבית`, radiusKm: v => `התחלה עד ${Math.max(v, 2)} ק"מ מהנקודה`,
  minKm: v => `לפחות ${v} ק"מ`, maxKm: v => `עד ${v} ק"מ`,
  minG: v => v === 0 ? 'בלי מינימום' : `לפחות ${v * 50} מ' טיפוס`, maxG: v => v >= GAIN_STEPS ? 'בלי הגבלה למעלה' : `עד ${Math.max(v, 1) * 50} מ' טיפוס`,
};
function buildForm() {
  const chips = (key, opts) => `<div class="chips" data-chip="${key}">${opts.map(([v, t]) => `<button data-v="${esc(v)}" class="${bq[key] === v ? 'on' : ''}">${esc(t)}</button>`).join('')}</div>`;
  let h = `<span class="lbl">מאיפה יוצאים</span>${chips('where', [['area', 'באזור הבית'], ['map', 'נקודה על המפה']])}`;
  if (bq.where === 'map') h += `<p class="muted">${bq.picked ? 'נבחרה נקודה על המפה (לחץ שוב על "נקודה על המפה" כדי לשנות)' : 'לא נבחרה נקודה עדיין'}</p>` + slider('radiusKm', 40, FMT.radiusKm);
  else h += slider('areaKm', 40, FMT.areaKm) + `<p class="muted">כל מסלול מתחיל בחניה, עם זמן הנסיעה אליה וקישור ל-Waze.</p><button class="link" id="setHome">קבע את המיקום הנוכחי כבית</button>`;
  h += `<span class="lbl">כמה ק"מ</span>${slider('minKm', 100, FMT.minKm)}${slider('maxKm', 120, FMT.maxKm)}`;
  h += `<span class="lbl">כמה טיפוס</span>${slider('minG', GAIN_STEPS - 1, FMT.minG)}${slider('maxG', GAIN_STEPS, FMT.maxG)}`;
  h += `<span class="lbl">סוג</span>${chips('type', TYPES)}`;
  h += `<span class="lbl">איזה שטח להעדיף</span><div class="chips" data-surf>${SURF.map((t, k) => { const r = bq.surf.indexOf(k); return `<button data-k="${k}" class="${r >= 0 ? 'on' : ''}">${r >= 0 && bq.surf.length > 1 ? r + 1 + '. ' : ''}${esc(t)}</button>` }).join('')}</div>
    <p class="muted">בלי סימון כל סוגי השטח שווים. אפשר לסמן כמה: המסלול ישלב ביניהם, והראשון שסימנת יקבל הכי הרבה משקל.</p>`;
  h += `<span class="lbl">מה בא לך לראות בדרך</span><div class="chips" data-wish>${WISHES.map(([t]) => `<button data-w="${esc(t)}" class="${bq.wishes.includes(t) ? 'on' : ''}">${esc(t)}</button>`).join('')}</div><p class="muted">אפשר לסמן כמה, או לא לסמן כלום.</p>`;
  h += `<button class="big green go" id="goBuild"><b>מצא לי מסלולים</b></button>`;
  $('form').innerHTML = h;
}
async function formClick(e) {
  const chip = e.target.closest('[data-chip] button');
  if (chip) {
    const key = chip.parentElement.dataset.chip, v = chip.dataset.v;
    bq[key] = v;
    if (key === 'where' && v === 'area' && !home()) {
      const p = await getMe();
      if (p) { store.set('bike.home', p); toast('המיקום הנוכחי נשמר כבית') } else { toast('אין עדיין מיקום כדי לשמור בית. אפשר לבחור נקודה על המפה.'); bq.where = 'map' }
    }
    if (key === 'where' && bq.where === 'map') {
      const c = bq.picked || me || home() || { lat: 31.9, lon: 35.0 };
      const p = await pickPoint('הזז את המפה כך שהצלב יהיה על נקודת היציאה, ולחץ "בחר כאן"', c);
      if (p) bq.picked = p;
    }
    saveBq(); buildForm(); return;
  }
  const s = e.target.closest('[data-surf] button');
  if (s) { const k = +s.dataset.k, i = bq.surf.indexOf(k); if (i >= 0) bq.surf.splice(i, 1); else bq.surf.push(k); saveBq(); buildForm(); return }
  const wb = e.target.closest('[data-wish] button');
  if (wb) { const t = wb.dataset.w, i = bq.wishes.indexOf(t); if (i >= 0) bq.wishes.splice(i, 1); else bq.wishes.push(t); saveBq(); wb.classList.toggle('on'); return }
  if (e.target.closest('#setHome')) { const p = await getMe(); if (p) { store.set('bike.home', p); toast('נשמר כבית') } else toast('אין עדיין מיקום. נסה שוב בחוץ.'); return }
  if (e.target.closest('#goBuild')) { variant = 0; search() }
}
function formInput(e) {
  const k = e.target.dataset.sl; if (!k) return;
  let v = +e.target.value;
  if (k === 'areaKm' || k === 'radiusKm') v = Math.max(v, 2);
  bq[k] = v;
  if (k === 'minKm' && bq.maxKm < v) bq.maxKm = v;
  if (k === 'maxKm') bq.maxKm = Math.max(v, bq.minKm);
  if (k === 'minG' && bq.maxG < v) bq.maxG = v;
  if (k === 'maxG') bq.maxG = Math.max(v, bq.minG, 1);
  for (const kk of ['minKm', 'maxKm', 'minG', 'maxG', 'areaKm', 'radiusKm']) {
    const t = $('t_' + kk); if (t) t.textContent = FMT[kk](bq[kk]);
    const inp = document.querySelector(`[data-sl="${kk}"]`); if (inp && kk !== k) inp.value = bq[kk];
  }
  saveBq();
}

let variant = 0, searchId = 0, worker = null, results = { known: [], built: [], building: null, note: null, tab: 0 };
async function search() {
  const origin = bq.where === 'area' ? home() : bq.picked;
  if (!origin) { toast(bq.where === 'area' ? 'אין עדיין בית. אפשר לבחור נקודה על המפה.' : 'בחר קודם נקודה על המפה'); return }
  const sid = ++searchId, v = variant;
  await loadParking();
  const rKm = bq.where === 'area' ? bq.areaKm : bq.radiusKm;
  const minKm = bq.minKm, maxKm = Math.max(bq.maxKm, bq.minKm);
  const q = { lat: origin.lat, lon: origin.lon, maxDrive: driveMin(0, 0, rKm / 111, 0), region: null, minKm: Math.max(minKm, 1), maxKm: Math.max(maxKm, 2), type: bq.type, diff: '',
    minGain: bq.minG * 50, maxGain: bq.maxG >= GAIN_STEPS ? null : Math.max(bq.maxG, 1) * 50 };
  const prog = { stage: 'מחפש מסלולים מוכרים באזור...', t0: Date.now() };
  results = { known: [], built: [], building: 'בונה מסלולים מעגליים משבילי המפה...', note: null, tab: 0 };
  let showing = false;
  const progDlg = dialog('מחפש מסלולים', '', [{ t: 'להציג מה שנמצא' }, { t: 'ביטול' }], '<p class="prog" id="progText">מתחיל לחפש...</p>');
  const tick = setInterval(() => { const el = $('progText'); if (el) el.textContent = `${prog.stage}\n${Math.round((Date.now() - prog.t0) / 1000)} שניות` + (results.known.length ? `\nנמצאו ${results.known.length} מסלולים קיימים` + (results.built.length ? `, נבנו ${results.built.length} מעגליים` : '') : '') }, 400);
  progDlg.then(({ i }) => {
    clearInterval(tick);
    if (i === 1) { searchId++; if (worker) worker.terminate(); results.building = null; if (!results.known.length) { $('results').innerHTML = '<p class="muted">החיפוש בוטל.</p>'; return } results.note = 'בניית המסלולים המעגליים בוטלה.' }
    showing = true; renderResults();
  });
  // 1: routes that exist, as they are and lightly changed (Android: up to 80)
  await new Promise(r => setTimeout(r, 30));
  const seen = new Set();
  results.known = candidates(lib.concat(savedRoutes()), q, v).filter(s => { const k = s.kind + s.base + s.title; if (seen.has(k)) return false; seen.add(k); return true }).slice(0, 80).map(s => withStart(s, origin));
  if (sid !== searchId) return;
  // 2: loops built from the map's trails, from the start point, or around home from parkings spread over the area
  if (bq.type && bq.type !== 'מעגלי') { results.building = null; results.note = 'מסלולים מעגליים נבנים רק כשהסוג הוא "הכול" או "מעגלי".' }
  else {
    const origins = [origin];
    if (bq.where === 'area') {
      const ps = parksAround(origin.lat, origin.lon, rKm * 1000).filter(p => dist(origin.lat, origin.lon, p[0], p[1]) > 2000);
      for (let k = 0; k < 3 && ps.length; k++) {
        let best = null, bd = -1;
        for (const p of ps) { const d = Math.min(...origins.map(o => dist(o.lat, o.lon, p[0], p[1]))); if (d > bd) { bd = d; best = p } }
        if (best && bd > 3000) origins.push({ lat: best[0], lon: best[1], park: true }); else break;
      }
      if (v > 0) origins.push(origins.shift());
    }
    const known = [];
    for (const lr of lib) { const p0 = lr.r.pts[0]; if (dist(origin.lat, origin.lon, p0.lat, p0.lon) > (rKm + 30) * 1000) continue; for (let i = 0; i < lr.r.pts.length; i += 2) known.push(lr.r.pts[i].lat, lr.r.pts[i].lon) }
    const perOrigin = origins.length <= 2 ? 6 : 2;
    let lastErr = null;
    for (let n = 0; n < origins.length && sid === searchId; n++) {
      prog.stage = `בונה מסלולים מעגליים מנקודת יציאה ${n + 1} מתוך ${origins.length}`;
      results.building = `בונה מסלולים מעגליים משבילי המפה (${n + 1} מתוך ${origins.length}), כבר נבנו ${results.built.length}...`;
      if (showing) renderResults();
      const o = origins[n];
      const m = await new Promise(ok => {
        if (worker) worker.terminate();
        worker = new Worker(new URL('./trails-worker.js', import.meta.url), { type: 'module' });
        worker.onmessage = ev => { if (ev.data.progress) { prog.stage = `בונה מסלולים מעגליים מנקודת יציאה ${n + 1} מתוך ${origins.length} · ${ev.data.progress}` + (ev.data.of ? ` (${ev.data.done}/${ev.data.of})` : ''); return } ok(ev.data) };
        worker.onerror = () => ok({ error: 'בניית המסלולים נכשלה' });
        worker.postMessage({ lat: o.lat, lon: o.lon, minM: q.minKm * 1000, maxM: q.maxKm * 1000, minGain: q.minGain, maxGain: q.maxGain, variant: v, known, prefer: bq.surf.slice() });
      });
      if (sid !== searchId) return;
      if (m.error) { lastErr = m.error; continue }
      const cands = m.loops.map(l => {
        const r = analyze(l.pts), km = r.length / 1000;
        const gOff = q.maxGain != null && r.gain > q.maxGain ? r.gain - q.maxGain : r.gain < q.minGain ? q.minGain - r.gain : 0;
        const off = km < q.minKm || km > q.maxKm;
        return { l, r, km, gOff, off, score: l.score + gOff / 40 + (off ? 50 : 0) };
      }).sort((a, b) => a.score - b.score).slice(0, perOrigin);
      for (const c of cands) {
        const knownPct = Math.round(c.l.known * 100), k = results.built.length + 1;
        const pct = c.l.byKind.map((mm, i) => mm > 0 ? `${m.kinds[i]} ${Math.round(mm / c.km / 10)}%` : '').filter(Boolean).join(', ');
        const s = { kind: 'map', title: `מעגלי מהשבילים ${k}`, base: 'loop' + k, r: c.r, km: c.km, gain: Math.round(c.r.gain), type: 'מעגלי', diff: difficulty(c.km, c.r.gain),
          drive: driveMin(origin.lat, origin.lon, c.r.pts[0].lat, c.r.pts[0].lon),
          parts: 'מסלול מעגלי חדש משבילי המפה\n' + (knownPct > 0 ? `${knownPct}% על קטעים של מסלולים מוכרים. ` : '') + pct,
          how: (c.off ? `מחוץ לטווח שביקשת (${q.minKm}–${q.maxKm} ק"מ)` : '') };
        results.built.push(o.park ? Object.assign(s, { park: [o.lat, o.lon], parkNote: 'מתחילים ומסיימים בחניה, ו-Waze ינווט אליה.\n' }) : withStart(s, origin));
      }
    }
    if (!results.built.length) results.note = 'לא הצלחתי לבנות מסלול מעגלי משבילי המפה כאן' + (lastErr ? ': ' + lastErr : '.');
    else if (results.built.every(b => b.how)) results.note = 'אין מסלול מעגלי בדיוק בטווח שביקשת, אז המסלולים שנבנו הם הכי קרובים אליו.';
    results.building = null;
  }
  if (sid !== searchId) return;
  if (!showing) { $('dialog').hidden = true; clearInterval(tick); showing = true; $('dlgBtns').onclick = null }
  results.tab = results.known.length ? 0 : 1;
  renderResults();
}
/** a loop starts at the parking next to it that is closest to where he leaves from */
function withStart(s, from) {
  if (s.type !== 'מעגלי' && !s.r.loop) return s;
  const st = loopStart(s.r.pts, from); if (!st) return s;
  const r = st.moved ? analyze(st.pts) : s.r;
  return Object.assign({}, s, { r, km: r.length / 1000, gain: Math.round(r.gain), park: st.target, drive: st.minutes ?? s.drive,
    parkNote: st.parking ? 'מתחילים ומסיימים בחניה שהכי קרובה אליך, ו-Waze ינווט אליה.\n' : st.moved ? 'מתחילים ומסיימים בנקודה במסלול שהכי קרובה אליך.\n' : '' });
}
let resultCards = [];
function renderResults() {
  const { known, built, building, note, tab } = results;
  let h = `<div class="tabs"><button data-tab="0" class="${tab === 0 ? 'on' : ''}">מסלולים קיימים (${known.length})</button><button data-tab="1" class="${tab === 1 ? 'on' : ''}">${building ? 'מסלולים שבניתי (בבנייה)' : `מסלולים שבניתי (${built.length})`}</button></div>`;
  if (building) h += `<p class="muted">${esc(building)}</p>`;
  const list = tab === 0 ? known : built;
  resultCards = list;
  if (tab === 1 && !built.length && !building) h += `<p class="muted">${esc((note || 'לא נבנה מסלול מעגלי באזור הזה.') + (known.length ? ` יש ${known.length} מסלולים קיימים בלשונית הראשונה.` : ''))}</p>`;
  else if (tab === 1 && note) h += `<p class="muted">${esc(note)}</p>`;
  if (tab === 0 && !known.length) h += `<p class="muted">${built.length ? `אין כאן מסלול קיים שמתאים. יש ${built.length} מסלולים שבניתי בלשונית השנייה.` : building ? '' : 'לא נמצא מסלול שמתאים. נסה טווח ק"מ רחב יותר או אזור גדול יותר.'}</p>`;
  h += list.map((s, n) => resultCard(s, n)).join('');
  if (list.length > 6) h += `<button class="ghost go" id="showAllRes">ועוד ${list.length - 6}: להציג את כולם</button>`;
  if (known.length || built.length) h += `<button class="big card go" id="other"><b>תן לי משהו אחר</b><small>מסלולים אחרים ממקומות אחרים באזור</small></button>`;
  $('results').innerHTML = h;
  document.querySelectorAll('#results canvas[data-n]').forEach(cv => { const s = resultCards[+cv.dataset.n]; if (s) drawProfile(cv, s.r) });
  list.forEach((s, n) => { if (n < 6) describe(s, n) });
  if (!building) $('results').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function resultCard(s, n) {
  const t = s.kind === 'asis' ? (titles()[s.base] || s.title) : s.title;
  const stats = `${s.km.toFixed(1)} ק"מ · טיפוס ${s.gain} מ' · ${s.type} · ${s.diff}${s.drive != null ? ` · כ-${s.drive} דק' נסיעה` : ''} · ${RT.text(s.km, s.r.gain, s.r.loss)}${RT.calibratedNote()}${s.rev ? ' · בכיוון ההפוך' : ''}`;
  const hl = /^(מסלול משולב|מסלול מעגלי חדש|חלק ממסלול)/.test(s.parts || '');
  const [p1, ...pr] = (s.parts || '').split('\n');
  return `<div class="rcard" data-n="${n}" ${n >= 6 ? 'hidden' : ''}><h4>${esc(t)}</h4><p>${esc(stats)}</p>
    ${hl ? `<p class="hl">${esc(p1)}</p>${pr.length ? `<p>${esc(pr.join(' '))}</p>` : ''}` : s.parts ? `<p>${esc(s.parts)}</p>` : ''}${s.how ? `<p>${esc(s.how)}</p>` : ''}
    <p class="desc" data-desc="${n}">${esc(s.parkNote || '')}${s.descText ? esc(s.descText) : 'מכין תיאור ונקודות עניין...'}</p><canvas data-n="${n}"></canvas>
    <div class="acts"><button class="ghost" data-a="flip">⇄ הפוך כיוון</button><button class="ghost" data-a="send">שלח לקבוצה</button>
    <button class="ghost" data-a="waze">נווט להתחלה (Waze)</button><button class="primary" data-a="go">יוצאים</button></div></div>`;
}
async function resultsClick(e) {
  const tb = e.target.closest('[data-tab]'); if (tb) { results.tab = +tb.dataset.tab; renderResults(); return }
  if (e.target.closest('#showAllRes')) { resultCards.forEach((s, n) => describe(s, n)); document.querySelectorAll('#results .rcard[hidden]').forEach(c => c.hidden = false); e.target.closest('#showAllRes').hidden = true; return }
  if (e.target.closest('#other')) { variant++; search(); return }
  const b = e.target.closest('[data-a]'); if (!b) return;
  const n = +b.closest('.rcard').dataset.n, s = resultCards[n]; if (!s) return;
  const park = s.park || [s.r.pts[0].lat, s.r.pts[0].lon];
  const name = s.kind === 'asis' ? (titles()[s.base] || s.title) : s.title;
  if (b.dataset.a === 'waze') waze(park);
  else if (b.dataset.a === 'go') openRoute({ name, r: s.r, src: s.kind === 'asis' ? 'mine' : 'built', park: s.park, startNote: s.parkNote }, { ask: false });
  else if (b.dataset.a === 'send') sendToGroup(name, s.r.pts, s.park);
  else if (b.dataset.a === 'flip') {
    const rr = analyze(s.r.pts.slice().reverse());
    const apply = () => { Object.assign(s, { r: rr, km: rr.length / 1000, gain: Math.round(rr.gain), diff: difficulty(rr.length / 1000, rr.gain), rev: !s.rev, descText: null }); if (!isLoop(rr.pts)) s.park = null; const card = b.closest('.rcard'); card.outerHTML = resultCard(s, n); const cv = document.querySelector(`#results canvas[data-n="${n}"]`); if (cv) drawProfile(cv, s.r); describe(s, n) };
    if (s.kind === 'asis') { if (await reverseWarning(s.gain, Math.round(rr.gain))) apply() } else apply();
  }
}
/** a card's description: where it starts, and what it passes near (his wishes first) */
async function describe(s, n) {
  if (s.descText == null) {
    const ps = await loadPois({ r: s.r });
    const want = new Set(WISHES.filter(([t]) => bq.wishes.includes(t)).flatMap(([, k]) => k));
    const hits = want.size ? ps.filter(p => want.has(p.kind)) : highlights(ps, 6);
    s.descText = (hits.length ? (want.size ? 'עובר ליד מה שסימנת: ' : 'עובר ליד: ') + hits.slice(0, 5).map(p => `${p.kind}${p.name ? ' ' + p.name : ''} (ק"מ ${p.km.toFixed(1)})`).join(', ')
      : want.size ? 'לא עובר ליד מה שסימנת.' : '');
  }
  const el = document.querySelector(`#results [data-desc="${n}"]`);
  if (el && resultCards[n] === s) el.textContent = (s.parkNote || '') + s.descText;
}
async function reverseWarning(gain, newGain) {
  const { i } = await dialog('להפוך את כיוון המסלול?', `המסלול תוכנן בכיוון שלו. בכיוון ההפוך הטיפוס יהיה ${newGain} מ' במקום ${gain} מ', והעליות והירידות מתחלפות.\nיש סינגלים שמסומנים לרכיבה בכיוון אחד בלבד, כדאי לשים לב לשילוט בשטח.`, [{ t: 'להפוך', cls: 'primary' }, { t: 'ביטול' }]);
  return i === 0;
}

// ---------- picking a point on the map ----------
const pick = { res: null };
function pickPoint(hint, center, keepRoute) {
  return new Promise(res => {
    pick.res = res; pick.pending = null;
    nav('mapScreen');
    setRot(false); view.ride = false;
    if (!keepRoute) { cur = null; drawRoute(null); drawPark(null); renderMapUi() }
    map.setView([center.lat, center.lon], 13);
    $('pickText').textContent = hint; $('pickBanner').hidden = false; $('crosshair').hidden = false;
  });
}
function endPick(p) {
  const r = pick.res; pick.res = null;
  $('pickBanner').hidden = true; $('crosshair').hidden = true;
  if (r) r(p);
}

// ---------- the map screen: one route (or none), side tools, ride view, data panel, recording ----------
let cur = null;   // {name, r, src, park, locked, group, startNote, send, pois}
function openLib(lr, send) {
  if (!lr) return;
  if (lr.src === 'shared') return openGroupRoute(lr);
  openRoute({ name: shownName(lr), r: lr.r, src: lr.src, closed: lr.closed, region: lr.region }, { ask: true, send });
}
function openRoute(item, opts = {}) {
  cur = Object.assign({}, item, { send: !!opts.send });
  if (screenNow !== 'mapScreen') nav('mapScreen');
  setRot(false);
  drawRoute(cur.r); drawPark(cur.park); drawPois(false);
  ride.prog = 0; ride.off = 0; ride.along = null; ride.turnAt = null;
  renderMapUi(); startWatch(); wake();
  loadPois(cur);
  if (opts.ask && !cur.locked && isLoop(cur.r.pts)) askDeparture(true);
  else summary();
}
function openGroupRoute(lr) {
  openRoute({ name: G.plainName(lr.name), r: lr.r, src: 'shared', park: [lr.lat, lr.lon], locked: true, group: lr,
    startNote: `נקודת היציאה והחניה שנבחרו לקבוצה (שלח ${lr.by || 'חבר'}). Waze ינווט לשם.\n` }, {});
}
async function askDeparture(first) {
  if (!cur) { toast('אין מסלול טעון'); return }
  if (!isLoop(cur.r.pts)) { toast('רק מסלול מעגלי אפשר להתחיל מכל נקודה בו'); return }
  if (ride.rec) { toast('אי אפשר לשנות את נקודת ההתחלה באמצע הקלטה'); return }
  await loadParking();
  const h = home(), names = [], acts = [];
  if (h) { names.push('מהבית'); acts.push(() => applyDeparture(h, 'מהבית')) }
  names.push('מהמקום שאני נמצא בו עכשיו'); acts.push(async () => { const p = await getMe(); if (!p) { toast('אין מיקום עדיין. אפשר לבחור נקודה על המפה.'); return askDeparture(first) } applyDeparture(p, 'מהמקום שלך') });
  names.push('מנקודה שאבחר על המפה'); acts.push(async () => {
    const keep = cur;
    const p = await pickPoint('הזז את המפה כך שהצלב יהיה על המקום שממנו אתה יוצא, ולחץ "בחר כאן"', me || h || { lat: cur.r.pts[0].lat, lon: cur.r.pts[0].lon }, true);
    cur = keep; drawRoute(cur.r); drawPark(cur.park); renderMapUi();
    if (p) applyDeparture(p, 'מהנקודה שבחרת'); else if (first) summary();
  });
  names.push('מההתחלה שבקובץ'); acts.push(() => applyDeparture(null, null));
  const i = await choose('מאיפה אתה יוצא?', names);
  if (i < 0) { if (first) summary(); return }
  await acts[i]();
}
function applyDeparture(from, fromHe) {
  const st = loopStart(cur.r.pts, from);
  if (!st) { cur.startNote = ''; summary(); return }
  if (st.moved) { cur.r = analyze(st.pts); loadPois(cur) }
  cur.park = st.target; drawRoute(cur.r); drawPark(cur.park);
  cur.startNote = (st.moved ? 'מתחילים ומסיימים בנקודה במסלול' : 'ההתחלה שבקובץ') + (from ? `, הכי קרוב ברכב ${fromHe}` + (st.minutes != null ? ` (כ-${st.minutes} דק' נסיעה)` : '') : '') + '. ' +
    (st.parking ? 'Waze ינווט לחניה שם.' : 'Waze ינווט לשם.') + '\n';
  ride.prog = 0; ride.along = null;
  summary();
}
const poiLine = p => `• ק"מ ${p.km.toFixed(1)}: ${p.kind}${p.name ? ' · ' + p.name : ''}`;
async function summary() {
  if (!cur) return;
  const c = cur, r = c.r, km = r.length / 1000;
  let text = `${km.toFixed(1)} ק"מ · טיפוס ${Math.round(r.gain)} מ'\nזמן משוער: ${RT.text(km, r.gain, r.loss)}, כולל חצי שעה לקפה${RT.calibratedNote()}`;
  if (c.startNote) text += '\n' + c.startNote.trim();
  if (c.closed) text += `\n⛔ סגור ${c.closed}`;
  const desc = `<button class="link" id="moreDesc">▾ תיאור המסלול</button><div id="descBox" hidden>
    <p class="muted">${esc(c.region || SRC_HE[c.src] || '')} · ${r.loop ? 'מעגלי' : 'בכיוון אחד'} · ${difficulty(km, r.gain)} · ירידה ${Math.round(r.loss)} מ'</p>
    <canvas id="sumProfile" style="width:100%;height:80px"></canvas>
    <p class="muted" id="sumPois">מכין נקודות עניין...</p>
    <p class="muted">אדום = עלייה, כחול = ירידה (כהה יותר = תלול יותר), ירוק = מישור.\nההקלטה מתחילה כשלוחצים על "הקלט" בלשונית הכלים בצד.</p></div>`;
  const btns = c.send ? [{ t: 'שלח לקבוצה', cls: 'primary' }, { t: 'נווט ב-Waze' }, { t: 'רק להציג' }]
    : ride.rec ? [{ t: 'נווט ב-Waze' }, { t: 'רק להציג', cls: 'primary' }]
    : [{ t: 'להתחיל להקליט', cls: 'primary' }, { t: 'נווט ב-Waze' }, { t: 'רק להציג' }];
  const { i } = await dialog(c.name, text, btns, desc, el => {
    el.querySelector('#moreDesc').onclick = async () => {
      const b = el.querySelector('#descBox'); b.hidden = !b.hidden;
      el.querySelector('#moreDesc').textContent = b.hidden ? '▾ תיאור המסלול' : '▴ להסתיר את התיאור';
      if (b.hidden) return;
      drawProfile(el.querySelector('#sumProfile'), r);
      const ps = await loadPois(c), box = el.querySelector('#sumPois');
      if (box) box.textContent = ps.length ? 'נקודות עניין:\n' + highlights(ps, 8).map(poiLine).join('\n') : 'אין נקודות עניין לאורך המסלול במפה.';
    };
  });
  const t = btns[i]?.t;
  if (t === 'שלח לקבוצה') { sendToGroup(c.name, c.r.pts, c.park); c.send = false; renderMapUi() }
  else if (t === 'נווט ב-Waze') openWaze();
  else if (t === 'להתחיל להקליט') startRecording();
}
function openWaze() { const p = cur?.park || (cur ? [cur.r.pts[0].lat, cur.r.pts[0].lon] : null); if (!p) { toast('אין מסלול טעון'); return } waze(p) }
function locked() { if (cur?.locked) { toast('זה מסלול של הקבוצה: נקודת היציאה והכיוון נקבעו כששלחו אותו, וכולם יוצאים משם'); return true } return false }

// points of interest along the route (OpenFreeMap tiles, in the background)
let poiWorker = null, poiLayer = null, poiShown = false;
function loadPois(item) {
  if (!item) return Promise.resolve([]);
  if (item.r._pois) return item.r._pois;
  const r = item.r, pts = [];
  for (let i = 0, last = -1e9; i < r.pts.length; i++) if (r.cum[i] - last >= 100 || i === r.pts.length - 1) { last = r.cum[i]; pts.push([r.pts[i].lat, r.pts[i].lon, r.cum[i]]) }
  return r._pois = new Promise(ok => {
    poiWorker ||= new Worker(new URL('./trails-worker.js', import.meta.url), { type: 'module' });
    const id = Math.random();
    const h = ev => { if (ev.data.reqId !== id) return; poiWorker.removeEventListener('message', h); ok(ev.data.pois || []) };
    poiWorker.addEventListener('message', h);
    poiWorker.postMessage({ mode: 'pois', pts, reqId: id });
    setTimeout(() => ok([]), 30000);
  });
}
const BEAUTY = new Set(['תצפית', 'מעיין', 'מערה', 'פסגה', 'אתר היסטורי', 'אטרקציה']);
function highlights(ps, n) { return ps.filter(p => p.kind !== 'חניה').sort((a, b) => (BEAUTY.has(b.kind) - BEAUTY.has(a.kind)) || (!!b.name - !!a.name)).slice(0, n).sort((a, b) => a.km - b.km) }
async function drawPois(on) {
  if (poiLayer) { map.removeLayer(poiLayer); poiLayer = null }
  poiShown = on; if (!on || !cur) return;
  const ps = (await loadPois(cur)).filter(p => p.kind !== 'חניה');
  if (!ps.length) { toast('אין נקודות עניין לאורך המסלול במפה'); poiShown = false; return }
  const g = L.featureGroup();
  for (const p of ps) L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: `<span class="poi">${esc(p.kind)}${p.name ? ' · ' + esc(p.name) : ''}</span>`, iconSize: [0, 0] }) })
    .on('click', () => toast(`${p.name ? p.name + ' · ' : ''}${p.kind} · ק"מ ${p.km.toFixed(1)} במסלול`)).addTo(g);
  poiLayer = g.addTo(map);
}

// ride view: follows him at the ride zoom, travel direction up, rider low on the screen; close and far views
const MODES = [['ride', '◎ מצב רכיבה'], ['close', '🔍 קרוב'], ['far', '🗺 רחוק']];
const view = { mode: 0, ride: false, far: false, heading: null, auto: null, prog: false };
const rideZoom = () => store.get('bike.zoom', 16), closeZoom = () => Math.min(rideZoom() + 3, 20);
const headingUp = () => store.get('bike.headingUp', true);
function setRot(on, deg = 0) {
  const m = $('map'), w = $('mapWrap');
  if (!on) {
    if (m.classList.contains('rot')) { const c = map.getCenter(); m.classList.remove('rot'); m.style.cssText = ''; map.invalidateSize({ pan: false }); map.setView(c, map.getZoom(), { animate: false }) }
    return;
  }
  const W = w.clientWidth, H = w.clientHeight, D = Math.ceil(Math.hypot(W, H)) + 40;
  if (!m.classList.contains('rot')) {
    m.classList.add('rot');
    Object.assign(m.style, { width: D + 'px', height: D + 'px', left: (W - D) / 2 + 'px', top: (H * 0.62 - D / 2) + 'px' });
    map.invalidateSize({ pan: false });
  }
  m.style.transform = `rotate(${-deg}deg)`;
}
function enterMode(k) {
  view.mode = k; view.turnAt = null; ride.turnAt = null;
  $('modeBtn').textContent = MODES[k][1];
  if (MODES[k][0] === 'far') enterFar(); else enterRide();
}
function enterRide() {
  clearTimeout(view.auto); view.ride = true; view.far = false;
  const z = MODES[view.mode][0] === 'close' ? closeZoom() : rideZoom();
  const f = ride.fix || me;
  setRot(true, headingUp() && view.heading != null ? view.heading : 0);
  view.prog = true;
  if (f) map.setView([f.lat, f.lon], z, { animate: false }); else map.setZoom(z);
  view.prog = false;
  $('modeBtn').classList.add('dim');
  if (!f) toast('מחכה לאות GPS...');
}
function enterFar() {
  clearTimeout(view.auto); view.far = true; view.ride = false; setRot(false);
  const base = cur ? cur.r.pts : (ride.rec?.pts || []), f = ride.fix || me;
  const pts = base.map(p => [p.lat, p.lon]);
  if (f && base.some((p, i) => i % 5 === 0 && dist(f.lat, f.lon, p.lat, p.lon) < 1000)) pts.push([f.lat, f.lon]);
  view.prog = true;
  if (pts.length >= 2) map.fitBounds(pts, { paddingTopLeft: [28, 90], paddingBottomRight: [28, 110] });
  else if (f) map.setView([f.lat, f.lon], Math.max(rideZoom() - 3, 10));
  view.prog = false;
  $('modeBtn').classList.add('dim');
}
function userMoved() {
  if (view.prog) return;
  if (view.ride) setRot(false);
  view.ride = false; view.far = false; view.turnAt = null;
  $('modeBtn').classList.remove('dim');
  clearTimeout(view.auto);
  view.auto = setTimeout(() => { if (ride.rec && ride.fix && screenNow === 'mapScreen') enterMode(view.mode) }, 10000);
}
/** in ride mode: zooms in on its own about 150 m before a sharp turn, back to the ride zoom 40 m after it */
function turnZoom(r) {
  if (MODES[view.mode][0] !== 'ride' || !view.ride || ride.along == null || ride.dOff > 60) {
    if (view.turnAt != null && view.ride) { view.turnAt = null; view.prog = true; map.setZoom(rideZoom(), { animate: false }); view.prog = false }
    return;
  }
  const along = ride.along;
  if (view.turnAt != null) { if (along > view.turnAt + 40) { view.turnAt = null; view.prog = true; map.setZoom(rideZoom()); view.prog = false } return }
  const t = nextTurnAfter(r, along);
  if (t != null && t <= 150) { view.turnAt = along + t; view.prog = true; map.setZoom(closeZoom()); view.prog = false }
}

function renderMapUi() {
  $('sendBtn').hidden = !(cur && cur.send);
  $('routeName').textContent = cur ? cur.name : '';
  $('recDot').hidden = !ride.rec;
  const right = [
    [ride.rec ? '■ עצור' : '● הקלט', () => ride.rec ? finishDialog() : startRecording(), 'rec'],
    ['◎ המיקום שלי', () => { if (!ride.fix && !me) toast('מחכה לאות GPS...'); enterMode(view.mode === 2 ? 0 : view.mode) }],
    ['⛶ כל המסלול', () => { if (!cur) return toast('אין מסלול טעון'); setRot(false); view.ride = false; fitRoute(); userMoved() }],
    ['★ נקודות עניין', () => cur ? drawPois(!poiShown) : toast('אין מסלול טעון')],
    ['⤳ קיצור דרך', showShortcuts],
    ['⇄ הפוך כיוון', () => { if (!cur) return toast('אין מסלול טעון'); if (!locked()) reverseRoute() }],
    ['⚑ נקודת יציאה', () => { if (!locked()) askDeparture(false) }],
    ['🚗 נווט ב-Waze', openWaze],
    ['📤 שלח לקבוצה', () => cur ? sendToGroup(cur.name, cur.r.pts, cur.park) : ride.rec?.pts.length > 1 ? sendToGroup(ride.rec.name, ride.rec.pts, null) : toast('אין מסלול טעון')],
    ['ⓘ פרטי המסלול', () => cur ? summary() : toast('אין מסלול טעון')],
    ['✕ סגור מסלול', closeRoute],
    ['⌂ מסך הבית', goHome],
  ];
  const left = [
    ['☀ מסך', screenSetting],
    ['🔔 התראת סטייה', offSetting],
    ['▦ שכבות מפה', layersDialog],
    ['🔍 זום רכיבה', async () => { const z = [14, 15, 16, 17, 18], n = ['14 · רחוק', '15', '16 · רגיל', '17', '18 · קרוב']; const i = await choose('זום במצב רכיבה', n.map((x, k) => (z[k] === rideZoom() ? '✓ ' : '') + x)); if (i >= 0) { store.set('bike.zoom', z[i]); if (view.ride) enterMode(view.mode) } }],
    ['🧭 כיוון מפה', async () => { const i = await choose('כיוון המפה ברכיבה', ['כיוון הנסיעה למעלה', 'צפון למעלה'].map((x, k) => ((k === 0) === headingUp() ? '✓ ' : '') + x)); if (i >= 0) { store.set('bike.headingUp', i === 0); if (view.ride) enterMode(view.mode) } }],
    ['⏵ הצגת סדר הרכיבה', preview],
  ];
  const fill = (id, list) => { $(id).innerHTML = list.map((t, i) => `<button data-t="${i}" class="${t[2] || ''}">${esc(t[0])}</button>`).join(''); $(id).onclick = e => { const b = e.target.closest('[data-t]'); if (!b) return; $(id).hidden = true; list[+b.dataset.t][1]() } };
  fill('tools', right); fill('setTools', left);
  updateData();
}
async function reverseRoute() {
  const r = cur.r, nr = analyze(r.pts.slice().reverse());
  if (!await reverseWarning(Math.round(r.gain), Math.round(nr.gain))) return;
  cur.r = nr; if (!isLoop(nr.pts)) cur.park = null;
  drawRoute(nr, false); drawPark(cur.park); ride.prog = 0; ride.along = null; loadPois(cur);
  toast(`המסלול הפוך: ${km1(nr.length)} ק"מ, טיפוס ${Math.round(nr.gain)} מ'`); updateData();
}
async function closeRoute() {
  if (!cur) { toast('אין מסלול טעון'); return }
  const { i } = await dialog('', 'לסגור את המסלול ולהמשיך רק עם המפה? ההקלטה, אם יש, ממשיכה.', [{ t: 'סגור מסלול', cls: 'primary' }, { t: 'ביטול' }]);
  if (i !== 0) return;
  cur = null; drawRoute(null); drawPark(null); drawPois(false); renderMapUi();
}
function goHome() {
  if (ride.rec) toast('ההקלטה ממשיכה כל עוד הדף פתוח. חוזרים דרך "חזרה לרכיבה הפעילה".');
  history.pushState({ s: 'home' }, ''); showScreen('home');
}
async function screenSetting() {
  const s = settings(), keys = ['on', 'off'], names = ['דולק כל הזמן', 'כבוי (לפי הגדרות הטלפון)'];
  const i = await choose('מסך בזמן רכיבה', names.map((n, k) => (keys[k] === s.screen ? '✓ ' : '') + n));
  if (i < 0) return;
  s.screen = keys[i]; store.set('bike.set', s); wake();
}
async function offSetting() {
  const s = settings(), keys = ['both', 'vibrate', 'beep', 'off'], names = ['רטט וצפצוף', 'רטט בלבד', 'צפצוף בלבד', 'בלי התראה'];
  const i = await choose('התראה כשיוצאים מהמסלול', names.map((n, k) => (keys[k] === (s.alert || 'both') ? '✓ ' : '') + n).concat(`מרחק: ${s.offM} מטר (לשנות)`));
  if (i < 0) return;
  if (i < 4) s.alert = keys[i];
  else { const opts = [30, 50, 60, 80, 120]; const j = await choose('התראת סטייה מהמסלול אחרי', opts.map(o => (o === s.offM ? '✓ ' : '') + o + ' מטר')); if (j >= 0) s.offM = opts[j] }
  store.set('bike.set', s);
}
/** plays the order of riding along the line, 8 to 20 seconds for the whole route */
function preview() {
  if (!cur) { toast('אין מסלול טעון'); return }
  const r = cur.r; clearInterval(preview.t); preview.m && map.removeLayer(preview.m);
  preview.m = L.circleMarker([r.pts[0].lat, r.pts[0].lon], { radius: 9, color: '#fff', weight: 3, fillColor: '#000', fillOpacity: 1 }).addTo(map);
  const dur = Math.min(20000, Math.max(8000, r.length / 1000 * 700)), t0 = Date.now(); let i = 0;
  preview.t = setInterval(() => {
    const t = (Date.now() - t0) / dur;
    if (t >= 1) { clearInterval(preview.t); map.removeLayer(preview.m); preview.m = null; return }
    const d = r.length * t; while (i < r.pts.length - 1 && r.cum[i + 1] < d) i++;
    preview.m.setLatLng([r.pts[i].lat, r.pts[i].lon]);
  }, 40);
}

// shortcuts in the middle of a ride: from here along the map's trails, back onto the route or to its end
let scLayer = null;
async function showShortcuts() {
  if (!cur) { toast('אין מסלול טעון'); return }
  const f = ride.fix || me; if (!f) { toast('מחכה למיקום'); return }
  const r = cur.r;
  const along = ride.along ?? nearestOnRoute(r, f, 0, r.pts.length).along, total = r.length;
  if (total - along < 1500) { toast('נשארו פחות מ-1.5 ק"מ, אין מה לקצר'); return }
  toast('מחפש קיצורי דרך...', 6000);
  const targets = [];
  const idxAt = m => { let i = 0; while (i < r.pts.length - 1 && r.cum[i] < m) i++; return i };
  for (let m = along + 1000; m < total - 100; m += 300) { const i = idxAt(m); targets.push([r.pts[i].lat, r.pts[i].lon, r.cum[i], i]) }
  targets.push([r.pts[r.pts.length - 1].lat, r.pts[r.pts.length - 1].lon, total, r.pts.length - 1]);
  const w = new Worker(new URL('./trails-worker.js', import.meta.url), { type: 'module' });
  const res = await new Promise(ok => { w.onmessage = ev => ok(ev.data); w.onerror = () => ok({ error: 'חיפוש קיצורי הדרך נכשל' }); w.postMessage({ mode: 'shortcut', lat: f.lat, lon: f.lon, along, total, targets }) });
  w.terminate();
  if (res.error) { toast(res.error); return }
  if (!res.found?.length) { toast('לא מצאתי קיצור דרך בשבילים מכאן'); return }
  const colors = ['#8e24aa', '#00897b', '#f4511e'];
  if (scLayer) map.removeLayer(scLayer);
  scLayer = L.featureGroup(res.found.map((s, k) => L.polyline(s.path.map(p => [p.lat, p.lon]), { color: colors[k], weight: 6, dashArray: '8 6' }))).addTo(map);
  const items = res.found.map((s, k) => {
    const nr = analyze(s.path.concat(r.pts.slice(s.idx)));
    const oldLeft = r.gain - gainAt(r, along), savedGain = Math.round(oldLeft - nr.gain);
    s.nr = nr;
    return `קיצור ${k + 1}: חוסך ${km1(s.savedM)} ק"מ` + (savedGain >= 20 ? ` ו-${savedGain} מ' טיפוס` : '') + `\n${km1(s.pathM)} ק"מ בשבילים, ` + (s.toEnd ? 'ישר לסיום' : `חוזרים למסלול בק"מ ${km1(s.rejoinM)}`);
  });
  const i = await choose('קיצורי דרך (מסומנים במפה בצבעים)', items.concat('ביטול'));
  map.removeLayer(scLayer); scLayer = null;
  if (i < 0 || i >= items.length) return;
  const nr = res.found[i].nr;
  cur.r = nr; cur.name = cur.name.endsWith(' (קיצור)') ? cur.name : cur.name + ' (קיצור)';
  drawRoute(nr, false); ride.prog = 0; ride.along = null; loadPois(cur); renderMapUi();
  toast(`עוברים לקיצור: נשארו ${km1(nr.length)} ק"מ`);
}

// GPS and recording
const ride = { watch: null, fix: null, rec: null, prog: 0, off: 0, lock: null, audio: null, track: null };
function startWatch() {
  if (ride.watch != null || !navigator.geolocation) return;
  ride.watch = navigator.geolocation.watchPosition(onFix, err => { if (err.code === 1) toast('בלי הרשאת מיקום אי אפשר לנווט או להקליט'); updateData() },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}
function stopWatchIfIdle() { if (!ride.rec && ride.watch != null) { navigator.geolocation.clearWatch(ride.watch); ride.watch = null } }
async function wake() {
  try { if (settings().screen === 'on' && (ride.rec || screenNow === 'mapScreen')) { if (!ride.lock || ride.lock.released) ride.lock = await navigator.wakeLock?.request('screen') } else { await ride.lock?.release(); ride.lock = null } } catch { }
}
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake() });
function beep() {
  const a = settings().alert || 'both';
  if (a === 'off') return;
  if (a !== 'beep') try { navigator.vibrate?.([300, 150, 300]) } catch { }
  if (a === 'vibrate') return;
  try {
    const ac = ride.audio; if (!ac) return;
    for (let k = 0; k < 3; k++) { const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = 880; o.connect(g); g.connect(ac.destination); g.gain.value = 0.25; o.start(ac.currentTime + k * 0.3); o.stop(ac.currentTime + k * 0.3 + 0.18) }
  } catch { }
}
function startRecording() {
  try { ride.audio ||= new (window.AudioContext || window.webkitAudioContext)(); ride.audio.resume() } catch { }
  if (!ride.rec) {
    ride.rec = { name: cur ? cur.name : 'רכיבה', group: !!cur?.group, pts: [], t0: Date.now(), climb: 0, down: 0, lastEle: null };
    ride.track = L.polyline([], { color: '#6d4c41', weight: 4, dashArray: '6 6' }).addTo(map);
  }
  ride.rec.paused = false;
  store.set('bike.rec', ride.rec);
  startWatch(); wake(); loadDem();
  toast('ההקלטה התחילה. השאר את המסך דולק והדף פתוח: בספארי ההקלטה נעצרת כשהמסך ננעל או כשעוברים לאפליקציה אחרת.', 5000);
  renderMapUi();
  enterMode(0);
}
function onFix(pos) {
  const p = { lat: pos.coords.latitude, lon: pos.coords.longitude, t: Date.now() };
  const prev = ride.fix;
  ride.fix = p; ride.acc = pos.coords.accuracy; me = p; showMe(p);
  // the travel direction: from the phone when moving, else from the last 10 m or more
  if (pos.coords.heading != null && !isNaN(pos.coords.heading) && (pos.coords.speed ?? 0) > 1) view.heading = pos.coords.heading;
  else if (prev && dist(prev.lat, prev.lon, p.lat, p.lon) >= 10) view.heading = (Math.atan2(Math.sin((p.lon - prev.lon) * Math.PI / 180) * Math.cos(p.lat * Math.PI / 180), Math.cos(prev.lat * Math.PI / 180) * Math.sin(p.lat * Math.PI / 180) - Math.sin(prev.lat * Math.PI / 180) * Math.cos(p.lat * Math.PI / 180) * Math.cos((p.lon - prev.lon) * Math.PI / 180)) * 180 / Math.PI + 360) % 360;
  if (ride.rec && !ride.rec.paused) {
    if (dem) p.ele = dem.ele(p.lat, p.lon); else if (pos.coords.altitude != null) p.ele = pos.coords.altitude;
    const rec = ride.rec, last = rec.pts[rec.pts.length - 1];
    if (pos.coords.accuracy <= 60 && (!last || dist(last.lat, last.lon, p.lat, p.lon) >= 8)) {
      rec.pts.push(p); ride.track?.addLatLng([p.lat, p.lon]);
      if (p.ele != null) { if (rec.lastEle == null) rec.lastEle = p.ele; else if (p.ele - rec.lastEle >= 3) { rec.climb += p.ele - rec.lastEle; rec.lastEle = p.ele } else if (rec.lastEle - p.ele >= 3) { rec.down = (rec.down || 0) + rec.lastEle - p.ele; rec.lastEle = p.ele } }
      if (!ride.saveT || Date.now() - ride.saveT > 10000) { ride.saveT = Date.now(); store.set('bike.rec', rec) }
    }
  }
  const r = cur?.r;
  if (r) {
    let n = nearestOnRoute(r, p, ride.prog - 20, ride.prog + 400);
    if (n.d > 80) { const g = nearestOnRoute(r, p, 0, r.pts.length); if (g.d < n.d - 20) n = g }
    if (n.d < 80) ride.prog = n.i;
    ride.dOff = n.d; ride.along = n.d < 80 ? n.along : (ride.along ?? null);
    if (ride.rec) { if (n.d > settings().offM) { ride.off++; if (ride.off === 3) beep() } else ride.off = 0 }
    if (ride.rec) turnZoom(r);
  }
  if (screenNow === 'mapScreen' && view.ride) {
    view.prog = true;
    setRot(true, headingUp() && view.heading != null ? view.heading : 0);
    map.setView([p.lat, p.lon], map.getZoom(), { animate: true });
    view.prog = false;
  }
  updateData();
}
function nearestOnRoute(r, p, from, to) {
  let best = { d: Infinity, i: Math.max(0, from), along: r.cum[Math.max(0, from)] };
  for (let i = Math.max(0, from); i < Math.min(r.pts.length - 1, to); i++) {
    const a = r.pts[i], b = r.pts[i + 1], kx = Math.cos(p.lat * Math.PI / 180) * 111320, ky = 110540;
    const ax = (a.lon - p.lon) * kx, ay = (a.lat - p.lat) * ky, bx = (b.lon - p.lon) * kx, by = (b.lat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy, t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, i, along: r.cum[i] + (r.cum[i + 1] - r.cum[i]) * t };
  }
  return best;
}
function recMeters() { const a = ride.rec?.pts || []; let m = 0; for (let i = 1; i < a.length; i++) m += dist(a[i - 1].lat, a[i - 1].lon, a[i].lat, a[i].lon); return m }
const hm = secs => `${Math.floor(secs / 3600)}:${String(Math.floor(secs / 60) % 60).padStart(2, '0')}`;
function updateData() {
  if (screenNow !== 'mapScreen') return;
  const r = cur?.r, fix = ride.fix, quiet = fix ? (Date.now() - fix.t) / 1000 : 0;
  const started = !!ride.rec;
  const gpsNote = fix && quiet >= 15 ? `אין אות GPS כבר ${quiet < 120 ? Math.round(quiet) + ' שניות' : Math.round(quiet / 60) + ' דקות'}. המיקום יתעדכן כשהאות יחזור.\n` : '';
  let st = null;
  let look;
  if (!fix) look = 'מחכה לאות GPS...';
  else if (!r) look = `רכיבה חופשית · ${km1(recMeters())} ק"מ` + (ride.rec ? '' : ' · ההקלטה עצורה');
  else if (ride.along == null) look = (ride.dOff != null ? `${km1(r.length)} ק"מ · טיפוס ${Math.round(r.gain)} מ' · המסלול במרחק ${fmtDist(ride.dOff)} ממך` : 'מאתר את המסלול...') + (started ? '' : '\nהנתונים יופיעו אחרי שתתחיל להקליט');
  else if (!started) look = `${km1(r.length)} ק"מ · טיפוס ${Math.round(r.gain)} מ'` + (ride.dOff > 60 ? ` · המסלול במרחק ${fmtDist(ride.dOff)} ממך` : '') + '\nהנתונים יופיעו אחרי שתתחיל להקליט';
  else { st = rideStats(r, ride.along); look = st.look }
  $('lookAhead').textContent = gpsNote + look;
  $('recDot').hidden = !ride.rec;
  $('offRoute').hidden = !(ride.rec && r && ride.off >= 3);
  if (!$('offRoute').hidden) $('offRoute').textContent = `יצאת מהמסלול · ${fmtDist(ride.dOff)}`;
  if ($('grid').hidden) return;
  const cells = [];
  if (r && !started) {
    cells.push(['אורך המסלול', `${km1(r.length)} ק"מ`], ['טיפוס / ירידה', `${Math.round(r.gain)} / ${Math.round(r.loss)} מ'`], ['זמן משוער', RT.text(r.length / 1000, r.gain, r.loss)]);
  } else if (r && ride.along != null) {
    const s = st || rideStats(r, ride.along), along = ride.along, up = gainAt(r, along);
    cells.push(['ק"מ שעברו', km1(along)], ['ק"מ שנשארו', km1(Math.max(0, r.length - along))], ['טיפוס שעברו', `${Math.round(up)} מ'`], ['טיפוס שנשאר', `${Math.round(r.gain - up)} מ'`]);
    if (s.seg) {
      cells.push([`קטע נוכחי: ${TYPE_HE[s.seg.t]}`, `${fmtDist(s.seg.length)} · ${pct(s.seg.gradePct)}`]);
      cells.push(['נשאר בקטע', fmtDist(s.left) + (s.seg.t === 1 ? ` · ‎+${Math.max(0, Math.round(s.seg.net * s.left / (s.seg.length || 1)))} מ'` : '')]);
    }
    const lossLeft = Math.max(0, r.loss * (1 - along / (r.length || 1)));
    const mins = RT.movingFormula((r.length - along) / 1000, r.gain - up, lossLeft) * (store.get('bike.pace', { f: 1 }).f || 1);
    cells.push(['סיום משוער', new Date(Date.now() + mins * 60000).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })], [store.get('bike.pace', { n: 0 }).n ? 'לפי הקצב שלך' : 'לפי קצב ממוצע', hm(mins * 60)]);
  } else if (ride.rec) {
    const secs = (Date.now() - ride.rec.t0) / 1000, m = recMeters();
    cells.push(['ק"מ', km1(m)], ['זמן', hm(secs)], ['טיפוס מצטבר', `${Math.round(ride.rec.climb)} מ'`], ['ירידה מצטברת', `${Math.round(ride.rec.down || 0)} מ'`]);
    if (secs > 60) cells.push(['מהירות ממוצעת', `${(m / 1000 / (secs / 3600)).toFixed(1)} קמ"ש`]);
    if (fix?.ele != null) cells.push(['גובה', `${Math.round(fix.ele)} מ'`]);
  }
  $('grid').innerHTML = cells.map(c => `<div><small>${esc(c[0])}</small><b>${esc(c[1])}</b></div>`).join('');
  const cv = $('rideProfile'); cv.hidden = !r;
  if (r) drawProfile(cv, r, ride.along);
}
async function finishDialog() {
  const rec = ride.rec; if (!rec) return;
  rec.paused = true;
  const m = recMeters(), secs = Math.round((Date.now() - rec.t0) / 1000);
  const { i } = await dialog('סיימתם? לשמור את המסלול?', `${km1(m)} ק"מ · ${hm(secs)} שעות · טיפוס ${Math.round(rec.climb)} מ'`,
    [{ t: 'שמור', cls: 'primary' }, { t: 'המשך לרכוב' }, { t: 'מחק', cls: 'danger' }]);
  if (i === 1 || i < 0) { rec.paused = false; return }
  if (i === 2) {
    const { i: ok } = await dialog('', 'למחוק את ההקלטה?', [{ t: 'מחק', cls: 'danger' }, { t: 'ביטול' }]);
    if (ok !== 0) return finishDialog();
    endRide(); clearGroupAfterRide(rec, m); return;
  }
  const d = new Date(), p2 = n => String(n).padStart(2, '0');
  const def = `${rec.name} ${p2(d.getDate())}.${p2(d.getMonth() + 1)}.${String(d.getFullYear()).slice(2)} ${p2(d.getHours())}-${p2(d.getMinutes())}`;
  const r2 = await dialog('שם לרכיבה', '', [{ t: 'שמור', cls: 'primary' }, { t: 'ביטול' }], `<input class="inp" id="nm" value="${esc(def)}">`);
  if (r2.i !== 0) return finishDialog();
  const name = r2.el.querySelector('#nm').value.trim() || def;
  if (rec.pts.length > 1) {
    const an = analyze(rec.pts), moving = RT.movingMinutes(rec.pts);
    const rides = store.get('bike.rides', []);
    rides.unshift({ name, t: rec.t0, km: +(an.length / 1000).toFixed(1), gain: Math.round(an.gain), secs, moving: Math.round(moving), p: flat(rec.pts) });
    store.set('bike.rides', rides);
    addSaved(name, rec.pts, 'ride');
    RT.learn(an.length / 1000, an.gain, an.loss, moving);
    toast(`נשמר: ${name}. הוא ב"הרכיבות שלי" ובראש "המסלולים שלי"`);
  }
  endRide(); clearGroupAfterRide(rec, m);
}
function endRide() {
  ride.rec = null; localStorage.removeItem('bike.rec');
  if (ride.track) { map.removeLayer(ride.track); ride.track = null }
  ride.off = 0; wake(); renderMapUi();
}
async function clearGroupAfterRide(rec, m) {
  if (!rec.group || m < 3000 || !G.isJoined()) return;
  try { const n = await G.clearAfterRide(); if (n) { toast('מסלולי הקבוצה של הרכיבה הזאת ירדו מהרשימה'); await addGroupToLib() } } catch { }
}

// ---------- the group ----------
async function addGroupToLib() {
  if (!G.ENABLED || !G.isJoined()) return;
  const gr = await G.routes(), pk = await G.packRoutes();
  const reg = r => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  lib = lib.filter(l => l.src !== 'shared' && l.src !== 'rochvim').concat(pk.map(p => ({ id: 'p_' + p.id, name: p.name, km: p.km, gain: p.gain,
    region: p.region, src: 'rochvim', r: analyze(p.pts.map(q => ({ lat: q[0], lon: q[1], ele: q[2] }))), generic: new RegExp('^' + reg(p.region) + ' \\d+$').test(p.name) })))
    .concat(gr.map(g => ({ id: 'g_' + g.id, gid: g.id, byUid: g.byUid, by: g.by, lat: g.lat, lon: g.lon, updated: g.updated, name: g.name, km: g.km, gain: g.gain,
      region: 'הקבוצה · ' + (g.by || ''), src: 'shared', r: analyze(g.pts.map(p => ({ lat: p[0], lon: p[1], ele: p[2] }))), generic: false })));
}
async function groupSync(quiet) {
  try { const n = await G.sync(); const p = await G.syncPack().catch(() => 0); await addGroupToLib(); if (!quiet) toast(`עודכנו ${n} מסלולים` + (p ? `, ונוספו ${p} מסלולים של רוכבים קבוע` : '')); return n }
  catch (e) { if (!quiet || e.rejected) toast(e.message || 'אין חיבור לשרת') }
}
async function joinedOrTell() {
  if (G.ENABLED && G.isJoined()) return true;
  await dialog('עוד לא הצטרפת לקבוצה', 'כדי לשלוח מסלולים לקבוצה, מצטרפים פעם אחת: במסך הבית לוחצים "הקבוצה" וכותבים שם וקוד קבוצה.', [{ t: 'אישור', cls: 'primary' }]);
  return false;
}
async function sendToGroup(name, pts, park) {
  if (!await joinedOrTell()) return;
  try {
    const r = analyze(pts);
    toast('שולח לקבוצה…');
    const id = await G.upload(name, pts.map(p => [p.lat, p.lon, p.ele ?? 0]), r.length / 1000, r.gain, park || null);
    await addGroupToLib();
    if (await G.pending()) { toast('אין חיבור כרגע. המסלול יישלח לקבוצה כשיהיה חיבור, ועד אז הוא מסומן אצלך "מחכה לעלות".'); return }
    // "sent" only once the server has it (read back), not before
    if (await G.onServer(id)) toast(`"${name}" נשלח לקבוצה. הוא ברשימה של "הקבוצה" במסך הבית אצל כל החברים.`);
    else toast('המסלול לא הגיע לשרת. נסה שוב, ואם זה חוזר, תגיד לי.');
  } catch (e) { await addGroupToLib(); toast(e.message || 'לא הצלחתי לשלוח') }
}
async function groupDialog(fromList) {
  if (!G.isJoined()) {
    const r = await dialog('הצטרפות לקבוצה', '', [{ t: 'הצטרף', cls: 'primary' }, { t: 'ביטול' }],
      `<input class="inp" id="gName" placeholder="השם שלך (יופיע ליד מסלולים שתעלה)"><input class="inp" id="gCode" placeholder="קוד הקבוצה" inputmode="numeric">`);
    if (r.i !== 0) return;
    const n = r.el.querySelector('#gName').value.trim(), k = r.el.querySelector('#gCode').value.trim();
    if (!n || !k) { toast('צריך שם וקוד'); return }
    try {
      if (!await G.join(n, k)) { toast('הקוד לא נכון'); return }
      const got = await groupSync(true);
      toast(`הצטרפת לקבוצה. ירדו ${got || 0} מסלולים של הקבוצה.`);
    } catch (e) { toast(e.message || 'אין חיבור לשרת') }
    return;
  }
  if (!fromList) groupSync(true).then(() => { if (!$('dialog').hidden && $('dlgTitle').textContent.startsWith('מסלולי הקבוצה')) groupDialog(true) });
  const list = await G.groupList(), wait = await G.pending(), waitIds = await G.waitingIds();
  const df = t => new Date(t).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
  const hint = !list.length ? `עוד אין מסלולים בקבוצה. "הוסף מסלול" שולח אחד מהמסלולים שלך.${wait ? `\n${wait} מסלולים מחכים לעלות, הם יעלו כשיהיה חיבור.` : ''}`
    : list.some(G.isChosen) ? 'זה המסלול שהקבוצה רוכבת. לחיצה פותחת אותו לניווט.' : 'אפשר לשלוח כמה אפשרויות. כולם מסתכלים, ואז בוחרים אחד: "בחר כמסלול הנבחר" מוחק את השאר.';
  const cards = list.map((s, i) => `<div class="rcard" data-g="${i}">${G.isChosen(s) ? '<span class="star">★ המסלול הנבחר</span>' : ''}<h4>${esc(G.plainName(s.name))}</h4>
    <p>${(+s.km).toFixed(1)} ק"מ · טיפוס ${s.gain} מ' · ${RT.text(+s.km, s.gain, s.gain)}</p><p>יציאה וחניה: נקודה שהשולח בחר (Waze ינווט לשם)</p><p>שלח ${esc(s.by || 'חבר')} · ${df(s.updated)}${waitIds.has(s.id) ? ' · <b>מחכה לעלות לשרת</b>' : ''}</p></div>`).join('');
  let tapped = null;
  const { i } = await dialog('מסלולי הקבוצה · ' + G.myName(), hint, [{ t: 'הוסף מסלול', cls: 'primary' }, { t: 'סנכרן' }, { t: 'סגור' }], cards, el => {
    el.onclick = e => { const c = e.target.closest('[data-g]'); if (c) { tapped = list[+c.dataset.g]; $('dlgBtns').querySelector('[data-i="2"]').click() } };
  });
  if (tapped) return groupItem(tapped, list);
  if (i === 0) openList('pickGroup');
  else if (i === 1) { const n = await groupSync(false); groupDialog(true) }
}
async function groupItem(s, list) {
  const chosen = G.isChosen(s), items = [['לפתוח לניווט', async () => { await addGroupToLib(); const lr = lib.find(l => l.gid === s.id); if (lr) openGroupRoute(lr) }]];
  if (!chosen) items.push(['בחר כמסלול הנבחר', async () => {
    const others = list.filter(o => o.id !== s.id).length;
    const { i } = await dialog(`לבחור את "${G.plainName(s.name)}"?`, 'הוא יסומן כמסלול הנבחר אצל כולם' + (others > 0 ? `, ו-${others} המסלולים האחרים יימחקו מהקבוצה אצל כל החברים.` : '.'), [{ t: 'לבחור', cls: 'primary' }, { t: 'ביטול' }]);
    if (i !== 0) return groupDialog(true);
    try { const left = await G.choose(s); toast(left > 0 ? `נבחר. ${left} מסלולים של חברים נשארו, רק מנהל הקבוצה יכול למחוק אותם` : 'נבחר. זה המסלול של הקבוצה') } catch (e) { toast(e.message || 'אין חיבור לשרת') }
    await addGroupToLib(); groupDialog(true);
  }]);
  if (G.canRemove(s)) items.push(['להוריד מהקבוצה', async () => {
    const { i } = await dialog('', `להוריד את "${G.plainName(s.name)}" מהקבוצה? הוא יימחק אצל כל החברים.`, [{ t: 'להוריד', cls: 'danger' }, { t: 'ביטול' }]);
    if (i === 0) { try { await G.remove(s.id); toast('הוסר מהקבוצה') } catch (e) { toast(e.message || 'אין חיבור לשרת') } await addGroupToLib() }
    groupDialog(true);
  }]);
  items.push(['חזרה', () => groupDialog(true)]);
  const i = await choose(G.plainName(s.name), items.map(x => x[0]));
  if (i >= 0) items[i][1](); else groupDialog(true);
}

// ---------- settings ----------
function renderSettings() {
  const s = settings(), h = home();
  const rows = [
    ['מסך בזמן רכיבה', s.screen === 'on' ? 'דולק כל הזמן' : 'כבוי (לפי הגדרות הטלפון)', screenSetting],
    ['התראת סטייה מהמסלול', `אחרי ${s.offM} מטר, ${s.offSound ? 'עם צליל' : 'בלי צליל'}`, offSetting],
    ['הבית', h ? 'נשמר. לחיצה קובעת את המיקום הנוכחי כבית' : 'עוד לא נשמר. לחיצה קובעת את המיקום הנוכחי כבית', async () => { const p = await getMe(); if (p) { store.set('bike.home', p); toast('נשמר כבית') } }],
    ['מפה', LAYERS[store.get('bike.layer', 'cyclosm')]?.he, layersDialog],
    ['הקבוצה', G.isJoined() ? `בקבוצה בשם ${G.myName()}` : 'עוד לא הצטרפת', () => groupDialog()],
    ['גרסה', VERSION, () => { }],
  ];
  $('settingsList').innerHTML = rows.map((r, i) => `<button class="big card" data-s="${i}"><b>${esc(r[0])}</b><small>${esc(r[1])}</small></button>`).join('') +
    '<p class="tiny">המפות: CyclOSM, OpenTopoMap ו"המפה שלנו" (OpenFreeMap), נתונים © OpenStreetMap contributors. גבהים: Copernicus DEM. מסלולים מוכרים, מסלולי קק"ל ומסלולים מ-OpenStreetMap. בדקו תמיד מצב שטח, סגירות ומזג אוויר לפני יציאה.</p>';
  $('settingsList').onclick = async e => { const b = e.target.closest('[data-s]'); if (!b) return; await rows[+b.dataset.s][2](); renderSettings() };
}

// ---------- start ----------
async function init() {
  map = L.map('map', { zoomControl: false, attributionControl: true, maxZoom: 20 }).setView([31.75, 35.0], 8);
  map.attributionControl.setPrefix('');
  try { maplibregl.setRTLTextPlugin('vendor/mapbox-gl-rtl-text.js', true) } catch { }
  setLayer(store.get('bike.layer', 'cyclosm'));
    history.replaceState({ s: 'home' }, '');
  renderHome();
  try {
    const data = await (await fetch('data/routes.json')).json();
    lib = data.map(d => {
      const pts = unflat(d.p), r = analyze(pts);
      return { id: d.id, name: d.n, km: +(r.length / 1000).toFixed(1), gain: Math.round(r.gain), region: d.reg, src: d.src, closed: d.closed, r, generic: new RegExp('^' + d.reg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\d+$').test(d.n) };
    });
  } catch (e) { toast('לא הצלחתי לטעון את המסלולים. צריך אינטרנט בפתיחה הראשונה.', 6000) }
  $('loading').hidden = true;
  if (G.ENABLED && G.isJoined()) addGroupToLib().then(() => groupSync(true));

  $('btnBuild').onclick = () => { nav('builder'); buildForm() };
  $('btnFree').onclick = () => { cur = null; nav('mapScreen'); drawRoute(null); drawPark(null); drawPois(false); renderMapUi(); { const c = me || home(); if (c) map.setView([c.lat, c.lon], 14, { animate: false }) } startWatch(); wake(); locate(p => p && enterMode(0), true); toast('מצב מפה. כדי להקליט רכיבה: "● הקלט" בכלים שבצד ימין') };
  $('btnRoutes').onclick = () => openList('routes');
  $('btnRides').onclick = () => { nav('ridesScreen'); renderRides() };
  $('btnGroup').onclick = () => groupDialog();
  $('btnGroup').hidden = !G.ENABLED;
  $('btnSettings').onclick = () => { nav('settings'); renderSettings() };
  $('resumeBar').onclick = () => { nav('mapScreen'); renderMapUi(); enterMode(view.mode) };
  $('mapLine').onclick = layersDialog;
  $('gpxFile').onchange = e => { const f = [...e.target.files]; e.target.value = ''; if (f.length) loadFiles(f) };
  $('search').oninput = () => { listShown = 80; renderList() };
  $('routeList').onclick = listClick;
  $('ridesList').onclick = rideClick;
  $('form').onclick = formClick; $('form').oninput = formInput;
  $('results').onclick = resultsClick;
  $('toolsTab').onclick = () => { $('tools').hidden = !$('tools').hidden; $('setTools').hidden = true };
  $('setTab').onclick = () => { $('setTools').hidden = !$('setTools').hidden; $('tools').hidden = true };
  $('mapWrap').addEventListener('click', () => { $('tools').hidden = true; $('setTools').hidden = true }, true);
  $('mapWrap').addEventListener('touchmove', () => { if (view.ride || view.far) userMoved() }, { capture: true, passive: true });
  $('mapWrap').addEventListener('mousedown', () => { if (view.ride) userMoved() }, true);
  map.on('dragstart', userMoved);
  $('modeBtn').onclick = () => { if (!view.ride && !view.far) enterMode(view.mode); else enterMode((view.mode + 1) % 3) };
  $('sendBtn').onclick = () => { if (cur) { sendToGroup(cur.name, cur.r.pts, cur.park); cur.send = false; renderMapUi() } };
  $('dataPanel').onclick = () => { $('grid').hidden = !$('grid').hidden; updateData() };
  $('mapBack').onclick = async () => { if (ride.rec) { await finishDialog(); if (ride.rec) return } history.back() };
  $('pickOk').onclick = () => { const c = map.getCenter(); pick.pending = { lat: c.lat, lon: c.lng }; history.back() };
  $('pickCancel').onclick = () => { pick.pending = null; history.back() };
  setInterval(updateData, 5000);

  // a deep link to one route: #r-<id>
  const m = location.hash.match(/^#r-(\w+)$/);
  if (m) { const lr = lib.find(l => l.id === m[1]); if (lr) openLib(lr) }
  // a ride that was cut off (page closed) can go on or be saved
  const rec = store.get('bike.rec', null);
  if (rec?.pts?.length > 1) {
    const { i } = await dialog('יש רכיבה שלא נשמרה', `${rec.name}, ${km1(analyze(rec.pts).length)} ק"מ`, [{ t: 'להמשיך להקליט', cls: 'primary' }, { t: 'לשמור עכשיו' }, { t: 'למחוק', cls: 'danger' }]);
    if (i === 0 || i === 1) {
      ride.rec = rec; ride.track = L.polyline(rec.pts.map(p => [p.lat, p.lon]), { color: '#6d4c41', weight: 4, dashArray: '6 6' }).addTo(map);
      ride.rec.paused = false; cur = null; nav('mapScreen'); renderMapUi(); startWatch(); wake(); enterMode(0);
      if (i === 1) finishDialog();
    } else localStorage.removeItem('bike.rec');
  }
  locate(null, true);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
}
init();
