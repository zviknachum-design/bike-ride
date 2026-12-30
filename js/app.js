import { dist, analyze, difficulty, driveMin, colorRuns, gradeRuns, gradeColor, fmtKm, toGpx, parseGpx, Dem } from './geo.js';
import { candidates, label, SRC_HE } from './builder.js';
import * as G from './shared.js';
SRC_HE.shared = 'הקבוצה';
SRC_HE.rochvim = 'רוכבים קבוע';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SRC_COLOR = { shared: '#00897b', rochvim: '#6a1b9a', mine: '#e4572e', kkl: '#2e7d32', osm: '#1565c0', imported: '#8e24aa', built: '#8e24aa', ride: '#6d4c41' };
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d } catch { return d } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true } catch { toast('אין מקום לשמור בטלפון'); return false } }
};
const flat = pts => pts.flatMap(p => [+p.lat.toFixed(5), +p.lon.toFixed(5), Math.round(p.ele ?? 0)]);
const unflat = a => { const o = []; for (let i = 0; i < a.length; i += 3) o.push({ lat: a[i], lon: a[i + 1], ele: a[i + 2] }); return o };

let lib = [], me = null, meMarker = null, map, baseLayer, routeLayer = null, allLayer = null, pickHandler = null;
let current = null;           // route on screen: {name, sub, r, src, closed, startNote}
let query = { from: 'here', type: '', diff: '', kinds: new Set() }, variant = 0, worker = null, shown = new Set();
let dem = null;

function toast(t, ms = 2600) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, ms) }

function dialog(title, text, buttons, input) {
  return new Promise(res => {
    $('dlgTitle').textContent = title; $('dlgText').textContent = text || '';
    const inp = $('dlgInput'); inp.hidden = input == null; if (input != null) inp.value = input;
    $('dlgBtns').innerHTML = buttons.map((b, i) => `<button data-i="${i}" class="${b.cls || 'ghost'}">${esc(b.t)}</button>`).join('');
    $('dialog').hidden = false;
    $('dlgBtns').onclick = e => { const i = e.target.dataset.i; if (i == null) return; $('dialog').hidden = true; res({ i: +i, value: inp.value }) };
  });
}

// ---------- map ----------
const LAYERS = {
  cyclosm: () => L.tileLayer('https://{s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png', { maxZoom: 20, subdomains: 'abc', attribution: '© OpenStreetMap contributors · CyclOSM · OSM France' }),
  topo: () => L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', { maxZoom: 17, subdomains: 'abc', attribution: '© OpenStreetMap contributors · SRTM · © OpenTopoMap (CC-BY-SA)' }),
  osm: () => L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, attribution: '© OpenStreetMap contributors' })
};
function setLayer(name) {
  if (baseLayer) map.removeLayer(baseLayer);
  baseLayer = (LAYERS[name] || LAYERS.cyclosm)().addTo(map);
  store.set('bike.layer', name);
  document.querySelectorAll('#layerMenu [data-layer]').forEach(b => b.classList.toggle('on', b.dataset.layer === name));
}

function setSheet(state) {
  const h = { min: '118px', half: '42vh', full: '88vh' }[state];
  document.documentElement.style.setProperty('--sheet-h', h);
  $('sheet').dataset.state = state;
  setTimeout(() => map.invalidateSize(), 220);
}

function locate(cb, quiet) {
  if (!navigator.geolocation) { if (!quiet) toast('הטלפון לא נותן מיקום לדף הזה'); return }
  navigator.geolocation.getCurrentPosition(p => {
    me = { lat: p.coords.latitude, lon: p.coords.longitude };
    showMe(me);
    cb && cb(me);
  }, err => { if (!quiet) toast(err.code === 1 ? 'צריך לאשר לספארי גישה למיקום (הגדרות > פרטיות > שירותי מיקום)' : 'לא הצלחתי לקבל מיקום') }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 30000 });
}
function showMe(p) {
  if (!meMarker) meMarker = L.marker([p.lat, p.lon], { icon: L.divIcon({ className: '', html: '<div class="me"></div>', iconSize: [20, 20], iconAnchor: [10, 10] }), zIndexOffset: 1000 }).addTo(map);
  else meMarker.setLatLng([p.lat, p.lon]);
}

function drawRoute(r, fit = true) {
  if (routeLayer) map.removeLayer(routeLayer);
  const g = L.featureGroup();
  const ll = r.pts.map(p => [p.lat, p.lon]);
  L.polyline(ll, { color: '#ffffff', weight: 9, opacity: 0.9, interactive: false }).addTo(g);
  for (const run of colorRuns(r)) L.polyline(ll.slice(run.from, run.to + 1), { color: run.color, weight: 5, opacity: 1, interactive: false }).addTo(g);
  const pin = (p, c) => L.marker(p, { icon: L.divIcon({ className: '', html: `<div class="pin" style="background:${c}"></div>`, iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(g);
  if (!r.loop) pin(ll[ll.length - 1], '#c62828');
  pin(ll[0], '#2e7d32');
  // small arrows for the direction, every ~2 km
  for (let i = 1, next = 1500; i < r.pts.length; i++) if (r.cum[i] >= next) {
    next += 2000;
    const a = r.pts[i - 1], b = r.pts[i];
    const ang = Math.atan2(b.lon - a.lon, b.lat - a.lat) * 180 / Math.PI;
    L.marker([b.lat, b.lon], { interactive: false, icon: L.divIcon({ className: '', html: `<div style="transform:rotate(${ang}deg);color:#fff;font-size:14px;text-shadow:0 0 3px #000;line-height:14px">▲</div>`, iconSize: [14, 14], iconAnchor: [7, 7] }) }).addTo(g);
  }
  routeLayer = g.addTo(map);
  if (fit) map.fitBounds(L.latLngBounds(ll), { paddingTopLeft: [20, 20], paddingBottomRight: [20, 20] });
}

function drawAll(on) {
  if (allLayer) { map.removeLayer(allLayer); allLayer = null }
  if (!on) return;
  const g = L.featureGroup();
  for (const lr of lib) {
    const ll = []; for (let i = 0; i < lr.r.pts.length; i += 6) ll.push([lr.r.pts[i].lat, lr.r.pts[i].lon]);
    L.polyline(ll, { color: SRC_COLOR[lr.src], weight: 3, opacity: lr.closed ? 0.35 : 0.75 }).on('click', () => openLib(lr)).addTo(g);
  }
  allLayer = g.addTo(map);
}

// ---------- sheet tabs ----------
function showTab(name) {
  for (const t of ['routes', 'build', 'mine']) { $('tab-' + t).hidden = t !== name; document.querySelector(`#tabs [data-tab=${t}]`).classList.toggle('on', t === name) }
  $('detail').hidden = true;
  if (name === 'mine') renderMine();
  showTab.last = name;
}

// ---------- route list ----------
function renderList() {
  const s = $('search').value.trim(), reg = $('regionFilter').value;
  let items = lib.filter(lr => (!reg || lr.region === reg) && (!s || lr.name.includes(s) || lr.region.includes(s)));
  if (me) items = items.map(lr => ({ lr, d: dist(me.lat, me.lon, lr.r.pts[0].lat, lr.r.pts[0].lon) })).sort((a, b) => a.d - b.d).map(x => x.lr);
  $('routesNote').textContent = `${items.length} מסלולים${me ? ', הקרובים אליך קודם' : ''}`;
  $('routeList').innerHTML = items.map(lr => {
    const d = me ? ` · ${driveMin(me.lat, me.lon, lr.r.pts[0].lat, lr.r.pts[0].lon)} דק' נסיעה` : '';
    return `<li data-id="${esc(lr.id)}"><span class="dot" style="background:${SRC_COLOR[lr.src]}"></span><span class="t"><b>${esc(lr.name)}</b><small>${esc(lr.region)} · ${esc(SRC_HE[lr.src])} · ${lr.r.loop ? 'מעגלי' : 'בכיוון אחד'}${lr.closed ? ' · סגור' : ''}${d}</small></span><span class="km">${lr.km} ק"מ<br><small>${lr.gain} מ'</small></span></li>`;
  }).join('');
}

function openLib(lr) {
  openRoute({ name: lr.name, sub: `${lr.region} · ${SRC_HE[lr.src]}`, r: lr.r, src: lr.src, closed: lr.closed, id: lr.id, gid: lr.gid, byUid: lr.byUid });
  history.replaceState(null, '', '#r-' + lr.id);
}

// ---------- route detail ----------
function openRoute(item) {
  current = item;
  drawRoute(item.r);
  $('tab-routes').hidden = $('tab-build').hidden = $('tab-mine').hidden = true;
  $('detail').hidden = false;
  $('dName').textContent = item.name;
  $('dSub').textContent = item.sub || '';
  $('dClosed').hidden = !item.closed; $('dClosed').textContent = item.closed ? 'סגור: ' + item.closed : '';
  const km = item.r.length / 1000;
  $('dFacts').innerHTML = [[km.toFixed(1), 'ק"מ'], [Math.round(item.r.gain), "מ' טיפוס"], [Math.round(item.r.loss), "מ' ירידה"], [difficulty(km, item.r.gain), 'רמת קושי']]
    .map(([v, t]) => `<div><b>${esc(v)}</b><span>${esc(t)}</span></div>`).join('');
  const s = item.r.pts[0];
  $('dWaze').href = `https://waze.com/ul?ll=${s.lat.toFixed(6)},${s.lon.toFixed(6)}&navigate=yes`;
  $('dSave').hidden = item.saved === true;
  renderGroupBtns();
  setSheet('half');
  requestAnimationFrame(() => drawProfile($('dProfile'), item.r));
}

function drawProfile(cv, r) {
  const w = cv.clientWidth, h = cv.clientHeight, dpr = devicePixelRatio || 1;
  cv.width = w * dpr; cv.height = h * dpr;
  const c = cv.getContext('2d'); c.scale(dpr, dpr); c.clearRect(0, 0, w, h);
  const e = r.pts.map(p => p.ele ?? 0), lo = Math.min(...e), hi = Math.max(...e), span = Math.max(30, hi - lo);
  const X = d => 34 + (w - 40) * d / (r.length || 1), Y = v => h - 16 - (h - 26) * (v - lo) / span;
  for (const g of gradeRuns(r)) {
    c.fillStyle = gradeColor(g.grade); c.beginPath(); c.moveTo(X(r.cum[g.from]), h - 16);
    for (let i = g.from; i <= g.to; i++) c.lineTo(X(r.cum[i]), Y(e[i]));
    c.lineTo(X(r.cum[g.to]), h - 16); c.closePath(); c.fill();
  }
  c.fillStyle = getComputedStyle(document.body).color; c.font = '11px sans-serif'; c.textAlign = 'left';
  c.fillText(Math.round(hi) + "מ'", 2, 12); c.fillText(Math.round(lo) + "מ'", 2, h - 18);
  c.textAlign = 'center'; c.fillText('0', X(0), h - 3); c.fillText(fmtKm(r.length) + ' ק"מ', X(r.length) - 18, h - 3);
  if (r.length > 10000) c.fillText(fmtKm(r.length / 2), X(r.length / 2), h - 3);
}

function downloadGpx(name, pts) {
  const file = new File([toGpx(name, pts)], name.replace(/[\\/:*?"<>|]/g, '_') + '.gpx', { type: 'application/gpx+xml' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { navigator.share({ files: [file], title: name }).catch(() => { }); return }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---------- builder ----------
function setSeg(id, attr, cb) {
  $(id).addEventListener('click', e => {
    const b = e.target.closest('button'); if (!b) return;
    if ($(id).classList.contains('multi')) { b.classList.toggle('on') }
    else { $(id).querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b)) }
    cb(b.dataset[attr], b);
  });
}

function origin() {
  if (query.from === 'region') return null;
  return query.from === 'pick' ? query.pick : me;
}

function readQuery() {
  let minKm = +$('bMin').value || 5, maxKm = +$('bMax').value || minKm + 10;
  if (maxKm < minKm) [minKm, maxKm] = [maxKm, minKm];
  const g = +$('bGain').value;
  const o = origin();
  return {
    lat: o?.lat ?? null, lon: o?.lon ?? null, maxDrive: +$('bDrive').value, region: query.from === 'region' ? $('bRegion').value : null,
    minKm, maxKm, type: query.type, diff: query.diff, minGain: 0, maxGain: g >= 1600 ? null : g
  };
}

function sugCard(s, slot) {
  const tag = { asis: 'מסלול מוכן', changed: 'מסלול מוכן עם שינוי קל', map: 'מסלול מעגלי חדש משבילי המפה' }[s.kind];
  const facts = `${s.km.toFixed(1)} ק"מ · ${s.gain} מ' טיפוס · ${s.diff} · ${s.type}${s.drive != null ? ` · ${s.drive} דק' נסיעה` : ''}`;
  const bar = s.byKind ? `<div class="bar">${s.byKind.map((m, i) => m > 0 ? `<i style="width:${(m / s.km / 10).toFixed(1)}%;background:${['#a0522d', '#d4a35c', '#7cb342', '#9e9e9e'][i]}" title="${esc(s.kinds[i])}"></i>` : '').join('')}</div><p>${s.byKind.map((m, i) => m > 0 ? `${esc(s.kinds[i])} ${Math.round(m / s.km / 10)}%` : '').filter(Boolean).join(' · ')}</p>` : '';
  return `<div class="sug" data-slot="${slot}"><span class="tag ${s.kind === 'map' ? 'k3' : ''}">${slot + 1}. ${tag}</span><h4>${esc(s.title)}</h4><p>${esc(facts)}</p><p>${esc(s.parts)}</p>${s.outOfRange ? '<p>קצת מחוץ לטווח שביקשת, זה הכי קרוב שמצאתי.</p>' : ''}${bar}<div class="acts"><button class="ghost" data-act="show">להציג</button><button class="primary" data-act="ride">לרכוב</button><a class="btn ghost" target="_blank" rel="noopener" href="https://waze.com/ul?ll=${s.r.pts[0].lat.toFixed(6)},${s.r.pts[0].lon.toFixed(6)}&navigate=yes">Waze</a></div></div>`;
}

let sugs = [];
function renderSugs() { $('suggestions').innerHTML = sugs.map((s, i) => s.pending ? `<div class="sug"><span class="tag k3">${i + 1}. מסלול מעגלי חדש משבילי המפה</span><p id="mapProgress">${esc(s.pending)}</p></div>` : s.none ? `<div class="sug"><span class="tag">${i + 1}</span><p>${esc(s.none)}</p></div>` : sugCard(s, i)).join('') }

function sugItem(s) { return { name: s.title, sub: s.parts, r: s.r, src: 'built' } }

async function suggest(again) {
  variant = again ? variant + 1 : 0;
  const q = readQuery();
  if (query.from === 'here' && !me) { locate(() => suggest(again)); $('buildMsg').textContent = 'מחכה למיקום…'; return }
  if (query.from === 'pick' && !query.pick) { toast('קודם בוחרים נקודה במפה'); return }
  $('buildMsg').textContent = '';
  if (!again) shown = new Set();
  // "something else" skips what was already offered, while anything is left
  const all0 = candidates(lib, q, variant), all = all0.filter(s => !shown.has(s.kind + s.base + s.title));
  const first = all.find(s => s.kind === 'asis') || all0.find(s => s.kind === 'asis');
  const second = all.find(s => s.kind === 'changed' && s.base !== first?.base) || all0.find(s => s.kind === 'changed' && s.base !== first?.base);
  for (const s of [first, second]) if (s) shown.add(s.kind + s.base + s.title);
  sugs = [first || { none: 'אין מסלול מוכן שמתאים למה שביקשת. אפשר להרחיב את הטווח או את זמן הנסיעה.' }, second || { none: 'לא מצאתי מסלול מוכן לשנות כך שיתאים.' }, { pending: 'טוען שבילים מהמפה…' }];
  renderSugs();
  $('btnOther').hidden = false;
  if (routeLayer && first) drawRoute(first.r);
  // 3: a new loop over map trails, from the start point (or, by region, from a known start there)
  let o = origin();
  if (!o) {
    const inReg = lib.filter(lr => !lr.closed && lr.region === q.region);
    const pick = inReg[(variant * 3) % Math.max(1, inReg.length)];
    o = pick ? { lat: pick.r.pts[0].lat, lon: pick.r.pts[0].lon } : null;
  }
  if (!o) { sugs[2] = { none: 'צריך נקודת התחלה בשביל מסלול מעגלי מהמפה.' }; renderSugs(); return }
  const known = [];
  for (const lr of lib) {
    const p0 = lr.r.pts[0];
    if (dist(o.lat, o.lon, p0.lat, p0.lon) > 40000) continue;
    for (let i = 0; i < lr.r.pts.length; i += 2) known.push(lr.r.pts[i].lat, lr.r.pts[i].lon);
  }
  if (worker) worker.terminate();
  worker = new Worker(new URL('./trails-worker.js', import.meta.url), { type: 'module' });
  const myVariant = variant;
  worker.onmessage = ev => {
    const m = ev.data;
    if (myVariant !== variant) return;
    if (m.progress) { const el = $('mapProgress'); if (el) el.textContent = m.progress + (m.of ? ` (${m.done}/${m.of})` : '') + '…'; return }
    if (m.error) { sugs[2] = { none: m.error }; renderSugs(); return }
    const cands = m.loops.map(l => {
      const r = analyze(l.pts), km = r.length / 1000;
      const gOff = q.maxGain != null && r.gain > q.maxGain ? r.gain - q.maxGain : 0;
      return { l, r, km, gOff, score: l.score + gOff / 40 };
    }).filter(c => !q.diff || difficulty(c.km, c.r.gain) === q.diff).sort((a, b) => a.score - b.score);
    // up to three loops that fit the km range and the climb limit; when none fits, the closest one
    const fit = cands.filter(c => c.gOff === 0 && c.km >= q.minKm && c.km <= q.maxKm).slice(0, 3);
    const pick = fit.length ? fit : cands.slice(0, 1);
    if (!pick.length) { sugs[2] = { none: 'לא מצאתי מסלול מעגלי משבילי המפה בטווח הזה. אפשר לשנות את הק"מ.' }; renderSugs(); return }
    sugs.length = 2;
    pick.forEach((c, k) => {
      const drive = q.lat != null ? driveMin(q.lat, q.lon, c.r.pts[0].lat, c.r.pts[0].lon) : null;
      const knownPct = Math.round(c.l.known * 100);
      sugs.push({
        kind: 'map', title: pick.length > 1 ? `מסלול מעגלי משבילי המפה ${k + 1}` : 'מסלול מעגלי משבילי המפה',
        parts: knownPct > 0 ? `${knownPct}% על קטעים של מסלולים מוכרים, השאר שבילים מהמפה` : 'כולו משבילים מהמפה',
        r: c.r, km: c.km, gain: Math.round(c.r.gain), diff: difficulty(c.km, c.r.gain), type: 'מעגלי', drive, byKind: c.l.byKind, kinds: m.kinds,
        outOfRange: !fit.length
      });
    });
    renderSugs();
  };
  worker.postMessage({ lat: o.lat, lon: o.lon, minM: q.minKm * 1000, maxM: q.maxKm * 1000, minGain: 0, maxGain: q.maxGain, variant, known, prefer: [...query.kinds].map(Number) });
}

// ---------- mine ----------
function renderMine() {
  const saved = store.get('bike.saved', []), rides = store.get('bike.rides', []);
  $('savedList').innerHTML = saved.length ? saved.map((s, i) => `<li data-saved="${i}"><span class="dot" style="background:${SRC_COLOR[s.src] || '#8e24aa'}"></span><span class="t"><b>${esc(s.name)}</b><small>${esc(s.sub || '')}</small></span><span class="km">${s.km} ק"מ</span><button class="x" data-del-saved="${i}" aria-label="מחיקה">✕</button></li>`).join('') : '<li class="muted">עוד לא שמרת מסלולים.</li>';
  $('ridesList').innerHTML = rides.length ? rides.map((s, i) => `<li data-ride="${i}"><span class="dot" style="background:${SRC_COLOR.ride}"></span><span class="t"><b>${esc(s.name)}</b><small>${new Date(s.t).toLocaleDateString('he-IL')}</small></span><span class="km">${s.km} ק"מ</span><button class="x" data-del-ride="${i}" aria-label="מחיקה">✕</button></li>`).join('') : '<li class="muted">עוד אין רכיבות מוקלטות.</li>';
}

function saveRoute(item) {
  const saved = store.get('bike.saved', []);
  saved.unshift({ name: item.name, sub: item.sub, src: item.src === 'imported' ? 'imported' : 'built', km: +(item.r.length / 1000).toFixed(1), p: flat(item.r.pts) });
  if (store.set('bike.saved', saved)) toast('נשמר אצלך בטלפון');
}

// ---------- ride ----------
const ride = { on: false, watch: null, route: null, prog: 0, rec: [], follow: true, off: 0, lock: null, audio: null, climb: 0, lastEle: null };

function beep() {
  try {
    const a = ride.audio; if (!a) return;
    for (let k = 0; k < 3; k++) { const o = a.createOscillator(), g = a.createGain(); o.frequency.value = 880; o.connect(g); g.connect(a.destination); g.gain.value = 0.25; o.start(a.currentTime + k * 0.3); o.stop(a.currentTime + k * 0.3 + 0.18) }
  } catch { }
}
async function wake() { try { ride.lock = await navigator.wakeLock?.request('screen') } catch { } }
document.addEventListener('visibilitychange', () => { if (ride.on && document.visibilityState === 'visible') wake() });

async function loadDem() {
  if (dem) return dem;
  try { dem = new Dem(await (await fetch('data/israel.dem')).arrayBuffer()) } catch { }
  return dem;
}

function startRide(item) {
  try { ride.audio = new (window.AudioContext || window.webkitAudioContext)(); ride.audio.resume() } catch { }
  Object.assign(ride, { on: true, route: item ? item.r : null, name: item ? item.name : 'רכיבה חופשית', prog: 0, rec: store.get('bike.rec', null)?.pts || [], follow: true, off: 0, climb: 0, lastEle: null });
  store.set('bike.rec', { name: ride.name, pts: ride.rec });
  document.body.classList.add('riding');
  $('ridePanel').hidden = false;
  if (item) drawRoute(item.r, false); else if (routeLayer) { map.removeLayer(routeLayer); routeLayer = null }
  ride.track = L.polyline(ride.rec.map(p => [p.lat, p.lon]), { color: '#6d4c41', weight: 4, dashArray: '6 6' }).addTo(map);
  $('rLeft').textContent = item ? fmtKm(item.r.length) : '–';
  $('rClimbLeft').textContent = item ? Math.round(item.r.gain) : '–';
  wake(); loadDem();
  setTimeout(() => map.invalidateSize(), 50);
  ride.watch = navigator.geolocation.watchPosition(onFix, () => { $('rideNow').textContent = 'אין קליטת GPS כרגע' }, { enableHighAccuracy: true, maximumAge: 0, timeout: 30000 });
}

function nearestOnRoute(r, p, from, to) {
  let best = { d: Infinity, i: from, along: r.cum[from] };
  for (let i = Math.max(0, from); i < Math.min(r.pts.length - 1, to); i++) {
    const a = r.pts[i], b = r.pts[i + 1];
    const kx = Math.cos(p.lat * Math.PI / 180) * 111320, ky = 110540;
    const ax = (a.lon - p.lon) * kx, ay = (a.lat - p.lat) * ky, bx = (b.lon - p.lon) * kx, by = (b.lat - p.lat) * ky;
    const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2)) : 0;
    const d = Math.hypot(ax + t * dx, ay + t * dy);
    if (d < best.d) best = { d, i, along: r.cum[i] + (r.cum[i + 1] - r.cum[i]) * t };
  }
  return best;
}

function onFix(pos) {
  const p = { lat: pos.coords.latitude, lon: pos.coords.longitude, t: Date.now() };
  if (pos.coords.accuracy > 60) { $('rideNow').textContent = 'קליטת GPS חלשה…' }
  showMe(p); me = p;
  if (dem) p.ele = dem.ele(p.lat, p.lon); else if (pos.coords.altitude != null) p.ele = pos.coords.altitude;
  const last = ride.rec[ride.rec.length - 1];
  if (!last || dist(last.lat, last.lon, p.lat, p.lon) >= 8) {
    ride.rec.push(p); ride.track.addLatLng([p.lat, p.lon]);
    if (p.ele != null) { if (ride.lastEle == null) ride.lastEle = p.ele; else if (p.ele - ride.lastEle >= 3) { ride.climb += p.ele - ride.lastEle; ride.lastEle = p.ele } else if (ride.lastEle - p.ele >= 3) ride.lastEle = p.ele }
    if (!ride.saveT || Date.now() - ride.saveT > 10000) { ride.saveT = Date.now(); store.set('bike.rec', { name: ride.name, pts: ride.rec }) }
  }
  if (ride.follow) map.setView([p.lat, p.lon], Math.max(map.getZoom(), 15), { animate: true });
  const r = ride.route;
  if (!r) {
    let m = 0; for (let i = 1; i < ride.rec.length; i++) m += dist(ride.rec[i - 1].lat, ride.rec[i - 1].lon, ride.rec[i].lat, ride.rec[i].lon);
    $('rDone').textContent = fmtKm(m); $('rClimbDone').textContent = Math.round(ride.climb);
    if (pos.coords.accuracy <= 60) $('rideNow').textContent = '';
    return;
  }
  // progress along the route: look ahead from where we were, else search the whole route
  let n = nearestOnRoute(r, p, ride.prog - 20, ride.prog + 400);
  if (n.d > 80) { const g = nearestOnRoute(r, p, 0, r.pts.length); if (g.d < n.d - 20) n = g }
  if (n.d < 80) ride.prog = n.i;
  const done = n.d < 80 ? n.along : r.cum[ride.prog];
  $('rDone').textContent = fmtKm(done); $('rLeft').textContent = fmtKm(Math.max(0, r.length - done));
  const gd = r.gainAt[ride.prog]; $('rClimbDone').textContent = Math.round(gd); $('rClimbLeft').textContent = Math.round(r.gain - gd);
  if (n.d > 60) { ride.off++; if (ride.off === 3) beep() } else ride.off = 0;
  $('offRoute').hidden = ride.off < 3;
  if (ride.off >= 3) $('offRoute').textContent = `יצאת מהמסלול, ${Math.round(n.d)} מ' ממנו`;
  if (pos.coords.accuracy <= 60) $('rideNow').textContent = lookAhead(r, ride.prog);
}

function lookAhead(r, i) {
  const runs = gradeRuns(r);
  let k = runs.findIndex(s => s.to > i); if (k < 0) return 'הגעת לסוף המסלול';
  const cls = g => g >= 0.03 ? 1 : g <= -0.03 ? -1 : 0;
  const c = cls(runs[k].grade); let j = k;
  while (j + 1 < runs.length && cls(runs[j + 1].grade) === c) j++;
  const len = r.cum[runs[j].to] - r.cum[i], dh = (r.pts[runs[j].to].ele ?? 0) - (r.pts[i].ele ?? 0);
  const word = c > 0 ? 'עלייה' : c < 0 ? 'ירידה' : 'מישור';
  let txt = `עכשיו ${word} עוד ${fmtKm(len)} ק"מ${c !== 0 && len > 0 ? `, ${Math.abs(dh / len * 100).toFixed(0)}% בממוצע` : ''}`;
  const nx = runs.slice(j + 1).findIndex(s => s.grade >= 0.04);
  if (c <= 0 && nx >= 0) { const s = runs[j + 1 + nx]; txt += ` · העלייה הבאה בעוד ${fmtKm(r.cum[s.from] - r.cum[i])} ק"מ` }
  return txt;
}

async function stopRide() {
  const { i } = await dialog('סיימתם?', 'לשמור את הרכיבה?', [{ t: 'לשמור', cls: 'primary' }, { t: 'להמשיך לרכוב' }, { t: 'למחוק', cls: 'danger' }]);
  if (i === 1) return;
  navigator.geolocation.clearWatch(ride.watch); ride.on = false;
  try { await ride.lock?.release() } catch { }
  if (i === 0 && ride.rec.length > 1) {
    const r = analyze(ride.rec);
    const { value } = await dialog('שם לרכיבה', '', [{ t: 'שמירה', cls: 'primary' }], `${ride.name} ${new Date().toLocaleDateString('he-IL')}`);
    const rides = store.get('bike.rides', []);
    rides.unshift({ name: value || ride.name, t: Date.now(), km: +(r.length / 1000).toFixed(1), p: flat(ride.rec) });
    store.set('bike.rides', rides); toast('הרכיבה נשמרה. אפשר להוריד אותה כ-GPX מהלשונית "שלי"');
  }
  localStorage.removeItem('bike.rec');
  map.removeLayer(ride.track);
  document.body.classList.remove('riding'); $('ridePanel').hidden = true; $('offRoute').hidden = true;
  setTimeout(() => map.invalidateSize(), 50);
}

// ---------- the group's shared routes (Firebase; off until the server values are in shared.js) ----------
async function addGroupToLib() {
  if (!G.ENABLED || !G.isJoined()) return;
  const gr = await G.routes(), pk = await G.packRoutes();
  const reg = r => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  lib = lib.filter(l => l.src !== 'shared' && l.src !== 'rochvim').concat(pk.map(p => ({ id: 'p_' + p.id, name: p.name, km: p.km, gain: p.gain,
    region: p.region, src: 'rochvim', r: analyze(p.pts.map(q => ({ lat: q[0], lon: q[1], ele: q[2] }))),
    generic: new RegExp('^' + reg(p.region) + ' \\d+$').test(p.name) }))).concat(gr.map(g => ({ id: 'g_' + g.id, gid: g.id, byUid: g.byUid, name: g.name, km: g.km, gain: g.gain,
    region: 'הקבוצה · ' + (g.by || ''), src: 'shared', r: analyze(g.pts.map(p => ({ lat: p[0], lon: p[1], ele: p[2] }))), generic: false })));
  renderList();
}
async function groupSync(quiet) {
  try { const n = await G.sync(); const p = await G.syncPack().catch(() => 0); await addGroupToLib(); if (!quiet) toast(`עודכנו ${n} מסלולים של הקבוצה` + (p ? `, ונוספו ${p} מסלולים של רוכבים קבוע` : '')) }
  catch (e) { if (!quiet) toast(e.message || 'אין חיבור לשרת') }
}
async function groupDialog() {
  if (!G.isJoined()) {
    const a = await dialog('הצטרפות לקבוצה', 'השם שלך, כפי שיופיע ליד מסלולים שתעלה', [{ t: 'המשך', cls: 'primary' }, { t: 'ביטול' }], '');
    if (a.i !== 0 || !a.value.trim()) return;
    const b = await dialog('הצטרפות לקבוצה', 'קוד הקבוצה', [{ t: 'הצטרף', cls: 'primary' }, { t: 'ביטול' }], '');
    if (b.i !== 0 || !b.value.trim()) return;
    try {
      if (!await G.join(a.value, b.value)) { toast('הקוד לא נכון'); return }
      await groupSync(true); toast('הצטרפת לקבוצה'); renderGroupBtns();
    } catch (e) { toast(e.message || 'אין חיבור לשרת') }
    return;
  }
  const wait = await G.pending(), n = lib.filter(l => l.src === 'shared').length;
  const { i } = await dialog('הקבוצה', `את/ה בקבוצה בשם ${G.myName()}. ${n} מסלולים של הקבוצה ברשימה.${wait ? ` ${wait} מסלולים מחכים לעלות.` : ''}`, [{ t: 'סנכרן עכשיו', cls: 'primary' }, { t: 'סגור' }]);
  if (i === 0) groupSync(false);
}
function renderGroupBtns() {
  $('btnGroup').hidden = !G.ENABLED;
  const c = current, joined = G.ENABLED && G.isJoined();
  $('dShare').hidden = !(joined && c && G.canShare(c));
  $('dGroupEdit').hidden = !(joined && c && c.src === 'shared');
}
async function shareCurrent() {
  const c = current; if (!c) return;
  const pts = c.r.pts.map(p => [p.lat, p.lon, p.ele ?? 0]);
  const dup = await G.duplicateOf(pts);
  if (dup) { const { i } = await dialog('כבר יש בקבוצה מסלול כזה', `"${dup}" עובר כמעט באותה דרך. לשתף בכל זאת?`, [{ t: 'לשתף', cls: 'primary' }, { t: 'ביטול' }]); if (i !== 0) return }
  try { await G.upload(c.name, pts, c.r.length / 1000, c.r.gain); toast(await G.pending() ? 'יעלה לקבוצה כשיהיה חיבור' : 'שותף עם הקבוצה'); groupSync(true) }
  catch (e) { toast(e.message || 'לא הצלחתי לשתף') }
}
async function editGroupRoute() {
  const c = current; if (!c || c.src !== 'shared') return;
  const mine = c.byUid === G.myUid();
  const { i, value } = await dialog(c.name, mine ? 'שם חדש לכולם, או מחיקה מהקבוצה' : 'רק מנהל הקבוצה יכול למחוק מסלול של חבר אחר',
    mine ? [{ t: 'שמור שם', cls: 'primary' }, { t: 'מחק לכולם', cls: 'danger' }, { t: 'ביטול' }] : [{ t: 'מחק לכולם', cls: 'danger' }, { t: 'ביטול' }], mine ? c.name : undefined);
  try {
    if (mine && i === 0 && value.trim()) { await G.rename(c.gid, value); toast('השם עודכן') }
    else if ((mine && i === 1) || (!mine && i === 0)) { await G.remove(c.gid); toast('נמחק מהקבוצה'); showTab('routes') }
    else return;
    await addGroupToLib();
  } catch (e) { toast(e.message || 'לא הצלחתי') }
}

// ---------- start ----------
async function init() {
  map = L.map('map', { zoomControl: false, attributionControl: true }).setView([31.75, 35.0], 8);
  map.attributionControl.setPrefix('');
  setLayer(store.get('bike.layer', 'cyclosm'));
  setSheet('half');
  map.on('dragstart', () => { if (ride.on) ride.follow = false });

  try {
    const data = await (await fetch('data/routes.json')).json();
    lib = data.map(d => {
      const pts = unflat(d.p), r = analyze(pts);
      return { id: d.id, name: d.n, km: +(r.length / 1000).toFixed(1), gain: Math.round(r.gain), region: d.reg, src: d.src, closed: d.closed, r, generic: new RegExp('^' + d.reg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\d+$').test(d.n) };
    });
  } catch (e) { toast('לא הצלחתי לטעון את המסלולים. צריך אינטרנט בפתיחה הראשונה.', 6000) }
  $('loading').hidden = true;
  const regions = [...new Set(lib.map(l => l.region))].sort();
  $('regionFilter').innerHTML += regions.map(r => `<option>${esc(r)}</option>`).join('');
  $('bRegion').innerHTML = regions.map(r => `<option>${esc(r)}</option>`).join('');
  renderList();
  renderGroupBtns();
  if (G.ENABLED && G.isJoined()) addGroupToLib().then(() => groupSync(true));
  $('btnGroup').onclick = groupDialog;
  $('dShare').onclick = shareCurrent;
  $('dGroupEdit').onclick = editGroupRoute;

  $('tabs').onclick = e => { const b = e.target.closest('button'); if (b) { showTab(b.dataset.tab); if ($('sheet').dataset.state === 'min') setSheet('half') } };
  $('grip').onclick = () => setSheet({ min: 'half', half: 'full', full: 'min' }[$('sheet').dataset.state]);
  $('search').oninput = renderList; $('regionFilter').onchange = renderList;
  $('routeList').onclick = e => { const li = e.target.closest('li[data-id]'); if (li) openLib(lib.find(l => l.id === li.dataset.id)) };
  $('btnLocate').onclick = () => locate(p => { map.setView([p.lat, p.lon], 13); renderList() });
  $('btnLayers').onclick = () => $('layerMenu').hidden = !$('layerMenu').hidden;
  $('layerMenu').onclick = e => { const b = e.target.closest('[data-layer]'); if (b) { setLayer(b.dataset.layer); $('layerMenu').hidden = true } };
  $('showAll').onchange = e => drawAll(e.target.checked);

  $('detailBack').onclick = () => { showTab(showTab.last || 'routes'); history.replaceState(null, '', location.pathname) };
  $('dRide').onclick = () => current && startRide(current);
  $('dGpx').onclick = () => current && downloadGpx(current.name, current.r.pts);
  $('dSave').onclick = () => current && saveRoute(current);
  $('dReverse').onclick = () => {
    if (!current) return;
    openRoute({ ...current, r: analyze(current.r.pts.slice().reverse()), name: current.name.endsWith(' (הפוך)') ? current.name.slice(0, -7) : current.name + ' (הפוך)' });
    toast('הפכתי כיוון. הכיוון המקורי הוא מה שכותב המסלול המליץ');
  };

  setSeg('fromSeg', 'from', v => {
    query.from = v; $('bRegion').hidden = v !== 'region'; $('driveField').hidden = v === 'region';
    $('fromNote').textContent = '';
    if (v === 'here') locate(p => $('fromNote').textContent = 'המיקום התקבל');
    if (v === 'pick') {
      $('pickBanner').hidden = false; setSheet('min');
      if (pickHandler) map.off('click', pickHandler);
      pickHandler = e => {
        query.pick = { lat: e.latlng.lat, lon: e.latlng.lng };
        map.off('click', pickHandler); pickHandler = null; $('pickBanner').hidden = true;
        if (query.pickMarker) map.removeLayer(query.pickMarker);
        query.pickMarker = L.marker(e.latlng, { icon: L.divIcon({ className: '', html: '<div class="pin" style="background:#e4572e"></div>', iconSize: [16, 16], iconAnchor: [8, 8] }) }).addTo(map);
        $('fromNote').textContent = 'נקודה נבחרה במפה'; setSheet('half');
      };
      map.on('click', pickHandler);
    }
  });
  $('pickCancel').onclick = () => { if (pickHandler) map.off('click', pickHandler); pickHandler = null; $('pickBanner').hidden = true; setSheet('half') };
  setSeg('typeSeg', 'type', v => query.type = v);
  setSeg('diffSeg', 'diff', v => query.diff = v);
  setSeg('kindSeg', 'kind', (v, b) => { b.classList.contains('on') ? query.kinds.add(v) : query.kinds.delete(v) });
  $('bDrive').oninput = e => $('driveVal').textContent = e.target.value;
  $('bGain').oninput = e => $('gainVal').textContent = +e.target.value >= 1600 ? 'ללא הגבלה' : e.target.value + " מ'";
  $('btnSuggest').onclick = () => suggest(false);
  $('btnOther').onclick = () => suggest(true);
  $('suggestions').onclick = e => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const s = sugs[+b.closest('.sug').dataset.slot]; if (!s || !s.r) return;
    if (b.dataset.act === 'show') openRoute(sugItem(s)); else startRide(sugItem(s));
  };

  $('gpxFile').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    const g = parseGpx(await f.text());
    if (g.pts.length < 2) { toast('לא מצאתי מסלול בקובץ'); return }
    if (g.pts.some(p => p.ele == null)) { const d = await loadDem(); g.pts.forEach(p => p.ele = p.ele ?? d?.ele(p.lat, p.lon) ?? 0) }
    openRoute({ name: g.name, sub: 'מסלול שטענת', r: analyze(g.pts), src: 'imported' });
    e.target.value = '';
  };
  $('btnFree').onclick = () => startRide(null);
  $('savedList').onclick = e => {
    const del = e.target.dataset.delSaved;
    const saved = store.get('bike.saved', []);
    if (del != null) { saved.splice(+del, 1); store.set('bike.saved', saved); renderMine(); return }
    const li = e.target.closest('li[data-saved]'); if (!li) return;
    const s = saved[+li.dataset.saved]; openRoute({ name: s.name, sub: s.sub, r: analyze(unflat(s.p)), src: s.src, saved: true });
  };
  $('ridesList').onclick = e => {
    const del = e.target.dataset.delRide;
    const rides = store.get('bike.rides', []);
    if (del != null) { rides.splice(+del, 1); store.set('bike.rides', rides); renderMine(); return }
    const li = e.target.closest('li[data-ride]'); if (!li) return;
    const s = rides[+li.dataset.ride]; openRoute({ name: s.name, sub: 'רכיבה שהקלטתי', r: analyze(unflat(s.p)), src: 'imported', saved: true });
  };
  $('rideStop').onclick = stopRide;
  $('rideFollow').onclick = () => { ride.follow = true; if (me) map.setView([me.lat, me.lon], Math.max(map.getZoom(), 15)) };

  // a deep link to one route: #r-<id>
  const m = location.hash.match(/^#r-(\w+)$/);
  if (m) { const lr = lib.find(l => l.id === m[1]); if (lr) openLib(lr) }
  // a ride that was cut off (page closed) can go on or be saved
  const rec = store.get('bike.rec', null);
  if (rec?.pts?.length > 1) {
    const { i } = await dialog('יש רכיבה שלא נשמרה', `${rec.name}, ${rec.pts.length} נקודות`, [{ t: 'להמשיך להקליט', cls: 'primary' }, { t: 'לשמור עכשיו' }, { t: 'למחוק', cls: 'danger' }]);
    if (i === 0) startRide(null);
    else if (i === 1) { const r = analyze(rec.pts); const rides = store.get('bike.rides', []); rides.unshift({ name: rec.name, t: Date.now(), km: +(r.length / 1000).toFixed(1), p: flat(rec.pts) }); store.set('bike.rides', rides); localStorage.removeItem('bike.rec') }
    else localStorage.removeItem('bike.rec');
  }
  locate(() => renderList(), true);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => { });
}
init();
