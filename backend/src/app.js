const express = require("express");
const app = express();
const cors = require("cors");
const helmet = require("helmet");
const mongoose = require("mongoose");
const path = require("path");
const fs = require("fs");
/* AZ ENV-ET A NODE TÖLTI BE, nem egy csomag. A `dotenv`-et leváltottuk a Node 22
   natív `--env-file` kapcsolójára (l. deploy/notes.service ExecStart és a package.json
   `start`/`dev` szkriptjei: `node --env-file=.env …`). Két okból: (1) eggyel kevesebb
   függőség a boot-úton; (2) a dotenv induláskor rotáló reklám-"tippet" írt a naplóba,
   külső domainnel együtt (mérve 2026-09-17: "auth for agents [www.vestauth.com]") - egy
   nulla-3.-fél elvű projekt naplójába kéretlen külső hivatkozás ne kerüljön. A `--env-file`
   némán, kiírás nélkül tölt; ha a fájl hiányzik, HANGOSAN elhasal (explicit jobb). A
   tesztek az env-et közvetlenül állítják (nem env-fájlból), ezért a `node --test` nem kap
   `--env-file`-t - a scriptek (daily-export, check-ordering) is így indulnak vele. */
const env = process.env;
const routes = require("./routes");
const serverError = require("./serverError");
const {logInfo, logError} = require("./log");
const csp = require("./csp");
const noStore = require("./middleware/noStore");
const notFound = require("./middleware/notFound");
const sameOrigin = require("./middleware/sameOrigin");
const {permissionsPolicy} = require("./middleware/permissionsPolicy");
const {flushOnShutdown} = require("./counterWatermark");
const {scheduleDeviceSecretSweep} = require("./deviceSecrets");
const {sealLegacyDraftKeys} = require("./draftKey");
// A CORS beállítása - a szinkron fejlécével együtt (corsOptions.js).
const {corsOptions} = require("./corsOptions");

/* Élesben a backend szolgálja ki a frontend buildjét is (dist) - fejlesztésnél
   a dist hiányozhat (akkor a Vite dev szerver a frontend), ezért feltételes. */
const dist = path.join(__dirname, "../../frontend/dist");
const hasDist = fs.existsSync(dist);

/* Biztonsági fejlécek. A böngészőnek szólnak: ne találgassa a fájltípust
   (nosniff), ne engedje idegen oldalba ágyazni a lapunkat (X-Frame-Options -
   ez a "clickjacking" ellen véd: a támadó láthatatlan keretben jelenítené meg
   az appot, és a saját gombjai fölé húzná).

   A CSP-t (Content-Security-Policy) a helmet helyett a SAJÁT modulunk állítja
   (csp.js), mert a házirendbe bele kell számolni az index.html inline
   boot-szkriptjének hashét - azt pedig a ténylegesen kiszolgált fájlból olvassuk
   ki, nem kézzel másoljuk. Az indoklás és a döntések ott, egy helyen vannak.

   A COOP (Cross-Origin-Opener-Policy) SZÁNDÉKOSAN kikapcsolva marad, ez a
   HTTPS-fejezethez tartozik: a böngésző csak "megbízható" (HTTPS) origin-on veszi
   figyelembe; sima HTTP-n eldobja, és figyelmeztetést ír a konzolba. Ma tehát nem
   véd semmit, csak zajt csinál. */
app.use(helmet({contentSecurityPolicy: false, crossOriginOpenerPolicy: false}));
app.use(csp.header(path.join(dist, "index.html")));
/* A Permissions-Policy a helmet mellé, külön modulból: a helmet ma NEM adja, és a
   vágólap-kivétel indoklása egy helyen tartandó (middleware/permissionsPolicy.js). */
app.use(permissionsPolicy);

/* CORS: a böngésző szabálya, hogy egy oldal alapból csak a SAJÁT origin-jához
   (protokoll+host+port) fordulhat; a szerver a CORS-fejlécekkel engedhet
   kivételt. A buildelt frontendet ugyanez az Express adja, tehát az azonos
   origin - annak nem kell CORS. A Vite dev szerver viszont külön porton (5173)
   fut, és a frontend/.env szerint UGYANEZT a backendet hívja: onnan a kérés
   idegen origin-nak számít, tehát kell neki.

   A lista SZÁNDÉKOSAN env-ből jön, és NEM a NODE_ENV-hez kötött: a dev szerver
   az ÉLES backendet hívja, tehát egy "élesben nincs CORS" szabály épp a
   fejlesztést lövi le. (Pontosan ez történt: a bejelentkezés és a listázás
   némán elhalt az 5173-on.)

   A korábbi sima cors() BÁRMELY origin-t engedte. A névszerinti lista ennél
   szűkebb; netre menet a CORS_ORIGINS ürítésével minden idegen origin kizárható. */
const corsOrigins = (env.CORS_ORIGINS ?? "").split(",").map((origin) => origin.trim()).filter(Boolean);
/* A `credentials: true` A SÜTI MIATT KELL. A böngésző cross-origin kérésnél csak
   akkor csatolja a sütit - és csak akkor engedi a választ elolvasni -, ha a
   szerver ezt kimondja. Enélkül a fejlesztői felállás (Vite az 5173-on, API a
   3001-en) némán hitelesítetlen volna: minden kérés 401, holott a böngészőben ott
   a süti. Élesben nincs jelentősége (azonos origin), de a CORS maga is csak
   fejlesztéskor kapcsol be - l. a fenti indoklást.

   A SÜTI HATÓKÖRE ETTŐL FÜGGETLENÜL RENDBEN VAN: a sütiknél a PORT nem számít,
   tehát az 5173 és a 3001 ugyanaz a "site", és a SameSite=Strict sem akadály. */
if (corsOrigins.length) app.use(cors(corsOptions(corsOrigins)));

/* CSRF: A KÉRÉS A MI OLDALUNKRÓL INDULT-E. A süti-alapú hitelesítés óta a
   böngésző magától küldi a munkamenetet, tehát egy idegen oldalról indított kérés
   hitelesített volna - ezt zárja le, MÁSODIK rétegként a süti SameSite=Strict
   jelzője mellett (az indoklás: middleware/sameOrigin.js).

   A SORRENDJE LÉNYEGES, két irányban is. A CORS UTÁN áll, hogy a preflight
   válaszát ne fogja meg; és minden ÚTVONAL ELŐTT - beleértve a publikus /login-t
   is, mert a "login CSRF" (a támadó a saját fiókjába jelentkeztet be valakit)
   valódi támadás. A törzs feldolgozása (express.json) elé kerül: amit
   elutasítunk, azt fel se dolgozzuk.

   Ugyanazt az engedélyezett-lista értéket kapja, amit a CORS: fejlesztéskor a
   Vite dev szervere (5173) egy MÁSIK origin, és annak át kell jutnia. */
app.use(sameOrigin(corsOrigins));

app.use(express.json({limit: "1mb"}));   // a törzs mérete se legyen korlátlan

/* A SOURCE MAPEKET NEM SZOLGÁLJUK KI. Az éles build source mapet is legyárt
   (frontend/vite.config.js `sourcemap: true`) - az a saját hibakeresésünkhöz
   hasznos -, de a `.map` fájl a MINIFIKÁLT kódból visszaadja a teljes forrást, a
   biztonsági kommentekkel együtt. Egy futó appból ez feltétel nélkül, minden
   névtelen látogatónak kimenne (más, mint a forrás GitHubon: ott a néző választ).
   Ezért a statikus kiszolgálás ELŐTT elzárjuk: minden `.map` kérés 404. A térkép a
   buildben/gépen megmarad; ha egyszer hibakövető (pl. Sentry) kell, oda külön
   tölthető. Least privilege - ugyanaz az elv, mint a válasz-whitelisté. */
app.use((request, response, next) =>
    request.path.endsWith(".map") ? response.status(404).end() : next());

if (hasDist) app.use(express.static(dist));

/* INNENTŐL MINDEN VÁLASZ DINAMIKUS - és egyiket sem szabad letárolni. A sor
   HELYE hordozza a jelentést: a statikus build (hash-elt JS/CSS) fölötte marad,
   tehát az továbbra is gyorsítótárazódik; minden alatta következő - az életjel,
   az SPA-fallback és a teljes API - megkapja a `no-store`-t. Az indoklás és a
   sorrendet őrző teszt: middleware/noStore.js, middleware/noStore.test.js. */
app.use(noStore);

/* A kapcsolat hibája a NAPLÓZÓN át megy (log.js), két okból is: a
   `console.log`-ból `console.error` lett (a hiba a hibacsatornára való), és a
   `DATABASE` env a Postgres-jelszót tartalmazza - egy naplóba került kapcsolati
   URI volna a legsúlyosabb szivárgás. MÉRVE (2026-08-24): a mai driver a
   jelszót parse-hibánál és elérhetetlen hosztnál sem írja ki; a redaktor a nem
   mért utakra és a jövőbeli verziókra szól. */
mongoose.connect(env.DATABASE)
    .then(() => {
        logInfo("Az adatbázis-kapcsolat él.");
        /* A lejárt eszköz-titkok napi söprése - a kapcsolat UTÁN indul, hogy az első futás ne a
           Mongoose kapcsolódás előtti pufferében várjon (az indoklás: deviceSecrets.js). Minden
           futás egy sort ír: ha a sor elmarad, a söprés áll, nem csak „nem volt mit törölni". */
        scheduleDeviceSecretSweep({
            onDone: (removed) => logInfo(`Eszköz-titok-söprés: ${removed} lejárt titok törölve.`),
            onError: (error) => logError("Eszköz-titok-söprés", error),
        });
        /* A még nyíltan tárolt piszkozat-kulcsok borsozott alakra írása (l. draftKey.js). Ugyanaz a
           naplózási elv: a sor minden induláskor megjelenik, a 0 is hír (nincs több nyílt kulcs). */
        sealLegacyDraftKeys().then(
            (sealed) => logInfo(`Piszkozat-kulcsok: ${sealed} nyílt kulcs borsozott alakra írva.`),
            (error) => logError("Piszkozat-kulcsok átírása", error));
    })
    .catch((error) => logError("Adatbázis-kapcsolat", error));

/* Életjel a monitorozásnak. SZÁNDÉKOSAN hitelesítés nélküli: épp akkor kell
   válaszolnia, amikor baj van, és egy figyelő eszköznek nincs tokenje.
   Cserébe semmi olyat nem árul el, amit egy kívülálló ne tudna kikövetkeztetni
   abból, hogy az app válaszol-e. A hiba RÉSZLETE korábban benne volt a
   válaszban (error.message) - az már a belső működésről beszélt, ezért csak a
   naplóba megy. */
app.get("/health", async (request, response) => {
    try {
        await mongoose.connection.db.admin().ping();
        response.json({status: "ok", database: "ok"});
    } catch (error) {
        logError("Health: az adatbázis nem válaszol", error);
        /* A `status` NEM maradhat "ok", ha az adatbázis nem válaszol (az
           átvizsgálás találata, 2026-08-18): a válasz eddig egyszerre mondta a
           503-at és azt, hogy minden rendben. A mi figyelőnk a HTTP-kódot nézi
           (deploy/health-check.sh, `%{http_code}`), tehát a hiba ma nem sülne el
           - de egy jövőbeli eszköz (vagy egy ember) a törzset olvasva pont az
           ellenkezőjét hinné a valóságnak. Az app maga válaszol, az adatbázisa
           viszont nem: ez a "degraded". */
        response.status(503).json({status: "degraded", database: "unreachable"});
    }
});

/* SPA-fallback: minden GET kérésre az index.html megy vissza (a valódi
   fájlokat feljebb az express.static már kiszolgálta) - az útvonalat
   (pl. /signup, később /movies/comedy) a kliensoldali router értelmezi.
   A route-ok ELŐTT kell állnia, mert az auth middleware minden metódust
   elkapna; az API-végpontok POST-ok, így a GET-fallback nem üti őket. */
if (hasDist) app.get("/*splat", (request, response) =>
    response.sendFile(path.join(dist, "index.html")));

app.use(routes);

/* Illeszkedés nélküli kérés: egységes, szűkszavú 404 - a keret beépített, az
   utat visszatükröző és az Express-t eláruló 404-e HELYETT (l. notFound.js). A
   route-ok UTÁN (hogy csak a valóban illeszkedés nélküli kérés jusson ide), de a
   hibakezelő ELŐTT (az a dobott hibáké, nem a nem-létező útvonalé). A sorrendet a
   notFound.test.js forrásból is őrzi. */
app.use(notFound);

/* Végső háló minden VÁRATLAN hibára: ha egy útvonalon kicsúszik valami (dobott
   kivétel vagy elutasított promise - az Express 5 mindkettőt ide irányítja),
   ez válaszol.

   Enélkül az Express beépített kezelője felelne, az pedig a TELJES stack
   trace-t visszaküldi a kliensnek, és csak a NODE_ENV=production némítja el.
   Vagyis a titoktartás egy környezeti változó meglétén múlna: ha a unit egyszer
   elveszti az Environment sorát, csendben elkezdene belső részleteket
   szivárogtatni, és semmi nem jelezné. Legyen inkább explicit.

   A négy paraméter kötelező (a next akkor is, ha nem hívjuk): az Express EBBŐL
   ismeri fel, hogy ez hibakezelő és nem sima middleware. */
// eslint-disable-next-line no-unused-vars
app.use((error, request, response, next) =>
    serverError(response, error, `${request.method} ${request.path}`));

app.listen(env.PORT, env.HOST, () => logInfo("A szerver fut."));

// LEÁLLÁSKOR a vízjel a lemezre (az indoklás: counterWatermark.js flushOnShutdown).
flushOnShutdown(require("./watermark"), {onError: (error) => logError("A vízjel mentése leálláskor", error)});
