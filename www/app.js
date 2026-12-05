/* Trip Trak – standalone mileage tracker (Android via Capacitor; also runs in a browser) */
(() => {
'use strict';
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const pad = n => String(n).padStart(2, '0');
const isoDate = d => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
const today = () => isoDate(new Date());
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const fmtD = s => { const [y, m, d] = s.split('-').map(Number); return MON[m - 1] + ' ' + d + ', ' + y; };
const num = (v, dp = 1) => Number(v).toLocaleString(undefined, {minimumFractionDigits: dp, maximumFractionDigits: dp});
const r1 = v => Math.round(v * 10) / 10;
const fmtDur = ms => { const s = Math.max(0, Math.round(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? h + ':' + pad(m) + ':' + pad(s % 60) : m + ':' + pad(s % 60); };
const fmtTime = t => new Date(t).toLocaleTimeString([], {hour: 'numeric', minute: '2-digit'});

// ---------- platform ----------
const Cap = window.Capacitor;
const isNative = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
const plug = name => (isNative && Cap.Plugins) ? Cap.Plugins[name] : null;
const BG = isNative ? (Cap.registerPlugin ? Cap.registerPlugin('BackgroundGeolocation') : plug('BackgroundGeolocation')) : null;

const KV = {
  async get(k) {
    if (isNative) { try { return (await plug('Preferences').get({key: k})).value; } catch { return null; } }
    try { return localStorage.getItem(k); } catch { return null; }
  },
  async set(k, v) {
    if (isNative) { await plug('Preferences').set({key: k, value: v}); return; }
    localStorage.setItem(k, v);
  },
  async del(k) {
    if (isNative) { try { await plug('Preferences').remove({key: k}); } catch {} return; }
    try { localStorage.removeItem(k); } catch {}
  }
};
const DATA_KEY = 'tt.data.v1', ACTIVE_KEY = 'tt.active.v1';

// ---------- state ----------
let db = {trips: [], drivers: [], lastDriver: '', unit: 'mi', geo: 'on'};
let editing = null, lastDeleted = null, toastT = 0, curYear = new Date().getFullYear();
let active = null;        // trip being recorded by GPS
let draftGps = null;      // GPS details attached to the form after "End trip"
let watchId = null, tickT = 0, persistT = 0;

async function loadDb() {
  try { const raw = await KV.get(DATA_KEY); if (raw) db = {...db, ...JSON.parse(raw)}; } catch {}
  if (!Array.isArray(db.trips)) db.trips = [];
  if (!Array.isArray(db.drivers)) db.drivers = [];
}
let saving = Promise.resolve();
function saveDb() {
  const snap = JSON.stringify(db);
  saving = saving.then(() => KV.set(DATA_KEY, snap)).catch(() => toast('Couldn’t save to the phone’s storage', false));
  return saving;
}

// ---------- distance helpers ----------
const M_PER = {mi: 1609.344, km: 1000};
const unit = () => db.unit || 'mi';
const toUnit = m => m / M_PER[unit()];
function hav(a, b) {
  const R = 6371008.8, rad = x => x * Math.PI / 180;
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

// ---------- toast / ask ----------
function toast(msg, undo) {
  $('tMsg').textContent = msg; $('tUndo').hidden = !undo; $('toast').classList.add('on');
  clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), undo ? 6000 : 3000);
}
function ask(title, msg, yes = 'OK', no = 'Cancel') {
  return new Promise(res => {
    $('aTitle').textContent = title; $('aMsg').textContent = msg; $('aYes').textContent = yes; $('aNo').textContent = no;
    const d = $('ask');
    const done = v => { d.close(); $('aYes').onclick = $('aNo').onclick = null; d.oncancel = null; res(v); };
    $('aYes').onclick = () => done(true); $('aNo').onclick = () => done(false); d.oncancel = e => { e.preventDefault(); done(false); };
    d.showModal();
  });
}

// ---------- tabs ----------
function showTab(t) {
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-selected', String(b.dataset.tab === t)));
  ['trip', 'hist', 'set'].forEach(x => $('tab-' + x).hidden = x !== t);
  window.scrollTo(0, 0);
  if (t === 'hist') render();
}
document.querySelectorAll('nav button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));
$('goUsers').addEventListener('click', () => { showTab('set'); $('newDrv').focus(); });

// ---------- users ----------
const drivers = () => { const s = new Set(db.drivers); db.trips.forEach(t => t.driver && s.add(t.driver)); return [...s].sort((a, b) => a.localeCompare(b)); };
function renderDrivers() {
  const list = drivers(), cur = $('fDriver').value || db.lastDriver;
  $('fDriver').innerHTML = (list.length ? '<option value="">Choose a user…</option>' : '<option value="">Add a user first</option>') +
    list.map(d => '<option' + (d === cur ? ' selected' : '') + '>' + esc(d) + '</option>').join('');
  const fv = $('df').value;
  $('df').innerHTML = '<option value="">All users</option>' + list.map(d => '<option' + (d === fv ? ' selected' : '') + '>' + esc(d) + '</option>').join('');
  $('drvList').innerHTML = list.length ? list.map(d => {
    const n = db.trips.filter(t => t.driver === d).length;
    return '<li><span>' + esc(d) + ' <span class="note" style="display:inline">· ' + n + ' trip' + (n === 1 ? '' : 's') + '</span></span>' +
      (n ? '' : '<button type="button" data-rm="' + esc(d) + '">Remove</button>') + '</li>';
  }).join('') : '<li class="note">No users yet. Add the people who drive.</li>';
  const who = $('fDriver').value;
  $('who').innerHTML = who ? 'User<br><b>' + esc(who) + '</b>' : '';
}
async function addDriver() {
  const n = $('newDrv').value.trim();
  if (!n) { $('newDrv').focus(); return; }
  if (drivers().some(d => d.toLowerCase() === n.toLowerCase())) { toast(n + ' is already a user', false); return; }
  db.drivers.push(n); db.lastDriver = n; $('newDrv').value = '';
  renderDrivers(); $('fDriver').value = n; renderDrivers(); prefillStart(); await saveDb();
  toast('Added ' + n + '. Go to Trip to log a trip.', false);
}
$('addDrv').addEventListener('click', addDriver);
$('newDrv').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); addDriver(); } });
$('drvList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-rm]'); if (!b) return;
  db.drivers = db.drivers.filter(d => d !== b.dataset.rm);
  if (db.lastDriver === b.dataset.rm) db.lastDriver = '';
  if ($('fDriver').value === b.dataset.rm) $('fDriver').value = '';
  renderDrivers(); await saveDb();
});
$('fDriver').addEventListener('change', () => {
  db.lastDriver = $('fDriver').value; renderDrivers();
  if (!editing && !active) prefillStart();
  saveDb();
});

// ---------- settings ----------
$('sUnit').addEventListener('change', () => { db.unit = $('sUnit').value; saveDb(); updCalc(); render(); toast('Units saved', false); });
$('sGeo').addEventListener('change', () => { db.geo = $('sGeo').value; saveDb(); toast('Saved', false); });

// ---------- form ----------
$('fDate').addEventListener('click', () => { try { $('fDate').showPicker(); } catch {} });
function formDist() {
  const s = parseFloat($('fStart').value), e = parseFloat($('fEnd').value);
  return (isNaN(s) || isNaN(e)) ? null : e - s;
}
function updCalc() {
  const d = formDist();
  if (d == null) { $('calc').textContent = 'Enter the starting and ending mileage.'; return; }
  if (d <= 0) { $('calc').textContent = 'Ending mileage must be higher than starting mileage.'; return; }
  $('calc').innerHTML = 'Trip distance <b>' + num(d) + ' ' + unit() + '</b>' + (draftGps ? ' · from GPS' : '');
}
['fStart', 'fEnd'].forEach(id => $(id).addEventListener('input', () => { $(id).classList.remove('gps'); updCalc(); }));
['fFrom', 'fTo'].forEach(id => $(id).addEventListener('input', () => $(id).classList.remove('gps')));

function lastTripOf(d) {
  return db.trips.filter(t => t.driver === d && t.end != null)
    .sort((a, b) => b.date.localeCompare(a.date) || (b.savedAt || '').localeCompare(a.savedAt || ''))[0];
}
function prefillStart() {
  const last = lastTripOf($('fDriver').value);
  $('fStart').value = last ? last.end : '';
  if (last && !$('fFrom').value) $('fFrom').value = last.to || '';
  updCalc();
}
function resetForm() {
  const d = $('fDriver').value;
  $('form').reset(); $('fDate').value = today(); editing = null; draftGps = null;
  document.querySelectorAll('input.gps').forEach(i => i.classList.remove('gps'));
  $('fDriver').value = d || db.lastDriver || '';
  $('save').textContent = 'Complete trip'; $('cancelEdit').hidden = true; $('fTitle').textContent = 'Trip details';
  prefillStart();
}
$('cancelEdit').addEventListener('click', resetForm);
$('clearForm').addEventListener('click', resetForm);

function loadForm(t, asCopy) {
  showTab('trip');
  draftGps = null;
  $('fDate').value = asCopy ? today() : t.date; $('fCat').value = t.cat; $('fPurpose').value = t.purpose || '';
  $('fFrom').value = t.from || ''; $('fTo').value = t.to || ''; $('fNotes').value = t.notes || '';
  if (t.driver) { $('fDriver').value = t.driver; renderDrivers(); }
  if (asCopy) { prefillStart(); $('fFrom').value = t.from || ''; $('fEnd').value = ''; }
  else { $('fStart').value = t.start ?? ''; $('fEnd').value = t.end ?? ''; }
  editing = asCopy ? null : t.id;
  $('save').textContent = asCopy ? 'Complete trip' : 'Update trip'; $('cancelEdit').hidden = asCopy;
  $('fTitle').textContent = asCopy ? 'Repeat trip' : 'Edit trip';
  updCalc();
}

// validate → confirmation dialog → save
function validate() {
  if (!$('fDriver').value) {
    toast(drivers().length ? 'Choose a user for this trip' : 'Add a user first (Users tab)', false);
    $('fDriver').focus(); return false;
  }
  if (!$('fDate').value) { toast('Pick the trip date', false); $('fDate').focus(); return false; }
  for (const [id, what] of [['fFrom', 'starting location'], ['fStart', 'starting mileage'], ['fTo', 'ending location'], ['fEnd', 'ending mileage']]) {
    if (!$(id).value.trim()) { toast('Enter the ' + what, false); $(id).focus(); return false; }
  }
  const d = formDist();
  if (d == null || d <= 0) { toast('Ending mileage must be higher than starting mileage', false); $('fEnd').focus(); return false; }
  return true;
}
function openConfirm() {
  const d = formDist(), u = unit();
  const rows = [
    ['User', $('fDriver').value], ['Date', fmtD($('fDate').value)], ['Category', $('fCat').value],
    $('fPurpose').value.trim() ? ['Purpose', $('fPurpose').value.trim()] : null,
    ['From', $('fFrom').value.trim()], ['To', $('fTo').value.trim()],
    ['Starting mileage', num(+$('fStart').value) + ' ' + u], ['Ending mileage', num(+$('fEnd').value) + ' ' + u],
    draftGps ? ['Time', fmtTime(draftGps.startedAt) + ' – ' + fmtTime(draftGps.endedAt) + ' (' + fmtDur(draftGps.endedAt - draftGps.startedAt) + ')'] : null,
  ].filter(Boolean);
  $('cSum').innerHTML = rows.map(([k, v]) => '<dt>' + esc(k) + '</dt><dd>' + esc(v) + '</dd>').join('') +
    '<dt>Distance</dt><dd class="big">' + esc(num(d) + ' ' + u) + '</dd>';
  $('cTitle').textContent = editing ? 'Update this trip?' : 'Complete this trip?';
  $('cNote').textContent = draftGps ? 'Locations and ending mileage were filled in from GPS. Tap "Go back and edit" to change anything.' : 'Check the details before saving.';
  $('cYes').textContent = editing ? 'Confirm & update' : 'Confirm & save';
  $('confirm').showModal();
}
$('form').addEventListener('submit', e => { e.preventDefault(); if (validate()) openConfirm(); });
$('cNo').addEventListener('click', () => $('confirm').close());
$('cYes').addEventListener('click', async () => {
  $('confirm').close();
  if (!validate()) return;
  const s = parseFloat($('fStart').value), e = parseFloat($('fEnd').value);
  const prev = editing ? db.trips.find(t => t.id === editing) : null;
  const t = {
    id: editing || ('t' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6)),
    driver: $('fDriver').value, date: $('fDate').value, cat: $('fCat').value, purpose: $('fPurpose').value.trim(),
    from: $('fFrom').value.trim(), to: $('fTo').value.trim(), notes: $('fNotes').value.trim(),
    start: s, end: e, dist: r1(e - s), unit: prev ? prev.unit : unit(),
    savedAt: prev ? prev.savedAt : new Date().toISOString(),
  };
  const g = draftGps || (prev && prev.gps) || null;
  if (g) t.gps = g;
  db.trips = db.trips.filter(x => x.id !== t.id); db.trips.push(t);
  db.lastDriver = t.driver;
  await saveDb();
  if (draftGps) { await KV.del(ACTIVE_KEY); }
  toast(editing ? 'Trip updated' : 'Trip saved', false);
  resetForm(); render();
});

// ---------- known places (names the user typed, with GPS coordinates) ----------
function knownPlaces() {
  const out = [];
  db.trips.forEach(t => {
    if (!t.gps) return;
    if (t.gps.startPt && t.from && !t.gps.fromAuto) out.push({name: t.from, ...t.gps.startPt});
    if (t.gps.endPt && t.to && !t.gps.toAuto) out.push({name: t.to, ...t.gps.endPt});
  });
  return out;
}
function fetchT(url, ms) {
  const c = new AbortController(); const tm = setTimeout(() => c.abort(), ms);
  return fetch(url, {signal: c.signal, headers: {'Accept': 'application/json'}}).finally(() => clearTimeout(tm));
}
async function placeName(pt) {
  const near = knownPlaces().map(p => [p, hav(p, pt)]).filter(x => x[1] < 150).sort((a, b) => a[1] - b[1])[0];
  if (near) return {name: near[0].name, auto: false};
  const coords = pt.lat.toFixed(5) + ', ' + pt.lon.toFixed(5);
  if (db.geo === 'off') return {name: coords, auto: true};
  try {
    const r = await fetchT('https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&lat=' + pt.lat + '&lon=' + pt.lon, 8000);
    const j = await r.json(), a = j.address || {};
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    const town = a.city || a.town || a.village || a.hamlet || a.suburb || a.county || '';
    const st = (a['ISO3166-2-lvl4'] || '').split('-')[1] || a.state || '';
    const s = [street || a.amenity || a.shop || a.building || a.neighbourhood, town, st].filter(Boolean).join(', ');
    if (s) return {name: s, auto: true};
  } catch {}
  try {
    const r = await fetchT('https://api.bigdatacloud.net/data/reverse-geocode-client?localityLanguage=en&latitude=' + pt.lat + '&longitude=' + pt.lon, 8000);
    const j = await r.json();
    const s = [j.locality || j.city, (j.principalSubdivisionCode || '').split('-')[1] || j.principalSubdivision].filter(Boolean).join(', ');
    if (s) return {name: s, auto: true};
  } catch {}
  return {name: coords, auto: true};
}

// ---------- GPS tracking ----------
const MAX_ACC = 50;      // ignore fixes worse than this (metres)
const MAX_SPEED = 70;    // m/s (~155 mph) – anything faster is a GPS jump
function gpsSay(msg, state) { $('gpsMsg').textContent = msg; $('gpsDot').className = 'dot' + (state ? ' ' + state : ''); }

async function startGps() {
  if (active) return;
  if (!$('fDriver').value) { toast(drivers().length ? 'Choose a user first' : 'Add a user first (Users tab)', false); drivers().length ? $('fDriver').focus() : showTab('set'); return; }
  const startOdo = parseFloat($('fStart').value);
  if (isNaN(startOdo)) {
    toast('Enter the car’s current odometer reading in Starting mileage first', false);
    $('fStart').focus(); $('fStart').scrollIntoView({block: 'center'}); return;
  }
  draftGps = null; editing = null;
  active = {driver: $('fDriver').value, startOdo, startedAt: Date.now(), date: today(), meters: 0,
    last: null, cur: null, startPt: null, from: null, fromAuto: true, speed: null, fixes: 0, unit: unit()};
  $('fDate').value = active.date;
  await persistActive(true);
  showLive();
  await beginWatch();
}
async function beginWatch() {
  gpsSay('Finding GPS signal…', 'weak');
  if (isNative) {
    try { const LN = plug('LocalNotifications'); if (LN) await LN.requestPermissions(); } catch {}
    try {
      watchId = await BG.addWatcher({
        backgroundTitle: 'Trip Trak is recording a trip',
        backgroundMessage: 'Counting your mileage. Tap to open Trip Trak.',
        requestPermissions: true, stale: false, distanceFilter: 5,
      }, (loc, err) => {
        if (err) { onGpsError(err); return; }
        if (loc) onFix({lat: loc.latitude, lon: loc.longitude, acc: loc.accuracy, t: loc.time || Date.now(), speed: loc.speed});
      });
    } catch (e) { onGpsError(e); }
  } else if (navigator.geolocation) {
    watchId = navigator.geolocation.watchPosition(
      p => onFix({lat: p.coords.latitude, lon: p.coords.longitude, acc: p.coords.accuracy, t: p.timestamp || Date.now(), speed: p.coords.speed}),
      e => onGpsError({code: e.code === 1 ? 'NOT_AUTHORIZED' : 'GPS', message: e.message}),
      {enableHighAccuracy: true, maximumAge: 0, timeout: 30000});
  } else { gpsSay('This device has no GPS.', ''); }
}
function stopWatch() {
  if (watchId == null) return;
  try { isNative ? BG.removeWatcher({id: watchId}) : navigator.geolocation.clearWatch(watchId); } catch {}
  watchId = null;
}
async function onGpsError(err) {
  if (err && err.code === 'NOT_AUTHORIZED') {
    gpsSay('Location permission is off.', '');
    const go = await ask('Location is off', 'Trip Trak needs your location to record GPS trips. Open settings to allow it?', 'Open settings', 'Not now');
    if (go && isNative) { try { await BG.openSettings(); } catch {} }
  } else if (err && err.code === 3) {
    gpsSay('Still looking for GPS… go outside or near a window.', 'weak');
  } else {
    gpsSay('GPS problem: ' + ((err && err.message) || 'unknown') + '. Still trying.', 'weak');
  }
}
function onFix(f) {
  if (!active || !isFinite(f.lat) || !isFinite(f.lon)) return;
  if (f.acc != null && f.acc > MAX_ACC) { gpsSay('Weak GPS signal (±' + Math.round(f.acc) + ' m)…', 'weak'); return; }
  f.acc = f.acc ?? 20;
  active.cur = f; active.fixes++;
  active.speed = (f.speed != null && f.speed >= 0) ? f.speed : active.speed;
  if (!active.startPt) {
    active.startPt = {lat: f.lat, lon: f.lon}; active.last = f;
    gpsSay('Recording · GPS ±' + Math.round(f.acc) + ' m', 'on');
    placeName(f).then(p => { if (!active) return; active.from = p.name; active.fromAuto = p.auto; $('fFrom').value = p.name; $('fFrom').classList.add('gps'); updLive(); persistActive(true); });
    persistActive(true); updLive(); return;
  }
  const d = hav(active.last, f), dt = (f.t - active.last.t) / 1000;
  if (dt <= 0) return;
  if (d / dt > MAX_SPEED) {                               // jump
    // several "jumps" in a row that agree with each other mean the anchor was wrong, not the new fixes: re-anchor
    const prevRej = active.rej;
    active.rej = (prevRej && hav(prevRej, f) / Math.max(1, (f.t - prevRej.t) / 1000) <= MAX_SPEED) ? {...f, n: prevRej.n + 1} : {...f, n: 1};
    if (active.rej.n >= 3) {
      active.last = f; active.rej = null;
      if (active.meters < 50) active.startPt = {lat: f.lat, lon: f.lon};
      persistActive(true);
    }
    return;
  }
  active.rej = null;
  const thr = Math.max(10, (f.acc + active.last.acc) / 4); // ignore jitter while parked
  gpsSay('Recording · GPS ±' + Math.round(f.acc) + ' m', 'on');
  if (d < thr) { updLive(); return; }
  if (f.speed == null && dt > 0) active.speed = d / dt;
  active.meters += d; active.last = f;
  updLive(); persistActive(false);
}
async function persistActive(now) {
  if (!active) return;
  const write = () => KV.set(ACTIVE_KEY, JSON.stringify(active)).catch(() => {});
  if (now) { clearTimeout(persistT); persistT = 0; return write(); }
  if (!persistT) persistT = setTimeout(() => { persistT = 0; write(); }, 5000);
}
function odoHtml(v, u) {
  const digits = String(Math.round(Math.max(0, v) * 10)).padStart(7, '0');
  return digits.split('').map((d, i) => '<span' + (i === digits.length - 1 ? ' class="t"' : '') + '>' + d + '</span>').join('') + '<em>' + u + '</em>';
}
function updLive() {
  if (!active) return;
  const u = active.unit, dist = active.meters / M_PER[u];
  $('liveOdo').innerHTML = odoHtml(active.startOdo + dist, u);
  $('liveOdo').setAttribute('aria-label', num(active.startOdo + dist) + ' ' + u);
  $('liveDist').textContent = num(dist, 2) + ' ' + u;
  $('liveTime').textContent = fmtDur(Date.now() - active.startedAt);
  const sp = active.speed; $('liveSpeed').textContent = sp == null ? '–' : Math.round(sp * (u === 'mi' ? 2.236936 : 3.6)) + (u === 'mi' ? ' mph' : ' km/h');
  $('liveRoute').innerHTML = '<small>' + esc(active.driver) + ' · started ' + esc(fmtTime(active.startedAt)) + ' at ' + esc(num(active.startOdo)) + ' ' + u + '</small>' +
    'From: ' + esc(active.from || (active.startPt ? 'looking up address…' : 'waiting for GPS…'));
}
function showLive() {
  $('gpsIdle').hidden = true; $('gpsLive').hidden = false; $('navTrip').classList.add('recording');
  $('fDriver').disabled = true; $('fStart').readOnly = true;
  updLive(); clearInterval(tickT); tickT = setInterval(updLive, 1000);
}
function hideLive() {
  $('gpsIdle').hidden = false; $('gpsLive').hidden = true; $('navTrip').classList.remove('recording');
  $('fDriver').disabled = false; $('fStart').readOnly = false; clearInterval(tickT);
}
async function endGps() {
  if (!active) return;
  if (!active.startPt) {
    const ok = await ask('No GPS signal yet', 'Trip Trak hasn’t got a GPS fix, so it can’t measure this trip. End anyway and enter the details yourself?', 'End trip', 'Keep trying');
    if (!ok) return;
  }
  const btn = $('gpsEnd'); btn.disabled = true; btn.textContent = 'Finishing…';
  stopWatch();
  const a = active, endedAt = Date.now(), endPt = a.cur ? {lat: a.cur.lat, lon: a.cur.lon} : null;
  let to = {name: '', auto: true};
  if (endPt) { gpsSay('Looking up where you are…', 'on'); to = await placeName(endPt); }
  active = null; hideLive(); btn.disabled = false; btn.textContent = 'End trip';
  $('fDriver').value = a.driver; renderDrivers();
  $('fDate').value = a.date; $('fStart').value = a.startOdo;
  if (a.from) { $('fFrom').value = a.from; $('fFrom').classList.add('gps'); }
  if (endPt) {
    const dist = r1(a.meters / M_PER[a.unit]);
    $('fEnd').value = r1(a.startOdo + dist); $('fEnd').classList.add('gps');
    $('fTo').value = to.name; $('fTo').classList.add('gps');
    draftGps = {meters: Math.round(a.meters), startedAt: a.startedAt, endedAt, startPt: a.startPt, endPt, fromAuto: a.fromAuto, toAuto: to.auto};
  }
  await KV.set(ACTIVE_KEY, JSON.stringify({ended: true, form: snapshotForm(), draftGps})).catch(() => {});
  updCalc();
  if (endPt && validate()) openConfirm();
  else $('form').scrollIntoView({block: 'start', behavior: 'smooth'});
}
async function cancelGps() {
  const ok = await ask('Cancel this trip?', 'The GPS recording will be thrown away and nothing is saved.', 'Cancel trip', 'Keep recording');
  if (!ok) return;
  stopWatch(); active = null; hideLive(); await KV.del(ACTIVE_KEY); resetForm(); toast('Trip cancelled', false);
}
function snapshotForm() { const o = {}; ['fDriver', 'fDate', 'fCat', 'fPurpose', 'fFrom', 'fTo', 'fStart', 'fEnd', 'fNotes'].forEach(id => o[id] = $(id).value); return o; }
$('gpsStart').addEventListener('click', startGps);
$('gpsEnd').addEventListener('click', endGps);
$('gpsCancel').addEventListener('click', cancelGps);

// a user editing the auto-filled place name means "remember this name for these coordinates"
$('fFrom').addEventListener('change', () => { if (draftGps) draftGps.fromAuto = false; if (active) { active.from = $('fFrom').value.trim(); active.fromAuto = false; updLive(); persistActive(true); } });
$('fTo').addEventListener('change', () => { if (draftGps) draftGps.toAuto = false; });

// ---------- history ----------
$('rows').addEventListener('click', async ev => {
  const b = ev.target.closest('button'); if (!b) return;
  const t = db.trips.find(x => x.id === b.dataset.id); if (!t) return;
  if (b.dataset.a === 'edit') loadForm(t, false);
  else if (b.dataset.a === 'copy') loadForm(t, true);
  else if (b.dataset.a === 'del') {
    const ok = await ask('Delete this trip?', fmtD(t.date) + ': ' + (t.from || '') + ' to ' + (t.to || '') + ', ' + num(t.dist) + ' ' + (t.unit || unit()) + '.', 'Delete', 'Keep');
    if (!ok) return;
    lastDeleted = t; db.trips = db.trips.filter(x => x.id !== t.id); await saveDb(); render(); toast('Trip deleted', true);
  }
});
$('tUndo').addEventListener('click', async () => {
  if (!lastDeleted) return; db.trips.push(lastDeleted); lastDeleted = null; $('toast').classList.remove('on'); await saveDb(); render();
});
['q', 'yf', 'cf', 'df', 'mf'].forEach(id => $(id).addEventListener('input', () => { if (id === 'yf') curYear = +$('yf').value; render(); }));
$('mf').innerHTML = '<option value="">All months</option>' + MON.map((m, i) => '<option value="' + (i + 1) + '">' + m + '</option>').join('');

const byDriver = () => { const d = $('df').value; return db.trips.filter(t => !d || t.driver === d); };
function filtered() {
  const q = $('q').value.trim().toLowerCase(), c = $('cf').value, m = +$('mf').value;
  return byDriver().filter(t => +t.date.slice(0, 4) === curYear && (!m || +t.date.slice(5, 7) === m) && (!c || t.cat === c) &&
      (!q || [t.purpose, t.from, t.to, t.notes, t.driver].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => b.date.localeCompare(a.date) || (b.savedAt || '').localeCompare(a.savedAt || ''));
}
function render() {
  renderDrivers();
  const u = unit(), all = byDriver(), dv = $('df').value;
  const years = [...new Set(all.map(t => +t.date.slice(0, 4)).concat(new Date().getFullYear()))].sort((a, b) => b - a);
  if (!years.includes(curYear)) curYear = years[0];
  $('yf').innerHTML = years.map(y => '<option' + (y === curYear ? ' selected' : '') + '>' + y + '</option>').join('');
  $('places').innerHTML = [...new Set(db.trips.flatMap(t => [t.from, t.to]).filter(Boolean))].slice(0, 60).map(p => '<option value="' + esc(p) + '">').join('');

  const yr = all.filter(t => +t.date.slice(0, 4) === curYear);
  const total = yr.reduce((s, t) => s + t.dist, 0);
  const biz = yr.filter(t => t.cat === 'Business').reduce((s, t) => s + t.dist, 0);
  const nowM = new Date().getMonth(), isNow = curYear === new Date().getFullYear();
  const byM = Array(12).fill(0); yr.forEach(t => byM[+t.date.slice(5, 7) - 1] += t.dist);
  $('yrLbl').textContent = (u === 'km' ? 'Kilometres' : 'Miles') + (isNow ? ' driven this year' : ' driven in ' + curYear) + (dv ? ' · ' + dv : '');
  $('odo').innerHTML = odoHtml(total, u);
  $('odo').setAttribute('aria-label', num(total) + ' ' + u);
  $('fBiz').textContent = num(biz) + ' ' + u;
  $('fTrips').textContent = yr.length;
  $('fMonth').textContent = isNow ? num(byM[nowM]) + ' ' + u : '–';
  const mx = Math.max(...byM, 1);
  $('months').innerHTML = byM.map((v, i) => '<div class="mo' + (isNow && i === nowM ? ' cur' : '') + '" title="' + MON[i] + ': ' + num(v) + ' ' + u + '"><i style="height:' + (v / mx * 82).toFixed(1) + '%"></i><small>' + MON[i][0] + '</small></div>').join('');

  const f = filtered();
  $('listNote').textContent = db.trips.length ? f.length + ' trip' + (f.length === 1 ? '' : 's') + ' · ' + num(f.reduce((s, t) => s + t.dist, 0)) + ' ' + u : '';
  $('rows').innerHTML = f.length ? f.map(t => {
    const tu = t.unit || u;
    const time = t.gps ? ' · ' + fmtTime(t.gps.startedAt) + '–' + fmtTime(t.gps.endedAt) : '';
    return '<div class="trip"><div class="top"><span><b>' + esc(fmtD(t.date)) + '</b>' + esc(time) + '</span><span class="dist">' + num(t.dist) + ' ' + esc(tu) + '</span></div>' +
      '<div>' + esc(t.from) + ' → ' + esc(t.to) + '</div>' +
      '<div class="sub">' + [esc(t.driver || ''), esc(num(t.start)) + ' → ' + esc(num(t.end)) + ' ' + esc(tu), esc(t.purpose), esc(t.notes)].filter(Boolean).join(' · ') + '</div>' +
      '<div><span class="tag ' + esc(t.cat) + '">' + esc(t.cat) + '</span> ' + (t.gps ? '<span class="tag gpsT">GPS</span>' : '') + '</div>' +
      '<div class="acts"><button data-a="edit" data-id="' + esc(t.id) + '">Edit</button><button data-a="copy" data-id="' + esc(t.id) + '">Repeat</button><button data-a="del" data-id="' + esc(t.id) + '" class="danger">Delete</button></div></div>';
  }).join('') : '<div class="empty">' + (db.trips.length ? 'No trips match these filters.' : 'No trips yet. Log your first trip on the Trip tab.') + '</div>';
}

// ---------- files: save / share ----------
async function saveFile(filename, data, mime, isBase64) {
  if (isNative) {
    const FS = plug('Filesystem'), SH = plug('Share');
    try {
      const opts = {path: filename, data, directory: 'CACHE'};
      if (!isBase64) opts.encoding = 'utf8';
      await FS.writeFile(opts);
      const {uri} = await FS.getUri({path: filename, directory: 'CACHE'});
      await SH.share({title: filename, url: uri, dialogTitle: 'Save or send ' + filename});
    } catch (e) {
      const m = String((e && e.message) || e);
      if (!/cancel/i.test(m)) toast('Couldn’t share the file: ' + m, false);
    }
    return;
  }
  const blob = isBase64 ? new Blob([Uint8Array.from(atob(data), c => c.charCodeAt(0))], {type: mime}) : new Blob([data], {type: mime});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
const slug = s => s.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '');
const fname = ext => 'trip-trak-' + ($('df').value ? slug($('df').value) + '-' : '') + curYear + ($('mf').value ? '-' + pad($('mf').value) : '') + '.' + ext;

function csv() {
  const rows = [['Date', 'User', 'Category', 'Purpose', 'Starting location', 'Ending location', 'Starting mileage', 'Ending mileage', 'Distance', 'Unit', 'Recorded by GPS', 'Start time', 'End time', 'Notes']];
  filtered().slice().reverse().forEach(t => rows.push([t.date, t.driver || '', t.cat, t.purpose, t.from, t.to, t.start ?? '', t.end ?? '', t.dist, t.unit || unit(),
    t.gps ? 'Yes' : 'No', t.gps ? fmtTime(t.gps.startedAt) : '', t.gps ? fmtTime(t.gps.endedAt) : '', t.notes]));
  return rows.map(r => r.map(v => { v = String(v ?? ''); if (/^[=+\-@]/.test(v)) v = "'" + v; return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }).join(',')).join('\n');
}
$('csv').addEventListener('click', () => {
  if (!filtered().length) { toast(db.trips.length ? 'No trips match these filters' : 'No trips to export yet', false); return; }
  saveFile(fname('csv'), csv(), 'text/csv', false);
});

const pt = v => String(v ?? '').replace(/[→]/g, 'to').replace(/[–—]/g, '-').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x00-\xFF]/g, '?');
function buildPdf() {
  const list = filtered();
  const {jsPDF} = window.jspdf;
  const doc = new jsPDF({orientation: 'landscape', unit: 'pt', format: 'letter'});
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 40, u = unit();
  const orange = [255, 79, 0], ink = [17, 18, 20], grey = [91, 95, 102];
  const asc = list.slice().sort((a, b) => a.date.localeCompare(b.date) || (a.savedAt || '').localeCompare(b.savedAt || ''));
  const total = asc.reduce((s, t) => s + t.dist, 0);
  const sum = k => asc.filter(t => t.cat === k).reduce((s, t) => s + t.dist, 0);
  const c = $('cf').value, q = $('q').value.trim(), dv = $('df').value, m = $('mf').value;
  const scope = [c ? c + ' trips' : 'All categories', q ? 'matching "' + q + '"' : ''].filter(Boolean).join(', ');
  const span = fmtD(asc[0].date) + ' to ' + fmtD(asc[asc.length - 1].date);
  const period = (m ? MON[m - 1] + ' ' : '') + curYear;

  doc.setFillColor(...orange); doc.rect(0, 0, W, 6, 'F');
  doc.setFont('helvetica', 'bold'); doc.setFontSize(22); doc.setTextColor(...ink); doc.text('Trip Trak', M, 44);
  doc.setFontSize(13); doc.text(pt('Mileage log ' + period + '  |  ' + (dv ? 'User: ' + dv : 'All users')), M, 64);
  doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(...grey);
  doc.text(pt(span + '  |  ' + scope), M, 80);
  doc.text('Generated ' + fmtD(today()), W - M, 44, {align: 'right'});

  const figs = [['Total distance', num(total) + ' ' + u], ['Business', num(sum('Business')) + ' ' + u], ['Medical and charity', num(sum('Medical') + sum('Charity')) + ' ' + u], ['Trips', String(asc.length)]];
  const bw = (W - 2 * M - 30) / 4;
  figs.forEach(([l, v], i) => {
    const x = M + i * (bw + 10); doc.setDrawColor(207, 209, 213); doc.roundedRect(x, 94, bw, 50, 4, 4, 'S');
    doc.setFontSize(9); doc.setTextColor(...grey); doc.text(l, x + 10, 110);
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(...(i === 1 ? orange : ink)); doc.text(v, x + 10, 132); doc.setFont('helvetica', 'normal');
  });
  const cats = ['Business', 'Medical', 'Charity', 'Personal'].map(k => { const r = asc.filter(t => t.cat === k); return [k, String(r.length), num(r.reduce((s, t) => s + t.dist, 0)) + ' ' + u]; }).filter(r => r[1] !== '0');
  doc.autoTable({startY: 158, margin: {left: M}, tableWidth: 280, head: [['Category', 'Trips', 'Distance']], body: cats, theme: 'plain',
    styles: {fontSize: 9, cellPadding: 4, textColor: ink}, headStyles: {textColor: grey, fontStyle: 'normal', lineWidth: {bottom: .5}, lineColor: [207, 209, 213]},
    columnStyles: {1: {halign: 'right'}, 2: {halign: 'right'}}, didParseCell: d => { if (d.section === 'head' && d.column.index > 0) d.cell.styles.halign = 'right'; }});
  const body = asc.map(t => [fmtD(t.date) + (t.gps ? '\n' + fmtTime(t.gps.startedAt) + '-' + fmtTime(t.gps.endedAt) : ''), pt(t.driver || ''),
    pt(t.purpose || 'Trip') + (t.notes ? '\n' + pt(t.notes) : ''), pt(t.from), pt(t.to), num(t.start), num(t.end), t.cat + (t.gps ? '\nGPS' : ''), num(t.dist) + ' ' + (t.unit || u)]);
  doc.autoTable({startY: doc.lastAutoTable.finalY + 18, margin: {left: M, right: M, bottom: 50},
    head: [['Date', 'User', 'Purpose', 'Start location', 'End location', 'Start mi', 'End mi', 'Category', 'Distance']], body,
    foot: [['', '', 'Total', '', '', '', '', '', num(total) + ' ' + u]],
    theme: 'striped', styles: {fontSize: 9, cellPadding: 5, textColor: ink, overflow: 'linebreak', valign: 'top'},
    headStyles: {fillColor: ink, textColor: 255}, footStyles: {fillColor: [233, 234, 236], textColor: ink, fontStyle: 'bold'},
    alternateRowStyles: {fillColor: [247, 247, 248]},
    columnStyles: {0: {cellWidth: 70}, 1: {cellWidth: 66}, 2: {cellWidth: 'auto'}, 3: {cellWidth: 100}, 4: {cellWidth: 100}, 5: {cellWidth: 56, halign: 'right'}, 6: {cellWidth: 56, halign: 'right'}, 7: {cellWidth: 58}, 8: {cellWidth: 62, halign: 'right'}},
    didParseCell: d => { if (d.section !== 'body' && [5, 6, 8].includes(d.column.index)) d.cell.styles.halign = 'right'; if (u === 'km' && d.section === 'head' && (d.column.index === 5 || d.column.index === 6)) d.cell.text = [d.column.index === 5 ? 'Start km' : 'End km']; }});
  let y = doc.lastAutoTable.finalY + 34;
  if (y > H - 90) { doc.addPage(); y = 60; }
  doc.setFontSize(9); doc.setTextColor(...grey); doc.setDrawColor(...grey);
  doc.line(M, y + 20, M + 240, y + 20); doc.line(M + 280, y + 20, M + 420, y + 20);
  doc.text('Signature', M, y + 32); doc.text('Date', M + 280, y + 32);
  const n = doc.getNumberOfPages();
  for (let i = 1; i <= n; i++) {
    doc.setPage(i); doc.setFontSize(8); doc.setTextColor(...grey);
    doc.text(pt('Trip Trak  |  Mileage log ' + period + (dv ? '  |  ' + dv : '')), M, H - 24);
    doc.text('Page ' + i + ' of ' + n, W - M, H - 24, {align: 'right'});
  }
  return doc;
}
$('pdf').addEventListener('click', async () => {
  if (!filtered().length) { toast(db.trips.length ? 'No trips match these filters' : 'No trips to put in a PDF yet', false); return; }
  const btn = $('pdf'); btn.disabled = true; btn.textContent = 'Creating PDF…';
  try {
    const doc = buildPdf();
    await saveFile(fname('pdf'), doc.output('datauristring').split(',')[1], 'application/pdf', true);
  } catch (e) { toast('Couldn’t create the PDF: ' + ((e && e.message) || e), false); }
  btn.disabled = false; btn.textContent = 'Create PDF';
});
window.__tt = {buildPdf, csv, onFix, db: () => db};   // used by automated tests

// ---------- backup / restore ----------
$('backup').addEventListener('click', () => {
  const data = JSON.stringify({app: 'Trip Trak', version: 1, exported: new Date().toISOString(), trips: db.trips, drivers: db.drivers}, null, 1);
  saveFile('trip-trak-backup-' + today() + '.json', data, 'application/json', false);
});
$('restoreBtn').addEventListener('click', () => $('restoreFile').click());
$('restoreFile').addEventListener('change', async () => {
  const f = $('restoreFile').files[0]; $('restoreFile').value = ''; if (!f) return;
  try {
    const j = JSON.parse(await f.text());
    if (!j || !Array.isArray(j.trips)) throw new Error('not a Trip Trak backup');
    const ids = new Set(db.trips.map(t => t.id)); const add = j.trips.filter(t => t && t.id && t.date && !ids.has(t.id));
    const ok = await ask('Restore backup?', 'Adds ' + add.length + ' trip' + (add.length === 1 ? '' : 's') + ' that aren’t on this phone yet. Nothing is deleted.', 'Restore', 'Cancel');
    if (!ok) return;
    db.trips.push(...add); db.drivers = [...new Set([...db.drivers, ...(j.drivers || [])])];
    await saveDb(); render(); toast('Restored ' + add.length + ' trips', false);
  } catch (e) { toast('That file isn’t a Trip Trak backup', false); }
});

// ---------- start-up ----------
async function boot() {
  await loadDb();
  $('sUnit').value = unit(); $('sGeo').value = db.geo || 'on';
  renderDrivers(); resetForm(); render();
  // resume a trip that was recording or waiting for confirmation when the app closed
  try {
    const raw = await KV.get(ACTIVE_KEY);
    if (raw) {
      const s = JSON.parse(raw);
      if (s && s.ended) {
        Object.entries(s.form || {}).forEach(([id, v]) => { if ($(id)) $(id).value = v; });
        draftGps = s.draftGps || null; renderDrivers(); updCalc();
        if (draftGps) ['fFrom', 'fTo', 'fEnd'].forEach(id => $(id).classList.add('gps'));
        toast('Your last GPS trip is waiting to be confirmed', false);
        if (validate()) openConfirm();
      } else if (s && s.startedAt) {
        active = s; active.unit = active.unit || unit();
        $('fDriver').value = s.driver; renderDrivers(); $('fStart').value = s.startOdo; $('fDate').value = s.date;
        if (s.from) $('fFrom').value = s.from;
        showLive(); await beginWatch(); toast('Still recording your trip', false);
      }
    }
  } catch {}
  if (!drivers().length) { showTab('set'); toast('Welcome! Start by adding a user.', false); }
}
boot();
})();
