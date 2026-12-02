# Rossz Kedv Esetére

Élő cím: https://rosszkedv.domapp.link

- Statikus oldal, nincs build-lépés; a repó gyökere maga az oldal (`netlify.toml`: `publish = "."`).
- Hosting: Cloudflare Pages, `rosszkedv` projekt, GitHub-hoz kötve: **a `main` ágra küldött módosítás automatikusan élesedik** (1–2 perc). A régi Netlify-projekt (rossz-kedv-m4q7x2.netlify.app) tartaléknak megmaradt, de már nem frissül.
- A `netlify.toml` a Cloudflare-en hatástalan; a `_headers` érvényes.
- Adatbázis: Supabase `yykrimvaagjqqovkdjfo` (közös a Trailerterem/ETELE Termek és a CineBro appal). A `js/config.js` publishable kulcsa nyilvános, az írást az RLS védi. Titkos kulcs nem kerülhet a repóba.
- Service worker (`sw.js`): ha a gyorsítótárazott fájlok változnak, emeld a `VERSION` értékét, különben a telepített app a régit mutatja.
- A repó 2026-12-01-én az élő oldalból (Netlify) lett feltöltve; a korábbi forrás a Netlify belső gitjében volt.
- **Jelszavas kapu:** `functions/_middleware.js` (közös a domapp.link appjaival; forrás: `Doemper23/domapp`, `gate/_middleware.js`).
  Csak jelszó; a jelszó a Supabase `public.app_gates` táblájában (app kulcs: `rosszkedv`), a domapp.link admin menüjében állítható.
  A `manifest.webmanifest`, az ikonok és a `robots.txt` belépés nélkül is elérhetők (a telepíthető app miatt).
- **Csak a kapu jelszava kell (2026-12-02, Döme kérése):** a kapu mögött az app magától lép be egy csak olvasó
  Supabase-fiókkal (`rosszkedv-reader@domapp.link`, nem admin) a `functions/api/session.js` végponton keresztül.
  A fiók jelszava csak a Pages-projekt titkos változójában van (`RK_READER_EMAIL`, `RK_READER_PASSWORD`).
  Az adatok RLS-e változatlan (csak bejelentkezett olvashat), így a fotók a kaput megkerülve sem érhetők el.
  Kilépés: a kapu-belépés is megszűnik (`/__gate/logout`). Képfeltöltés/admin: `/admin.html`, a saját admin fiókkal.
