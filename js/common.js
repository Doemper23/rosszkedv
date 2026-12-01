// Közös segédek: Supabase-kliens, vetítés, DOM-építés, belépés.
import { SUPABASE_URL, SUPABASE_KEY } from './config.js';
import { MAP } from './map-data.js';

export const sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

// ---------- DOM ----------
export function el(tag, props = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

export function svgEl(tag, attrs = {}) {
  const node = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// ---------- Vetítés (Lambert-féle szögtartó kúpvetület, a gen-map.mjs-sel azonos képlet) ----------
const R = Math.PI / 180;
const tany = (y) => Math.tan((Math.PI / 2 + y) / 2);
const P = MAP.proj;
const phi0 = P.phi0 * R;
const phi1 = P.phi1 * R;
const N = Math.log(Math.cos(phi0) / Math.cos(phi1)) / Math.log(tany(phi1) / tany(phi0));
const F = (Math.cos(phi0) * Math.pow(tany(phi0), N)) / N;

export function project(lon, lat) {
  const l = (lon - P.lon0) * R;
  const p = Math.max(-89.5, Math.min(89.5, lat)) * R;
  const r = F / Math.pow(tany(p), N);
  return [P.ox + P.k * r * Math.sin(N * l), P.oy - P.k * (F - r * Math.cos(N * l))];
}

export function isOnMap(x, y, margin = 12) {
  return x >= margin && x <= MAP.W - margin && y >= margin && y <= MAP.H - margin;
}

// ---------- Hálózat / hibák ----------
export async function fetchAll(makeQuery, pageSize = 1000) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery().range(from, from + pageSize - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < pageSize) return rows;
  }
}

export function withTimeout(promise, ms, message = 'Időtúllépés') {
  let timer;
  const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), ms); });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

export function isAuthProblem(err) {
  const text = `${err?.message || ''} ${err?.code || ''}`;
  return /jwt|token|PGRST30|not authenticated|invalid claim/i.test(text) || err?.status === 401;
}

export function friendlyError(err) {
  if (!navigator.onLine) return 'Nincs internetkapcsolat.';
  if (isAuthProblem(err)) return 'A belépés lejárt, lépj be újra.';
  if (/fetch|network|timeout|időtúllépés|load failed/i.test(err?.message || '')) {
    return 'Nem sikerült elérni a szervert. Próbáld újra egy kicsit később.';
  }
  return 'Valami nem sikerült. Próbáld újra.';
}

// ---------- Belépés ----------
function loginErrorText(error) {
  const msg = `${error?.message || ''}`;
  if (!navigator.onLine || /fetch|network|retryable/i.test(`${error?.name} ${msg}`)) {
    return 'Nincs kapcsolat. Ellenőrizd az internetet, és próbáld újra.';
  }
  if (/invalid login/i.test(msg) || error?.status === 400) return 'Hibás e-mail-cím vagy jelszó.';
  if (/not confirmed/i.test(msg)) return 'Az e-mail-cím még nincs megerősítve.';
  if (error?.status === 429) return 'Túl sok próbálkozás. Várj egy kicsit, aztán próbáld újra.';
  return 'Nem sikerült belépni. Próbáld újra.';
}

function field(label, input) {
  return el('label', { class: 'field' }, el('span', { text: label }), input);
}

export function buildLogin({ title, subtitle, onSignedIn }) {
  const err = el('p', { class: 'error', role: 'alert' });
  const email = el('input', {
    type: 'email', name: 'email', autocomplete: 'username', inputmode: 'email',
    autocapitalize: 'none', spellcheck: 'false',
  });
  const pass = el('input', { type: 'password', name: 'password', autocomplete: 'current-password' });
  const btn = el('button', { class: 'btn primary', type: 'submit', text: 'Belépés' });
  const form = el('form', {
    class: 'login',
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      err.textContent = '';
      if (!email.value.trim() || !pass.value) {
        err.textContent = 'Add meg az e-mail-címet és a jelszót.';
        return;
      }
      btn.disabled = true;
      btn.textContent = 'Belépés…';
      let result;
      try {
        result = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pass.value });
      } catch (ex) {
        result = { error: ex };
      }
      btn.disabled = false;
      btn.textContent = 'Belépés';
      if (result.error) { err.textContent = loginErrorText(result.error); return; }
      pass.value = '';
      onSignedIn();
    },
  }, el('h1', { text: title }), el('p', { class: 'sub', text: subtitle }),
  field('E-mail', email), field('Jelszó', pass), err, btn);
  return form;
}

export async function currentSession() {
  const { data } = await sb.auth.getSession();
  return data?.session ?? null;
}

export async function checkAdmin(userId) {
  const { data, error } = await sb.from('admins').select('user_id').eq('user_id', userId).maybeSingle();
  if (error) { console.warn('admin-ellenőrzés:', error.message); return false; }
  return !!data;
}

export function registerServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch((e) => console.warn('service worker:', e));
    });
  }
}
