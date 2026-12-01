// Admin oldal: városok kezelése és képek feltöltése/törlése.
import {
  sb, el, project, isOnMap, fetchAll, friendlyError, isAuthProblem,
  buildLogin, currentSession, checkAdmin, registerServiceWorker,
} from './common.js';

registerServiceWorker();

const root = document.getElementById('app');
const BUCKET = 'photos';
const MAIN_SIDE = 1600;
const THUMB_SIDE = 360;

const state = {
  cities: [],
  photosByCity: new Map(),
  open: new Set(),
  notes: new Map(),
  urls: new Map(),
  filter: '',
  onlyWithPhotos: false,
  quotes: [],
  tab: 'cities',
};

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const photosOf = (cityId) => state.photosByCity.get(cityId) ?? [];
const storage = () => sb.storage.from(BUCKET);

// ---------- Adatok ----------
async function loadAll() {
  const [cities, photos, quotes] = await Promise.all([
    fetchAll(() => sb.from('cities').select('id, name, country, lat, lon').order('name')),
    fetchAll(() => sb.from('photos').select('id, city_id, path, thumb_path, created_at').order('created_at')),
    fetchAll(() => sb.from('quotes').select('id, body, author, created_at').order('created_at')),
  ]);
  state.quotes = quotes;
  state.cities = cities.sort((a, b) => a.name.localeCompare(b.name, 'hu'));
  state.photosByCity = new Map();
  for (const p of photos) {
    if (!state.photosByCity.has(p.city_id)) state.photosByCity.set(p.city_id, []);
    state.photosByCity.get(p.city_id).push(p);
  }
}

async function reloadCityPhotos(cityId) {
  const rows = await fetchAll(() =>
    sb.from('photos').select('id, city_id, path, thumb_path, created_at').eq('city_id', cityId).order('created_at'));
  state.photosByCity.set(cityId, rows);
}

async function ensureUrls(paths) {
  const now = Date.now();
  const need = paths.filter((p) => { const e = state.urls.get(p); return !e || e.exp < now; });
  if (!need.length) return;
  const { data, error } = await storage().createSignedUrls(need, 3600);
  if (error) throw error;
  for (const item of data) {
    if (item.signedUrl) state.urls.set(item.path, { url: item.signedUrl, exp: now + 3000 * 1000 });
  }
}

// ---------- Képfeldolgozás a böngészőben ----------
async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return { img, done: () => URL.revokeObjectURL(url) };
  } catch (e) {
    URL.revokeObjectURL(url);
    throw e;
  }
}

function renderJpeg(img, maxSide, quality) {
  const w0 = img.naturalWidth;
  const h0 = img.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w0, h0));
  const w = Math.max(1, Math.round(w0 * scale));
  const h = Math.max(1, Math.round(h0 * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d');
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, w, h);
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, w, h);
  return new Promise((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('A kép átalakítása nem sikerült.'))), 'image/jpeg', quality);
  });
}

function explainUploadError(e) {
  const msg = `${e?.name || ''} ${e?.message || ''}`;
  if (/encoding|decode|cannot be decoded/i.test(msg)) {
    return 'a böngésző nem tudja megnyitni ezt a formátumot (pl. HEIC). Exportáld JPEG-ként, és próbáld újra';
  }
  if (isAuthProblem(e)) return 'lejárt a belépés, lépj be újra';
  if (/row-level security|violates|403|unauthorized/i.test(msg)) return 'nincs jogosultság a feltöltéshez';
  return e?.message || 'ismeretlen hiba';
}

async function uploadOne(cityId, file) {
  const { img, done } = await loadImage(file);
  let mainBlob;
  let thumbBlob;
  try {
    mainBlob = await renderJpeg(img, MAIN_SIDE, 0.82);
    thumbBlob = await renderJpeg(img, THUMB_SIDE, 0.72);
  } finally {
    done();
  }
  const id = crypto.randomUUID();
  const path = `${cityId}/${id}.jpg`;
  const thumbPath = `${cityId}/${id}_t.jpg`;
  const opts = { contentType: 'image/jpeg', cacheControl: '3600', upsert: false };
  const up1 = await storage().upload(path, mainBlob, opts);
  if (up1.error) throw up1.error;
  const up2 = await storage().upload(thumbPath, thumbBlob, opts);
  if (up2.error) {
    await storage().remove([path]);
    throw up2.error;
  }
  const { error } = await sb.from('photos').insert({ city_id: cityId, path, thumb_path: thumbPath });
  if (error) {
    await storage().remove([path, thumbPath]);
    throw error;
  }
}

// ---------- Megerősítős gomb ----------
function twoStep(button, idleText, onConfirm, askText = 'Biztos?') {
  let timer = null;
  button.textContent = idleText;
  button.addEventListener('click', async () => {
    if (timer === null) {
      button.textContent = askText;
      button.classList.add('confirm');
      timer = setTimeout(() => { timer = null; button.textContent = idleText; button.classList.remove('confirm'); }, 4000);
      return;
    }
    clearTimeout(timer);
    timer = null;
    button.classList.remove('confirm');
    button.disabled = true;
    try { await onConfirm(); } finally { button.disabled = false; button.textContent = idleText; }
  });
  return button;
}

// ---------- Megjelenítés ----------
let listEl;
let summaryEl;

function setNote(cityId, text) {
  if (text) state.notes.set(cityId, text); else state.notes.delete(cityId);
}

function refreshCard(cityId) {
  const card = listEl.querySelector(`[data-id="${cityId}"]`);
  const city = state.cities.find((c) => c.id === cityId);
  if (card && city) fillCard(card, city);
  updateSummary();
}

async function fillThumbs(box, city) {
  const photos = photosOf(city.id);
  if (!photos.length) {
    box.replaceChildren(el('p', { class: 'status', text: 'Még nincs kép ehhez a városhoz.' }));
    return;
  }
  try {
    await ensureUrls(photos.map((p) => p.thumb_path || p.path));
  } catch (e) {
    box.replaceChildren(el('p', { class: 'status error-text', text: `A képek nem töltődtek be: ${friendlyError(e)}` }));
    return;
  }
  box.replaceChildren(...photos.map((photo) => {
    const entry = state.urls.get(photo.thumb_path || photo.path);
    const del = twoStep(el('button', { class: 'thumb-del', type: 'button', 'aria-label': 'Kép törlése' }), '✕', async () => {
      try {
        const { error } = await sb.from('photos').delete().eq('id', photo.id);
        if (error) throw error;
        const rm = await storage().remove([photo.path, photo.thumb_path].filter(Boolean));
        state.photosByCity.set(city.id, photosOf(city.id).filter((p) => p.id !== photo.id));
        setNote(city.id, rm.error ? 'A kép törölve, de a fájl a tárolóban megmaradt.' : '');
      } catch (e) {
        setNote(city.id, `A törlés nem sikerült: ${friendlyError(e)}`);
      }
      refreshCard(city.id);
    }, 'Törlöd?');
    return el('div', { class: 'thumb' },
      entry ? el('img', { src: entry.url, alt: '', loading: 'lazy' }) : null, del);
  }));
}

function buildBody(city) {
  const body = el('div', { class: 'body' });
  const thumbs = el('div', { class: 'thumbs' });
  const status = el('p', { class: 'status', role: 'status', text: state.notes.get(city.id) || '' });
  const input = el('input', {
    type: 'file', accept: 'image/jpeg,image/png,image/webp', multiple: true, hidden: true,
    onchange: async () => {
      const files = [...input.files];
      input.value = '';
      if (!files.length) return;
      uploadBtn.disabled = true;
      const failures = [];
      let ok = 0;
      for (let i = 0; i < files.length; i++) {
        status.textContent = `Feltöltés: ${i + 1}/${files.length} – ${files[i].name}`;
        try { await uploadOne(city.id, files[i]); ok++; } catch (e) {
          console.warn('feltöltési hiba', e);
          failures.push(`„${files[i].name}”: ${explainUploadError(e)}`);
        }
      }
      try { await reloadCityPhotos(city.id); } catch (e) { failures.push(friendlyError(e)); }
      const parts = [];
      if (ok) parts.push(`${ok} kép feltöltve.`);
      if (failures.length) parts.push(`${failures.length} sikertelen: ${failures.join('; ')}`);
      setNote(city.id, parts.join(' '));
      refreshCard(city.id);
    },
  });
  const uploadBtn = el('button', { class: 'btn primary small', type: 'button', text: 'Képek hozzáadása', onclick: () => input.click() });
  const removeBtn = twoStep(el('button', { class: 'btn danger small', type: 'button' }), 'Város törlése', async () => {
    try {
      const paths = photosOf(city.id).flatMap((p) => [p.path, p.thumb_path].filter(Boolean));
      if (paths.length) {
        const { error: rmError } = await storage().remove(paths);
        if (rmError) throw rmError;
      }
      const { error } = await sb.from('cities').delete().eq('id', city.id);
      if (error) throw error;
      state.cities = state.cities.filter((c) => c.id !== city.id);
      state.photosByCity.delete(city.id);
      state.open.delete(city.id);
      state.notes.delete(city.id);
      renderList();
    } catch (e) {
      setNote(city.id, `A város törlése nem sikerült: ${friendlyError(e)}`);
      refreshCard(city.id);
    }
  }, 'Biztosan törlöd a várost és a képeit?');

  body.append(thumbs, el('div', { class: 'upload-row' }, uploadBtn, removeBtn, input), status);
  fillThumbs(thumbs, city);
  return body;
}

function fillCard(card, city) {
  const open = state.open.has(city.id);
  const n = photosOf(city.id).length;
  card.className = open ? 'city open' : 'city';
  const header = el('button', {
    class: 'row', type: 'button', 'aria-expanded': String(open),
    onclick: () => {
      if (state.open.has(city.id)) state.open.delete(city.id); else state.open.add(city.id);
      fillCard(card, city);
    },
  },
  el('span', { class: 'name', text: city.name }),
  el('span', { class: 'country', text: city.country }),
  el('span', { class: n ? 'badge has' : 'badge', text: n ? `${n} kép` : 'nincs kép' }),
  el('span', { class: 'chev', 'aria-hidden': 'true', text: open ? '▾' : '▸' }));
  card.replaceChildren(header);
  if (open) card.append(buildBody(city));
}

function visibleCities() {
  const q = norm(state.filter.trim());
  return state.cities.filter((c) =>
    (!q || norm(`${c.name} ${c.country}`).includes(q)) && (!state.onlyWithPhotos || photosOf(c.id).length));
}

function updateSummary() {
  const total = state.cities.length;
  const withPhotos = state.cities.filter((c) => photosOf(c.id).length).length;
  let photos = 0;
  for (const list of state.photosByCity.values()) photos += list.length;
  summaryEl.textContent = `${total} város · ${withPhotos} városhoz van kép · összesen ${photos} kép`;
}

function renderList() {
  const cities = visibleCities();
  listEl.replaceChildren(...(cities.length
    ? cities.map((city) => { const card = el('div', { class: 'city', 'data-id': city.id }); fillCard(card, city); return card; })
    : [el('p', { class: 'status', text: 'Nincs a szűrésnek megfelelő város.' })]));
  updateSummary();
}

// ---------- Új város ----------
function buildAddForm() {
  const name = el('input', { type: 'text', maxlength: '80', autocomplete: 'off', placeholder: 'pl. Gdańsk' });
  const country = el('input', { type: 'text', maxlength: '80', autocomplete: 'off', placeholder: 'pl. Lengyelország' });
  const lat = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '54.352' });
  const lon = el('input', { type: 'text', inputmode: 'decimal', autocomplete: 'off', placeholder: '18.6466' });
  const msg = el('p', { class: 'status', role: 'status' });
  const submit = el('button', { class: 'btn primary small', type: 'submit', text: 'Város hozzáadása' });

  // A Google Térképről másolt „47.4979, 19.0402” egy kattintással mindkét mezőbe kerül.
  lat.addEventListener('paste', (e) => {
    const text = (e.clipboardData?.getData('text') || '').trim();
    const m = text.match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
    if (m) { e.preventDefault(); lat.value = m[1]; lon.value = m[2]; }
  });

  const num = (s) => Number.parseFloat(s.trim().replace(',', '.'));
  const form = el('form', {
    class: 'add-city',
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      msg.className = 'status';
      const n = name.value.trim();
      const c = country.value.trim();
      const la = num(lat.value);
      const lo = num(lon.value);
      const fail = (text) => { msg.className = 'status error-text'; msg.textContent = text; };
      if (!n) return fail('Add meg a város nevét.');
      if (!Number.isFinite(la) || !Number.isFinite(lo) || Math.abs(la) > 90 || Math.abs(lo) > 180) {
        return fail('A szélesség és a hosszúság szám legyen (pl. 54.352 és 18.6466).');
      }
      const [x, y] = project(lo, la);
      if (!isOnMap(x, y)) {
        return fail('Ez a pont kívül esik a térképen. A térkép nagyjából Izlandtól Isztambulig és Máltától Észak-Norvégiáig terjed.');
      }
      submit.disabled = true;
      msg.textContent = 'Mentés…';
      const { data: row, error } = await sb.from('cities')
        .insert({ name: n, country: c, lat: la, lon: lo })
        .select('id, name, country, lat, lon').single();
      submit.disabled = false;
      if (error) return fail(error.code === '23505' ? 'Ilyen nevű város ebben az országban már szerepel.' : `Nem sikerült: ${friendlyError(error)}`);
      state.cities.push(row);
      state.cities.sort((a, b) => a.name.localeCompare(b.name, 'hu'));
      state.open.add(row.id);
      state.filter = '';
      searchInput.value = '';
      renderList();
      name.value = ''; country.value = ''; lat.value = ''; lon.value = '';
      msg.textContent = `„${row.name}” hozzáadva. Fent megtalálod, és feltöltheted hozzá a képeket.`;
      listEl.querySelector(`[data-id="${row.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    },
  },
  el('h2', { text: 'Új város' }),
  el('div', { class: 'grid' },
    el('label', { class: 'field' }, el('span', { text: 'Név' }), name),
    el('label', { class: 'field' }, el('span', { text: 'Ország' }), country),
    el('label', { class: 'field' }, el('span', { text: 'Szélesség (lat)' }), lat),
    el('label', { class: 'field' }, el('span', { text: 'Hosszúság (lon)' }), lon)),
  el('p', { class: 'hint', text: 'Koordináta: a Google Térképen kattints hosszan a városra (vagy jobb gombbal), és a felugró első sor a két szám („54.352, 18.6466”). Ezt egyben bemásolhatod a Szélesség mezőbe, szétosztja magától. Tizedespontot használj.' }),
  submit, msg);
  return form;
}

// ---------- Idézetek ----------
const QUOTE_FIELDS = 'id, body, author, created_at';

function buildQuotesPanel() {
  const list = el('div', { class: 'list' });
  const count = el('p', { class: 'summary' });
  const msg = el('p', { class: 'status', role: 'status' });
  const fail = (text) => { msg.className = 'status error-text'; msg.textContent = text; };

  function quoteItem(q) {
    const card = el('div', { class: 'quote-item' });

    const view = () => {
      const del = twoStep(el('button', { class: 'btn danger small', type: 'button' }), 'Törlés', async () => {
        const { error } = await sb.from('quotes').delete().eq('id', q.id);
        if (error) { fail(`A törlés nem sikerült: ${friendlyError(error)}`); return; }
        state.quotes = state.quotes.filter((x) => x.id !== q.id);
        msg.className = 'status';
        msg.textContent = '';
        render();
      }, 'Biztosan törlöd?');
      // Figyelem: a DOM replaceChildren a null-t „null” szövegként írná ki, ezért nem adunk át üres elemet.
      card.replaceChildren(...[
        el('p', { class: 'q-body', text: q.body }),
        q.author ? el('p', { class: 'q-author', text: `— ${q.author}` }) : null,
        el('div', { class: 'upload-row' },
          el('button', { class: 'btn ghost small', type: 'button', text: 'Szerkesztés', onclick: edit }), del),
      ].filter(Boolean));
    };

    const edit = () => {
      const body = el('textarea', { maxlength: '600', 'aria-label': 'Az idézet szövege' });
      body.value = q.body;
      const author = el('input', { type: 'text', maxlength: '120', autocomplete: 'off', 'aria-label': 'Szerző' });
      author.value = q.author || '';
      const err = el('p', { class: 'status error-text', role: 'alert' });
      const save = el('button', {
        class: 'btn primary small', type: 'button', text: 'Mentés',
        onclick: async () => {
          err.textContent = '';
          const b = body.value.trim();
          if (!b) { err.textContent = 'Az idézet szövege nem lehet üres.'; return; }
          save.disabled = true;
          const { data, error } = await sb.from('quotes')
            .update({ body: b, author: author.value.trim() || null }).eq('id', q.id).select(QUOTE_FIELDS).single();
          save.disabled = false;
          if (error) { err.textContent = `Nem sikerült menteni: ${friendlyError(error)}`; return; }
          Object.assign(q, data);
          view();
        },
      });
      card.replaceChildren(
        el('label', { class: 'field' }, el('span', { text: 'Idézet' }), body),
        el('label', { class: 'field' }, el('span', { text: 'Szerző (nem kötelező)' }), author),
        err,
        el('div', { class: 'upload-row' }, save, el('button', { class: 'btn ghost small', type: 'button', text: 'Mégsem', onclick: view })));
      body.focus();
    };

    view();
    return card;
  }

  function render() {
    count.textContent = `${state.quotes.length} idézet`;
    list.replaceChildren(...(state.quotes.length
      ? state.quotes.map(quoteItem)
      : [el('p', { class: 'status', text: 'Még nincs idézet. Amíg egy sincs, az app kihagyja az idézetes kérdést.' })]));
  }

  const body = el('textarea', { maxlength: '600', placeholder: 'Az idézet szövege…', 'aria-label': 'Az idézet szövege' });
  const author = el('input', { type: 'text', maxlength: '120', autocomplete: 'off', placeholder: 'Szerző (nem kötelező)', 'aria-label': 'Szerző' });
  const submit = el('button', { class: 'btn primary small', type: 'submit', text: 'Idézet hozzáadása' });
  const form = el('form', {
    class: 'add-city',
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      msg.className = 'status';
      const b = body.value.trim();
      if (!b) return fail('Írd be az idézet szövegét.');
      submit.disabled = true;
      msg.textContent = 'Mentés…';
      const { data, error } = await sb.from('quotes')
        .insert({ body: b, author: author.value.trim() || null }).select(QUOTE_FIELDS).single();
      submit.disabled = false;
      if (error) return fail(`Nem sikerült: ${friendlyError(error)}`);
      state.quotes.push(data);
      body.value = '';
      author.value = '';
      msg.textContent = 'Idézet hozzáadva.';
      render();
    },
  },
  el('h2', { text: 'Új idézet' }),
  el('label', { class: 'field' }, el('span', { text: 'Idézet' }), body),
  el('label', { class: 'field' }, el('span', { text: 'Szerző (nem kötelező)' }), author),
  submit, msg);

  render();
  return el('div', { class: 'panel' },
    el('p', { class: 'hint', text: 'Ha a sorsolt kép után a „Kérek még egyet” gombot nyomják, ezek közül kap egy véletlenszerűt – az előzőtől eltérőt. Az idézet szövege sima szöveg, sortörést is tehetsz bele.' }),
    count, list, form);
}

// ---------- Oldal ----------
let searchInput;

async function showAdmin() {
  root.replaceChildren(el('p', { class: 'status', text: 'Betöltés…' }));
  try {
    await loadAll();
  } catch (e) {
    if (isAuthProblem(e)) { await sb.auth.signOut(); return; }
    root.replaceChildren(el('div', { class: 'center-box' },
      el('p', { class: 'error-text', text: `Nem sikerült betölteni: ${friendlyError(e)}` }),
      el('button', { class: 'btn primary', type: 'button', text: 'Újra', onclick: showAdmin })));
    return;
  }
  summaryEl = el('p', { class: 'summary' });
  listEl = el('div', { class: 'list' });
  searchInput = el('input', {
    type: 'search', class: 'search', placeholder: 'Keresés városra vagy országra…', autocomplete: 'off',
    oninput: () => { state.filter = searchInput.value; renderList(); },
  });
  const only = el('input', {
    type: 'checkbox',
    onchange: () => { state.onlyWithPhotos = only.checked; renderList(); },
  });
  const citiesPanel = el('div', { class: 'panel' },
    el('p', { class: 'hint', text: 'A sorsolás csak azok közül a városok közül választ, ahol van legalább egy kép. Az ugrálásban az összes város szerepel.' }),
    summaryEl,
    el('div', { class: 'toolbar' }, searchInput, el('label', { class: 'check' }, only, ' Csak képpel rendelkezők')),
    listEl,
    buildAddForm());
  const quotesPanel = buildQuotesPanel();
  const tabCities = el('button', { class: 'tab', type: 'button', text: 'Városok és képek', onclick: () => pick('cities') });
  const tabQuotes = el('button', { class: 'tab', type: 'button', text: 'Idézetek', onclick: () => pick('quotes') });
  function pick(which) {
    state.tab = which;
    citiesPanel.hidden = which !== 'cities';
    quotesPanel.hidden = which !== 'quotes';
    for (const [name, btn] of [['cities', tabCities], ['quotes', tabQuotes]]) {
      btn.classList.toggle('active', name === which);
      btn.setAttribute('aria-pressed', String(name === which));
    }
  }
  root.replaceChildren(
    el('header', {},
      el('h1', { text: 'Admin' }),
      el('div', { class: 'head-links' },
        el('a', { class: 'linkbtn', href: '/', text: '← Vissza az apphoz' }),
        el('button', { class: 'linkbtn', type: 'button', text: 'Kilépés', onclick: () => sb.auth.signOut() }))),
    el('div', { class: 'tabs' }, tabCities, tabQuotes),
    citiesPanel, quotesPanel);
  pick(state.tab);
  renderList();
}

function showLogin() {
  root.replaceChildren(el('div', { class: 'center-box' }, buildLogin({
    title: 'Admin',
    subtitle: 'Lépj be az admin fiókkal.',
    onSignedIn: boot,
  })));
}

function showNoAccess() {
  root.replaceChildren(el('div', { class: 'center-box' },
    el('p', { class: 'sub', text: 'Ehhez az oldalhoz nincs jogosultságod.' }),
    el('a', { class: 'btn primary', href: '/', text: 'Vissza az apphoz' }),
    el('button', { class: 'linkbtn', type: 'button', text: 'Kilépés', onclick: () => sb.auth.signOut() })));
}

async function boot() {
  const session = await currentSession();
  if (!session) { showLogin(); return; }
  if (!(await checkAdmin(session.user.id))) { showNoAccess(); return; }
  await showAdmin();
}

sb.auth.onAuthStateChange((event) => {
  if (event === 'SIGNED_OUT') showLogin();
});

boot();
