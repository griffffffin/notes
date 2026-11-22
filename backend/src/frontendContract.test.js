/* AMIT A KÉT CSOMAG KÖZÖSEN TUD - és amit eddig csak komment tartott össze.

   A frontend és a backend külön npm-csomag: külön telepítés, külön build, közöttük
   JSON. Egyetlen sor kódot sem osztanak meg, tehát semmilyen eszköz - se fordító,
   se linter, se a TypeScript - nem látja, ha egy érték az egyik oldalon
   megváltozik, a másikon nem. Ma ezeket a kötéseket KOMMENTEK tartják ("a 15 perc
   a kliens tétlenségi határával egyezik, a kettőt EGYÜTT kell módosítani") - az
   pedig annyit ér, amennyit a következő módosító elolvas belőle.

   Mind a négy kötés NÉMÁN romlik el, és mind más módon:

     - a token élettartama: ha a kliens órája hosszabb lenne, a felület használhatónak
       látszana, miközben a szerver már minden kérést 401-gyel dob vissza;
     - a jelszó-szabály: ha a backend szigorodna, a felület átengedné a regisztrációt,
       és a felhasználó a szerver hibaüzenetébe futna bele - vagy fordítva, a felület
       tiltana meg olyan jelszót, amit a rendszer elfogadna;
     - a betűméret-tartomány: a stepper olyan értékig engedne, amit a validátor
       elutasít - a mentés 400-zal bukna, látszólag ok nélkül;
     - a betűméret ALAPÉRTÉKE: ha elcsúszna, a mező nélküli régi idézetek a listában
       más méretben jelennének meg, mint a szerkesztőben. Semmi nem hibázik, csak
       ugrik a szöveg.

   A TESZT SZÁNDÉKOSAN NEM RÖGZÍTI AZ ÉRTÉKEKET, csak azt, hogy a két oldal
   ugyanazt mondja. A 15 perc szabadon lehet 20 vagy 10 - de csak mindkét helyen.

   Ugyanaz a minta, mint a scripts/backupPaths.test.js-é (ott három fájl, két
   nyelv); ez a testvére a csomaghatáron. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const REPO_ROOT = path.join(__dirname, "../..");

/* A frontend-fájlt KITERJESZTÉS NÉLKÜL keressük. Nem kényelmi kérdés: a
   TypeScript-átállás alatt ugyanaz a modul hol .jsx, hol .tsx - egy bedrótozott
   kiterjesztés attól a naptól nem találná a fájlt, és a teszt "nem találom"
   helyett akár csendben mást vizsgálna. (A napi export felderítőjén ugyanez a
   csapda sült el, l. scripts/exportSections.js.) */
function resolveSource(relativeBase) {
    for (const extension of [".ts", ".tsx", ".js", ".jsx"]) {
        const candidate = path.join(REPO_ROOT, relativeBase + extension);
        if (fs.existsSync(candidate)) return candidate;
    }
    assert.fail(`Nem találom ezt a forrásfájlt (semmilyen kiterjesztéssel): ${relativeBase}`);
}

/* Egy érték kiolvasása a fájl SZÖVEGÉBŐL, nem a modult betöltve. Azért szövegből,
   mert a frontend-modulokat ez a (Node-os, jsdom nélküli) tesztfutó nem tudja
   betölteni: JSX-et tartalmaznak és böngésző-API-kra hivatkoznak.

   A HIÁNYZÓ MINTA BUKÁS, nem kihagyás. Ha valaki átírja a konstans alakját, arról
   tudni KELL - különben a teszt attól kezdve zölden futna, és közben semmit nem
   őrizne. Ez a fajta "elnémult őr" rosszabb, mint ha teszt sem lenne. */
function declared(relativeBase, pattern, what) {
    const file = resolveSource(relativeBase);
    const match = fs.readFileSync(file, "utf8").match(pattern);
    assert.ok(match, `Nem találtam meg (${what}) itt: ${path.relative(REPO_ROOT, file)} - ` +
        `a minta (${pattern}) nem illeszkedik. Ha a konstans alakja változott, ezt a tesztet is vezesd át.`);
    return match[1];
}

test("a token élettartama egyezik a kliens tétlenségi határával", () => {
    // backend/src/token.js: TOKEN_TTL = "15m"  →  ezredmásodpercben
    const ttl = declared("backend/src/token", /TOKEN_TTL\s*=\s*"(\d+)m"/, "a token élettartama");
    // frontend/src/idle.ts: IDLE_LOGOUT_MS = 15 * 60 * 1000
    const idle = declared("frontend/src/idle", /IDLE_LOGOUT_MS\s*=\s*(\d+)\s*\*\s*60\s*\*\s*1000/,
        "a kliens tétlenségi határa");

    assert.strictEqual(Number(ttl), Number(idle),
        `A token ${ttl} percig él, a kliens ${idle} perc tétlenség után léptet ki. ` +
        "Ha a kliensé a hosszabb, a felület használhatónak látszik, miközben a szerver már mindent 401-gyel dob vissza.");
});

test("a jelszó-szabály betűre azonos a két oldalon, a jelzőivel együtt", () => {
    /* A szabály KÉT helyen kell: a backendé a valódi kapu (a kliensnek soha nem
       hiszünk), a frontendé az azonnali visszajelzés. Az elcsúszásuk viszont
       kizárólag a felhasználót bünteti. A JELZŐ is a szabály része: a `u` nélkül a
       `\p{Ll}` nem Unicode-tulajdonság volna, hanem egy „p" betű - a szabály más
       jelszavakat engedne át. */
    const {PASSWORD_RULE} = require("./passwordRule");
    const frontend = fs.readFileSync(resolveSource("frontend/src/passwordRule"), "utf8")
        .match(/PASSWORD_RULE\s*=\s*\/(.+)\/([a-z]*);/);
    assert.ok(frontend, "Nem találom a frontend jelszó-szabályát (frontend/src/passwordRule) - ha az alakja " +
        "változott, ezt a tesztet is vezesd át.");

    assert.strictEqual(`/${frontend[1]}/${frontend[2]}`, String(PASSWORD_RULE),
        "A regisztráció jelszó-szabálya eltér a két oldalon: a felület mást enged át, mint amit a szerver elfogad.");
});

test("a jelszó normalizálási alakja egyezik a két oldalon", () => {
    /* Ha eltérne, a szerver más alakot hash-elne, mint amiből a kliens a mesterkulcsot
       származtatja: a belépés sikerülne, a mesterkulcs mégsem nyílna ki - és a mentés-
       visszafejtő (a backend alakjával) sem nyitná ki a mentést. */
    const {NORMALIZATION_FORM} = require("./passwordRule");
    const frontend = declared("frontend/src/passwordRule", /NORMALIZATION_FORM\s*=\s*"([^"]+)"/,
        "a jelszó normalizálási alakja");

    assert.strictEqual(frontend, NORMALIZATION_FORM,
        `A kliens ${frontend}, a szerver ${NORMALIZATION_FORM} alakra normalizál - a nem-ASCII jelszavú fiók ` +
        "mesterkulcsa nem nyílna ki.");
});

/* A HIBA-STÁTUSZKÓDOK. A belépő űrlap immár nem "minden hibára ugyanazt" írja ki,
   hanem a STÁTUSZKÓD alapján dönt - ezzel viszont két szám átkerült a csomaghatár
   mindkét oldalára, és onnantól némán el tud csúszni. Ha a backend a sikertelen
   belépést egy nap 401-re írja át, a felület nem hibázik: csak "nem sikerült
   elérni a szervert"-et mond a rossz jelszóra. Semmi nem jelezné.

   Miért épp ez a két kód? Mert CSAK ez a kettő hordoz külön üzenetet a felületen;
   minden más a közös "valami elromlott" ágra esik, ott nincs mit elrontani. */
test("a sikertelen belépés státusza egyezik a felület 'hibás jelszó' ágával", () => {
    const backend = declared("backend/src/controllers/Users/login",
        /BAD_LOGIN_STATUS\s*=\s*(\d+)/, "a sikertelen belépés státusza");
    const frontend = declared("frontend/src/components/User/entryError",
        /BAD_LOGIN_STATUS\s*=\s*(\d+)/, "a 'hibás név vagy jelszó' ág státusza");

    assert.strictEqual(Number(backend), Number(frontend),
        `A szerver ${backend}-t ad a rossz jelszóra, a felület ${frontend}-re írja ki a "hibás név vagy jelszó" ` +
        "üzenetet. Elcsúszva a valódi ok helyett általános hibaüzenetet látna a felhasználó.");
});

test("a névütközés státusza egyezik a felület 'foglalt név' ágával", () => {
    const backend = declared("backend/src/controllers/Users/create",
        /NAME_TAKEN_STATUS\s*=\s*(\d+)/, "a névütközés státusza");
    const frontend = declared("frontend/src/components/User/entryError",
        /NAME_TAKEN_STATUS\s*=\s*(\d+)/, "a 'foglalt név' ág státusza");

    assert.strictEqual(Number(backend), Number(frontend),
        `A szerver ${backend}-t ad a foglalt névre, a felület ${frontend}-re számít. ` +
        "Elcsúszva a regisztráció általános hibát mutatna, és a felhasználó nem tudná, hogy nevet kell váltania.");
});

test("a gyenge jelszó státusza egyezik a felület 'túl gyakori' ágával", () => {
    /* A regisztráció 422-t ad a gyenge (túl gyakori vagy a névvel egyező)
       jelszóra - a formailag rossz 400-tól megkülönböztetve. A felület erre a
       kódra írja ki, hogy válasszon egyedibbet; elcsúszva a felhasználó a
       félrevezető "helytelen formátum" üzenetet látná egy formailag jó jelszóra. */
    const backend = declared("backend/src/controllers/Users/create",
        /WEAK_PASSWORD_STATUS\s*=\s*(\d+)/, "a gyenge jelszó státusza");
    const frontend = declared("frontend/src/components/User/entryError",
        /WEAK_PASSWORD_STATUS\s*=\s*(\d+)/, "a 'túl gyakori jelszó' ág státusza");

    assert.strictEqual(Number(backend), Number(frontend),
        `A szerver ${backend}-t ad a gyenge jelszóra, a felület ${frontend}-re számít. ` +
        "Elcsúszva a felhasználó a valódi ok helyett félrevezető formátum-hibát látna.");
});

/* A PISZKOZAT-KULCS HOSSZA. A szerver GENERÁLJA (32 véletlen bájt), a kliens
   pedig ELLENŐRZI, mielőtt átvenné - ha a kettő elcsúszik, a kliens minden kulcsot
   elutasít, és onnantól NINCS piszkozat: a szerkesztő be sem nyílik, a mentetlen
   munkának nincs helyi másolata. Semmi nem hibázna a szerveren, a felhasználó
   pedig csak annyit látna, hogy "Hiba az oldal betöltése közben".

   A 32 bájt maga az AES-256 szabványa, tehát nem szabadon hangolható érték - de
   épp ezért kell őrizni: aki az egyik oldalon "optimalizálná" (AES-128-ra), annak
   a másik oldalt is át kell vezetnie. */
test("a piszkozat-kulcs hossza egyezik a két oldalon", () => {
    const backend = declared("backend/src/draftKey", /KEY_BYTES\s*=\s*(\d+)/,
        "a generált kulcs hossza");
    const frontend = declared("frontend/src/draftCrypto", /DRAFT_KEY_BYTES\s*=\s*(\d+)/,
        "az elfogadott kulcs hossza");

    assert.strictEqual(Number(backend), Number(frontend),
        `A szerver ${backend} bájtos kulcsot ad, a kliens ${frontend} bájtosat vár. ` +
        "Elcsúszva a kliens MINDEN kulcsot elutasít, és a szerkesztő nem nyílik meg.");
});

/* A BETŰMÉRET KÖTÉSEI MEGSZŰNTEK. Az E2EE-átállás után a `fontSize` a titkosított
   tartalmi blobba került (frontend/src/e2ee/content.ts), tehát a szervernek NINCS
   róla sémája - a tartomány és az alapérték immár TISZTÁN kliens-oldali konstans
   (Quotes/save.tsx), nincs mihez kötni. (A korábbi séma↔stepper és séma↔alapérték
   szerződés-tesztek, valamint a betűméret-tartomány külön middleware-tesztje
   tárgytalanná váltak.) */

/* AZ ÚJ ELEM AZONOSÍTÓJÁNAK HOSSZA - a legfrissebb csomaghatár-kötés.

   A létrehozás azonosítóját mostantól a KLIENS gyártja (frontend/src/objectId.ts),
   mert az `_id` egyedi indexe az egyetlen atomi eszközünk arra, hogy egy
   megismételt kérés ne hozzon létre másodpéldányt (backend createOnce.js). A
   szerver viszont ELLENŐRZI az alakot, és pontosan 24 hexa karaktert enged át.

   Ha a két oldal elcsúszik, az NEM néma - MINDEN létrehozás 400-at kapna -, de
   csak élesben derülne ki, és a felhasználó egy megmagyarázhatatlan hibát látna.
   Ezért itt, a határon kérjük számon: a kliens bájt-száma (csupa véletlen, időbélyeg
   nélkül - E2EE.md 6.3/D6, l. objectId.ts) pontosan annyi hexa karaktert ad, amennyit a
   szerver mintája megkövetel. */
test("a kliens által gyártott azonosító hossza egyezik a szerver ellenőrzésével", () => {
    const idBytes = declared("frontend/src/objectId", /\bID_BYTES\s*=\s*(\d+)/, "az azonosító bájtjai");
    // backend/src/middleware/validators.js: /^[0-9a-f]{24}$/i
    const required = declared("backend/src/middleware/validators",
        /\[0-9a-f\]\{(\d+)\}/, "az azonosító megkövetelt hossza");

    const produced = Number(idBytes) * 2;
    assert.strictEqual(produced, Number(required),
        `A kliens ${produced} hexa karaktert gyárt, a szerver ${required}-et vár. ` +
        "Így minden létrehozás 400-zal bukna el.");
});

/* AZ E2EE-BORÍTÉK FORMÁTUMA. A kliens gyártja (frontend/src/e2ee/aead.ts `seal`), a szerver
   íráskor SZIGORÚAN ellenőrzi (backend/src/e2ee/envelope.js - ugyanez az értelmező fut a
   mentés-visszafejtőben is). Ha a jelölő vagy az IV-hossz elcsúszik, az NEM néma - minden
   mentés 400-at kapna -, de csak élesben derülne ki. A valódi kimenet elfogadását az
   arany-vektor is bizonyítja (envelope.test.js); ez a teszt a FORRÁS konstansait köti össze,
   hogy az elcsúszás már a commitnál bukjon, ne egy újragyártott vektornál. */
test("a boríték formátum-jelölője egyezik a két oldalon", () => {
    const frontend = declared("frontend/src/e2ee/aead", /\bFORMAT\s*=\s*"([^"]+)"/, "a kliens formátum-jelölője");
    const backend = declared("backend/src/e2ee/envelope", /\bCONTENT_FORMAT\s*=\s*"([^"]+)"/,
        "a szerver által elfogadott jelölő");

    assert.strictEqual(backend, frontend,
        `A kliens "${frontend}" borítékot gyárt, a szerver "${backend}"-et fogad el - minden mentés 400-zal bukna.`);
});

test("a boríték IV-hossza egyezik a két oldalon", () => {
    const frontend = declared("frontend/src/e2ee/aead", /\bIV_BYTES\s*=\s*(\d+)/, "a kliens IV-hossza");
    const backend = declared("backend/src/e2ee/envelope", /\bIV_BYTES\s*=\s*(\d+)/, "a szerver által elfogadott IV-hossz");

    assert.strictEqual(Number(backend), Number(frontend),
        `A kliens ${frontend} bájtos IV-t ír, a szerver ${backend} bájtosat fogad el - minden mentés 400-zal bukna.`);
});

/* A BEIRATKOZÁS MÉRETEI. A szerver a becsomagolt mesterkulcsot PONTOSAN kulcs + címke
   hosszúnak, a sót pontosan a kliens só-hosszának várja (backend/src/e2ee/enrollment.js).
   Elcsúszva MINDEN regisztráció elbukna - és a mentés-visszafejtő (scripts/decrypt-export.js)
   is rossz hosszú kulcsot várna. */
test("a mesterkulcs és a KDF-só hossza egyezik a két oldalon", () => {
    const frontendKey = declared("frontend/src/e2ee/masterKey", /\bKEY_BYTES\s*=\s*(\d+)/, "a kliens mesterkulcs-hossza");
    const backendKey = declared("backend/src/e2ee/enrollment", /\bMK_BYTES\s*=\s*(\d+)/, "a szerver által várt kulcshossz");
    const frontendSalt = declared("frontend/src/e2ee/masterKey", /\bSALT_BYTES\s*=\s*(\d+)/, "a kliens só-hossza");
    const backendSalt = declared("backend/src/e2ee/enrollment", /\bSALT_BYTES\s*=\s*(\d+)/, "a szerver által várt só-hossz");

    assert.strictEqual(Number(backendKey), Number(frontendKey),
        `A kliens ${frontendKey} bájtos mesterkulcsot csomagol, a szerver ${backendKey} bájtosat vár - minden regisztráció elbukna.`);
    assert.strictEqual(Number(backendSalt), Number(frontendSalt),
        `A kliens ${frontendSalt} bájtos sót küld, a szerver ${backendSalt} bájtosat vár - minden regisztráció elbukna.`);
});

/* AZ ESZKÖZ-AZONOSÍTÓ ÉS AZ ESZKÖZ-TITOK (F3b-1 ↔ F3b-2). A kliens az azonosítót a helyi tár
   kulcsaival együtt származtatja (frontend/src/e2ee/localKeys.ts), a szerver pedig csak a
   PONTOS, kanonikus alakot fogadja el (backend/src/deviceSecrets.js) - egy hosszabb vagy
   rövidebb azonosító minden titok-kérést 400-zal buktatna, és a helyi tár mindenkinél
   memória-módba esne. A kliens kitöltés nélküli base64url-t küld; a Node
   `base64url` kódolója ugyanezt a kanonikus alakot adja, tehát a kliens bájtszámából
   kódolt minta a szerver mintájára illeszkedjen. */
test("a kliens eszköz-azonosítójának hossza a szerver kanonikus alakját adja", () => {
    const idBytes = declared("frontend/src/e2ee/localKeys", /\bDEVICE_ID_BYTES\s*=\s*(\d+)/,
        "az eszköz-azonosító bájtjai");
    const pattern = declared("backend/src/deviceSecrets", /\bDEVICE_ID\s*=\s*\/(.+?)\/;/,
        "az eszköz-azonosító mintája");

    const sample = Buffer.alloc(Number(idBytes), 0xff).toString("base64url");
    assert.match(sample, new RegExp(pattern),
        `A kliens ${idBytes} bájtos azonosítója (${sample.length} karakter) nem illik a szerver mintájára ` +
        `(/${pattern}/) - minden eszköz-titok kérés 400-zal bukna.`);
});

test("az eszköz-titok hossza egyezik a két oldalon", () => {
    const backend = declared("backend/src/deviceSecrets", /\bSECRET_BYTES\s*=\s*(\d+)/,
        "a kiadott titok hossza");
    const frontend = declared("frontend/src/e2ee/localKeys", /\bDEVICE_SECRET_BYTES\s*=\s*(\d+)/,
        "az elfogadott titok hossza");

    assert.strictEqual(Number(backend), Number(frontend),
        `A szerver ${backend} bájtos titkot ad, a kliens ${frontend} bájtosat vár - a helyi tár ` +
        "minden eszközön memória-módba esne.");
});

/* AZ IDÉZET AAD-CÍMKÉJE = A MENTÉS SZEKCIÓ-NEVE. A kliens a tartalom-borítékot `quotes|<_id>`
   AAD-dal titkosítja (frontend/src/components/Quotes/quoteSection.ts). A mentés-visszafejtő
   (scripts/decrypt-export.js) ugyanezt a címkét a mentésfájl NEVÉBŐL rakja össze, a név pedig a
   modell exportName-je (daily-export.js: "<exportName>-ÉÉÉÉ-HH-NN.json"). A két oldalt eddig semmi
   nem kötötte össze: egy átnevezett exportName (vagy kliens-címke) mellett az élő app tovább
   működne, a helyreállítás viszont minden borítékon GCM-hibával bukna - a legrosszabb pillanatban,
   amikor a mentésre tényleg szükség van. A teszt a teljes láncot járja: modell → fájlnév →
   visszafejtő. */
test("az idézet AAD-címkéje egyezik a mentésből visszaolvasott szekció-névvel", () => {
    const frontend = declared("frontend/src/components/Quotes/quoteSection", /\bname:\s*"([^"]+)"/,
        "az idézet-szekció AAD-címkéje");
    const Quotes = require("./models/quotes");
    const {deriveSection} = require("../scripts/decrypt-export");

    const restored = deriveSection(`${Quotes.exportName}-2026-01-01.json`);
    assert.strictEqual(restored, frontend,
        `A kliens "${frontend}|<_id>" AAD-dal titkosít, a visszafejtő a mentésből "${restored}|<_id>"-t ` +
        "rak össze - a mentésből egyetlen idézet sem volna visszaállítható.");
});

/* A WEBASSEMBLY JOGA A CSP-BEN. A frontend a jelszóból a kulcsot Argon2id-vel vezeti le,
   WebAssemblyben (hash-wasm, frontend/src/e2ee/masterKey.ts), a backend pedig a CSP-vel
   (csp.js) mondja meg, mit futtathat a lap. Ha a frontend használja, de a CSP nem engedi,
   élesben a regisztráció és a belépés elhasal, fejlesztés közben viszont minden működik, mert
   a Vite dev szervere nem küld CSP-t. 2026-11-19-ig pontosan így állt (MÉRVE). A fordított
   irány is hiba, csak csendesebb: ha a frontend már nem futtat WebAssemblyt, a jog
   fölöslegesen marad nyitva. Ezért a teszt azt állítja, hogy a CSP AKKOR ÉS CSAK AKKOR engedi
   a WebAssemblyt, ha a frontend WebAssembly-csomagot használ. Új ilyen csomagnál a
   WASM_PACKAGES-t bővíteni kell. */
const WASM_PACKAGES = ["hash-wasm"];

test("a CSP akkor és csak akkor engedi a WebAssemblyt, ha a frontend használja", () => {
    const frontendPackage = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "frontend/package.json"), "utf8"));
    const usesWasm = WASM_PACKAGES.some((name) => name in (frontendPackage.dependencies ?? {}));
    const {policy} = require("./csp");
    const scriptSrc = policy([]).split("; ").find((part) => part.startsWith("script-src ")) ?? "";
    const allowsWasm = scriptSrc.split(" ").includes("'wasm-unsafe-eval'");

    assert.strictEqual(allowsWasm, usesWasm, usesWasm
        ? "A frontend WebAssemblyt futtat (Argon2id), de a CSP nem engedi: élesben a belépés elhasal."
        : "A frontend már nem futtat WebAssemblyt, a CSP mégis engedi: a jogot vedd ki a csp.js-ből.");
});
