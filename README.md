# Rossz Kedv Esetére

Élő cím: https://rosszkedv.domapp.link (régi: https://rossz-kedv-m4q7x2.netlify.app)

- Statikus oldal, nincs build-lépés; a repó gyökere maga az oldal (`netlify.toml`: `publish = "."`).
- Hosting: Netlify, „rossz-kedv-m4q7x2” projekt. A `main` ágra küldött módosítás automatikusan élesedik (ha a Netlify-projekt a repóhoz van kötve).
- Adatbázis: Supabase `yykrimvaagjqqovkdjfo` (közös a Trailerterem/ETELE Termek és a CineBro appal). A `js/config.js` publishable kulcsa nyilvános, az írást az RLS védi. Titkos kulcs nem kerülhet a repóba.
- Service worker (`sw.js`): ha a gyorsítótárazott fájlok változnak, emeld a `VERSION` értékét, különben a telepített app a régit mutatja.
- A repó 2026-12-01-én az élő oldalból (Netlify) lett feltöltve; a korábbi forrás a Netlify belső gitjében volt.
