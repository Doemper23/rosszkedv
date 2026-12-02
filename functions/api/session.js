// Rossz Kedv: automatikus belépés a jelszavas kapu mögött.
// A functions/_middleware.js (kapu) minden kérést előbb ellenőriz, ide csak a jelszóval belépett látogató jut el.
// A belső, csak olvasó Supabase-fiókkal lép be (RK_READER_EMAIL / RK_READER_PASSWORD, a Pages-projekt titkos
// változói), és a munkamenetet adja vissza a böngészőnek. Admin jogot ez a fiók nem kap.
const SUPABASE_URL = 'https://yykrimvaagjqqovkdjfo.supabase.co';
const SUPABASE_KEY = 'sb_publishable_K60mdX2e28vrwhjC7bgtDA_Dfn7NrY2';

export async function onRequestPost({ env }) {
  if (!env.RK_READER_EMAIL || !env.RK_READER_PASSWORD) {
    return Response.json({ error: 'Az automatikus belépés nincs beállítva.' }, { status: 503 });
  }
  const res = await fetch(`${env.RK_TEST_SUPABASE_URL || SUPABASE_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: env.RK_READER_EMAIL, password: env.RK_READER_PASSWORD }),
  });
  if (!res.ok) return Response.json({ error: 'Az automatikus belépés nem sikerült.' }, { status: 502 });
  const s = await res.json();
  return Response.json(
    { access_token: s.access_token, refresh_token: s.refresh_token },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
