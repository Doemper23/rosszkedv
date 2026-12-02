// A sorsoló app: (jelszavas kapu →) automatikus belépés → gomb → térkép ugráló pinnel → a kisorsolt város egy képe.
import {
  sb, el, svgEl, project, fetchAll, withTimeout, isAuthProblem, friendlyError,
  currentSession, checkAdmin, registerServiceWorker,
} from './common.js';
import { MAP } from './map-data.js';
import { pickWinner, pickPhoto, pickQuote, buildSequence, hopDelays } from './draw-logic.js';

registerServiceWorker();

const $ = (id) => document.getElementById(id);
const screens = { login: $('screen-login'), home: $('screen-home'), draw: $('screen-draw') };
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* privát mód: nem baj */ } },
};

function show(name) {
  for (const [key, node] of Object.entries(screens)) node.classList.toggle('active', key === name);
}

let toastTimer;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 4200);
}

// ---------- Hang és rezgés ----------
let soundOn = store.get('rk-sound') !== '0';
let audioCtx = null;

function audio() {
  if (!audioCtx) {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (AC) audioCtx = new AC();
  }
  if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}

function tone(freq, start, length, { type = 'triangle', volume = 0.12 } = {}) {
  const a = audioCtx;
  if (!a) return;
  const t = a.currentTime + start;
  const osc = a.createOscillator();
  const gain = a.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  gain.gain.setValueAtTime(0.0001, t);
  gain.gain.exponentialRampToValueAtTime(volume, t + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + length);
  osc.connect(gain).connect(a.destination);
  osc.start(t);
  osc.stop(t + length + 0.02);
}

function tick() {
  if (navigator.vibrate) navigator.vibrate(8);
  if (soundOn) tone(1000 + Math.random() * 220, 0, 0.045, { type: 'square', volume: 0.07 });
}

function chime() {
  if (navigator.vibrate) navigator.vibrate([30, 40, 70]);
  if (!soundOn) return;
  tone(659.25, 0, 0.5);
  tone(880, 0.11, 0.5);
  tone(1318.5, 0.22, 0.8);
}

function renderSoundButton() {
  const b = $('sound');
  b.textContent = soundOn ? '🔊' : '🔇';
  b.setAttribute('aria-label', soundOn ? 'Hang kikapcsolása' : 'Hang bekapcsolása');
}

// ---------- Adatok ----------
let data = { cities: [], photos: [], at: 0 };

async function loadData(force = false) {
  if (!force && data.at && Date.now() - data.at < 30000) return data;
  const [cities, photos] = await Promise.all([
    fetchAll(() => sb.from('cities').select('id, name, country, lat, lon').order('name')),
    fetchAll(() => sb.from('photos').select('id, city_id, path')),
  ]);
  data = { cities, photos, at: Date.now() };
  return data;
}

// ---------- Idézetek ----------
let quoteCache = { rows: null, at: 0 };

async function loadQuotes(force = false) {
  if (!force && quoteCache.rows && Date.now() - quoteCache.at < 60000) return quoteCache.rows;
  const rows = await fetchAll(() => sb.from('quotes').select('id, body, author').order('created_at'));
  quoteCache = { rows, at: Date.now() };
  return rows;
}

function closeQuote() {
  $('quote').classList.remove('show');
}

// „Kérek még egyet": előbb megkérdezzük, kér-e idézetet. Ha nincs egyetlen idézet sem (vagy nem
// sikerült betölteni), a kérdést kihagyjuk, és megy tovább a sorsolás.
async function askAgain() {
  if (running) return;
  let rows;
  try {
    rows = await withTimeout(loadQuotes(), 4000);
  } catch (e) {
    if (isAuthProblem(e)) { await sb.auth.signOut(); return; }
    rows = [];
  }
  if (!rows.length) { startDraw(); return; }
  $('quoteAsk').hidden = false;
  $('quoteShow').hidden = true;
  $('quote').classList.add('show');
  $('quoteYes').focus({ preventScroll: true });
}

function showQuote(wantsIt) {
  const rows = quoteCache.rows ?? [];
  if (!rows.length) { closeQuote(); startDraw(); return; }
  const q = pickQuote(rows, store.get('rk-last-quote'));
  store.set('rk-last-quote', q.id);
  $('quoteNote').hidden = wantsIt; // a „Nem" is idézetet kap, de ezt a megjegyzést is
  $('quoteBody').textContent = q.body; // csak szövegként, sosem HTML-ként
  $('quoteAuthor').textContent = q.author ? `— ${q.author}` : '';
  $('quoteAuthor').hidden = !q.author;
  $('quoteAsk').hidden = true;
  $('quoteShow').hidden = false;
  $('quoteNext').focus({ preventScroll: true });
}

async function prepareImage(path) {
  const { data: signed, error } = await sb.storage.from('photos').createSignedUrl(path, 3600);
  if (error || !signed?.signedUrl) return { ok: false };
  try {
    const img = new Image();
    img.src = signed.signedUrl;
    await img.decode();
    return { ok: true, url: signed.signedUrl };
  } catch {
    return { ok: false };
  }
}

// ---------- Térkép ----------
const PIN_D = 'M0 0C-5-9-12-14-12-22a12 12 0 1 1 24 0c0 8-7 13-12 22z';

function clampPoint([x, y]) {
  return [Math.min(MAP.W - 10, Math.max(10, x)), Math.min(MAP.H - 10, Math.max(10, y))];
}

function buildMap(cities) {
  const svg = $('map');
  svg.replaceChildren();
  svg.setAttribute('viewBox', `0 0 ${MAP.W} ${MAP.H}`);
  svg.append(
    svgEl('rect', { class: 'sea', width: MAP.W, height: MAP.H }),
    svgEl('path', { class: 'land', d: MAP.land }),
    svgEl('path', { class: 'borders', d: MAP.borders }),
  );
  const pos = new Map();
  const dots = svgEl('g', { class: 'dots' });
  for (const c of cities) {
    const p = clampPoint(project(c.lon, c.lat));
    pos.set(c.id, p);
    dots.append(svgEl('circle', { class: 'dot', cx: p[0].toFixed(1), cy: p[1].toFixed(1), r: 6 }));
  }
  const shadow = svgEl('ellipse', { class: 'pin-shadow', rx: 13, ry: 5, opacity: 0 });
  const ripple = svgEl('circle', { class: 'ripple', r: 6, opacity: 0 });
  const pin = svgEl('g', { class: 'pin', opacity: 0 });
  const body = svgEl('g', { transform: 'scale(2.1)' });
  body.append(svgEl('path', { class: 'pin-shape', d: PIN_D }), svgEl('circle', { class: 'pin-eye', cx: 0, cy: -22, r: 4.6 }));
  pin.append(body);
  svg.append(dots, shadow, ripple, pin);

  return {
    pos,
    place(x, y, gx, gy, lift) {
      pin.setAttribute('transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
      pin.setAttribute('opacity', 1);
      shadow.setAttribute('cx', gx.toFixed(1));
      shadow.setAttribute('cy', (gy + 2).toFixed(1));
      shadow.setAttribute('rx', Math.max(6, 13 - lift * 0.1).toFixed(1));
      shadow.setAttribute('opacity', Math.max(0.12, 0.38 - lift * 0.004).toFixed(2));
    },
    pulse(x, y) {
      ripple.setAttribute('cx', x.toFixed(1));
      ripple.setAttribute('cy', y.toFixed(1));
      ripple.classList.remove('go');
      void ripple.getBoundingClientRect();
      ripple.classList.add('go');
    },
  };
}

function hop(map, from, to, dur, fromGround = from) {
  return new Promise((resolve) => {
    if (dur <= 0) { map.place(to[0], to[1], to[0], to[1], 0); resolve(); return; }
    const t0 = performance.now();
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const lift = Math.min(80, 16 + length * 0.2);
    function frame(now) {
      const t = Math.min(1, (now - t0) / dur);
      const e = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const gx = fromGround[0] + (to[0] - fromGround[0]) * e;
      const gy = fromGround[1] + (to[1] - fromGround[1]) * e;
      const x = from[0] + (to[0] - from[0]) * e;
      const y = from[1] + (to[1] - from[1]) * e;
      const up = lift * 4 * t * (1 - t);
      map.place(x, y - up, gx, gy, up);
      if (t < 1) requestAnimationFrame(frame); else resolve();
    }
    requestAnimationFrame(frame);
  });
}

async function runAnimation(map, seq, delays) {
  const pillName = $('pillName');
  const pillCountry = $('pillCountry');
  const pill = $('pill');
  pill.classList.remove('final');
  pillCountry.textContent = '';
  let current = null;
  for (let i = 0; i < seq.length; i++) {
    const city = seq[i];
    const to = map.pos.get(city.id);
    const from = current ?? [to[0], to[1] - 170];
    const fromGround = current ?? to;
    const dur = reduceMotion ? 0 : Math.min(240, delays[i] * 0.8);
    await hop(map, from, to, dur, fromGround);
    current = to;
    pillName.textContent = city.name;
    map.pulse(to[0], to[1]);
    const last = i === seq.length - 1;
    if (last) {
      pill.classList.add('final');
      pillCountry.textContent = city.country;
      chime();
    } else {
      tick();
    }
    await sleep(Math.max(0, delays[i] - dur));
  }
}

// ---------- Eredmény ----------
function showResult(city, image) {
  const img = $('photoImg');
  const bg = $('photoBg');
  const err = $('photoErr');
  $('photoCap').textContent = city.country ? `${city.name} · ${city.country}` : city.name;
  img.classList.remove('loaded');
  if (image.ok) {
    err.hidden = true;
    img.hidden = false;
    img.onload = () => img.classList.add('loaded');
    img.alt = `Kép innen: ${city.name}`;
    img.src = image.url;
    bg.style.backgroundImage = `url("${image.url}")`;
  } else {
    img.hidden = true;
    bg.style.backgroundImage = '';
    err.textContent = 'A képet most nem sikerült betölteni. Próbáld újra.';
    err.hidden = false;
  }
  $('result').classList.add('show');
  $('again').focus({ preventScroll: true });
  loadQuotes().catch(() => { /* a gombnyomáskor úgyis újra próbáljuk */ });
}

function hideResult() {
  closeQuote();
  $('result').classList.remove('show');
  $('photoImg').removeAttribute('src');
  $('photoBg').style.backgroundImage = '';
}

// ---------- A sorsolás ----------
let running = false;

async function startDraw() {
  if (running) return;
  running = true;
  audio(); // a felhasználói kattintás idején kell létrehozni, különben a böngésző némán hagyja
  $('go').disabled = true;
  try {
    let d;
    try {
      d = await withTimeout(loadData(true), 9000);
    } catch (e) {
      if (isAuthProblem(e)) { await sb.auth.signOut(); return; }
      toast(friendlyError(e));
      return;
    }
    const withPhotos = new Set(d.photos.map((p) => p.city_id));
    const eligible = d.cities.filter((c) => withPhotos.has(c.id));
    if (!eligible.length) { toast('Még nincs feltöltve egyetlen kép sem. 🙈'); return; }

    const winner = pickWinner(eligible, store.get('rk-last-city'));
    const photo = pickPhoto(d.photos.filter((p) => p.city_id === winner.id), store.get('rk-last-photo'));
    store.set('rk-last-city', winner.id);
    store.set('rk-last-photo', photo.id);

    const imagePromise = prepareImage(photo.path); // az ugrálás közben töltődik

    hideResult();
    show('draw');
    $('drawHint').hidden = false;
    const map = buildMap(d.cities);
    const steps = reduceMotion ? 8 : 26;
    const seq = buildSequence(d.cities, winner, map.pos, steps);
    await runAnimation(map, seq, hopDelays(steps));
    $('drawHint').hidden = true;
    await sleep(reduceMotion ? 300 : 1000);
    const image = await withTimeout(imagePromise, 15000).catch(() => ({ ok: false }));
    showResult(winner, image);
  } finally {
    running = false;
    $('go').disabled = false;
  }
}

// ---------- Belépés és indulás ----------
// Az appot a domapp.link jelszavas kapuja védi; mögötte az app magától lép be egy csak olvasó
// fiókkal (/api/session, functions/api/session.js). Külön e-mail + jelszó nem kell.
// Admin (képfeltöltés) továbbra is az /admin.html-en, a saját admin fiókkal.
let autoSignInRunning = null;
let signingOut = false;

async function autoSignIn() {
  if (autoSignInRunning) return autoSignInRunning;
  autoSignInRunning = (async () => {
    const res = await fetch('/api/session', { method: 'POST', credentials: 'same-origin' });
    if (res.status === 401) { location.reload(); return null; } // lejárt a kapu-belépés: a kapu jelszót kér
    if (!res.ok) throw new Error('auto-sign-in ' + res.status);
    const tokens = await res.json();
    const { data, error } = await sb.auth.setSession(tokens);
    if (error) throw error;
    return data.session;
  })();
  try { return await autoSignInRunning; } finally { autoSignInRunning = null; }
}

function showStartError() {
  $('login-box').replaceChildren(el('div', { class: 'login' },
    el('h1', { text: 'Hoppá 🙈' }),
    el('p', { class: 'sub', text: 'Most nem sikerült betölteni. Ellenőrizd a netet, és próbáld újra.' }),
    el('button', { class: 'btn primary', type: 'button', text: 'Újra', onclick: () => start() })));
  hideResult();
  show('login');
}

async function start() {
  try {
    const session = (await currentSession()) || (await autoSignIn());
    if (session) enterApp(session);
  } catch (e) {
    console.warn('indulás:', e);
    showStartError();
  }
}

async function enterApp(session) {
  show('home');
  $('admin-link').hidden = true;
  loadData().catch(() => { /* a gombnyomáskor úgyis újra próbáljuk */ });
  checkAdmin(session.user.id).then((isAdmin) => { $('admin-link').hidden = !isAdmin; });
}

$('go').addEventListener('click', startDraw);
$('again').addEventListener('click', askAgain);
$('quoteYes').addEventListener('click', () => showQuote(true));
$('quoteNo').addEventListener('click', () => showQuote(false));
$('quoteNext').addEventListener('click', () => { closeQuote(); startDraw(); });
$('back').addEventListener('click', () => { hideResult(); show('home'); });
$('logout').addEventListener('click', async () => {
  signingOut = true;
  await sb.auth.signOut().catch(() => {});
  location.href = '/__gate/logout'; // a kapu-belépés is megszűnik
});
$('sound').addEventListener('click', () => {
  soundOn = !soundOn;
  store.set('rk-sound', soundOn ? '1' : '0');
  renderSoundButton();
  if (soundOn) { audio(); tone(880, 0, 0.12); }
});
renderSoundButton();

sb.auth.onAuthStateChange((event) => {
  // Lejárt/visszavont munkamenet: csendben újra belépünk (kilépéskor nem).
  if (event === 'SIGNED_OUT' && !signingOut) start();
});

start();
