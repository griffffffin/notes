/* A CSRF-ŐR TESZTJEI.

   A hibája NEM hangos: ha ez a middleware kimarad vagy túl engedékeny lesz,
   semmi nem romlik el - a felhasználó mindent ugyanúgy használ, csak a védelem
   nincs ott. Ezért a tesztek mindkét irányt kimondják: mit ENGED át (különben a
   saját appunk törne el), és mit UTASÍT EL. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const express = require("express");
const request = require("supertest");

const sameOrigin = require("./sameOrigin");

// Dokumentációs cím (RFC 5737, példákhoz fenntartva): a teszthez bármilyen origin jó.
const DEV_ORIGIN = "http://192.0.2.10:5173";

const app = express();
app.use(sameOrigin([DEV_ORIGIN]));
app.post("/", (request_, response) => response.json({ok: true}));
app.get("/", (request_, response) => response.json({ok: true}));

test("fejléc NÉLKÜLI POST-ot elutasít - amiről nem tudunk, azt nem engedjük", async () => {
    /* Az első változat ezt átengedte, "a böngésző úgyis küld Origin-t" alapon. Az
       engedmény fölösleges: ennek az API-nak egyetlen kliense van, a saját
       frontendünk, és az böngészőből fut.

       MÉRVE (headless Chromium): a böngésző AZONOS originről indított POST-ra is
       küld `Origin`-t és `Sec-Fetch-Site: same-origin`-t - tehát a megkövetelés
       nem zárja ki a valódi használatot. Enélkül a mérés nélkül ez a szigorítás
       az egész appot használhatatlanná tehette volna, némán. */
    const response = await request(app).post("/").send({});

    assert.strictEqual(response.status, 403);
});

test("AZONOS origin-ről indult POST átmegy", async () => {
    const response = await request(app).post("/")
        .set("Origin", "http://127.0.0.1")
        .set("Host", "127.0.0.1")
        .send({});

    assert.strictEqual(response.status, 200);
});

test("IDEGEN origin-ről indult POST-ot elutasít (403)", async () => {
    const response = await request(app).post("/")
        .set("Origin", "https://tamado.example")
        .send({});

    assert.strictEqual(response.status, 403);
});

test("az ENGEDÉLYEZETT (fejlesztői) origin átmegy - a böngésző valódi fejléceivel is", async () => {
    /* A Vite dev szervere ugyanazon a hoston, másik porton fut: másik origin, de
       ugyanaz a site, ezért a böngésző az Origin mellé `Sec-Fetch-Site: same-site`-ot
       küld (MÉRVE, headless Chromium, 2026-11-19). Enélkül a fejlesztés némán elhalna:
       minden kérés 403 lenne - és pont ez történt, amíg ez a teszt a fejléc-párnak
       csak a felét (az Origin-t) küldte. A fejléc nélküli eset is marad: egy régebbi
       kliens csak Origin-t küld. */
    for (const fetchSite of ["same-site", null]) {
        let call = request(app).post("/").set("Origin", DEV_ORIGIN);
        if (fetchSite) call = call.set("Sec-Fetch-Site", fetchSite);
        const response = await call.send({});
        assert.strictEqual(response.status, 200, `Sec-Fetch-Site: ${fetchSite ?? "(nincs)"}`);
    }
});

test("a same-site egy NEM engedélyezett originről továbbra is 403", async () => {
    /* A dev-origin kivétele NÉV SZERINTI: egy ugyanazon a hoston, másik porton futó,
       a listán nem szereplő alkalmazás (ugyanaz a site) nem jut át rajta. */
    const response = await request(app).post("/")
        .set("Origin", "http://192.0.2.10:8080")
        .set("Sec-Fetch-Site", "same-site")
        .send({});

    assert.strictEqual(response.status, 403);
});

test("a Sec-Fetch-Site: cross-site POST-ot elutasít, akkor is, ha nincs Origin", async () => {
    const response = await request(app).post("/").set("Sec-Fetch-Site", "cross-site").send({});

    assert.strictEqual(response.status, 403);
});

test("a same-origin és a none átmegy, a same-site NEM", async () => {
    /* A `none` a felhasználó közvetlen műveletét jelenti (beírt cím, könyvjelző).
       A `same-site` azért nincs elfogadva, mert az AZONOS SITE, de nem azonos
       origin - nálunk nincs aldomain, tehát ez csak valami váratlan lehet. */
    for (const [value, expected] of [["same-origin", 200], ["none", 200], ["same-site", 403]]) {
        const response = await request(app).post("/").set("Sec-Fetch-Site", value).send({});
        assert.strictEqual(response.status, expected, `Sec-Fetch-Site: ${value}`);
    }
});

test("a GET-et nem érinti - az nem ír, és a statikus fájlok is így jönnek", async () => {
    const response = await request(app).get("/").set("Origin", "https://tamado.example");

    assert.strictEqual(response.status, 200);
});

/* A SORREND ŐRE, a noStore mintájára. Ha ez a middleware a route-ok MÖGÉ csúszna,
   soha nem futna le - és semmi nem szólna: az app ugyanúgy működne, a védelem
   viszont nem lenne sehol. A forrás-vizsgálat csapdája miatt MINDHÁROM sor
   megtalálását külön állítjuk (a nem illeszkedő minta üres eredménye hamis
   zöldnek látszana). */
test("az app.js-ben a CORS UTÁN és a route-ok ELŐTT áll", () => {
    const source = fs.readFileSync(path.join(__dirname, "..", "app.js"), "utf8").split("\n");
    const lineOf = (pattern, what) => {
        const index = source.findIndex((line) => pattern.test(line));
        assert.ok(index >= 0,
            `Nem találom az app.js-ben: ${what}. Ha az alakja megváltozott, ezt a ` +
            "tesztet is vezesd át - enélkül a sorrendet SEMMI nem őrzi.");
        return index;
    };

    const corsLine = lineOf(/app\s*\.\s*use\s*\(\s*cors\s*\(/, "app.use(cors(...))");
    const guardLine = lineOf(/app\s*\.\s*use\s*\(\s*sameOrigin\s*\(/, "app.use(sameOrigin(...))");
    const routesLine = lineOf(/app\s*\.\s*use\s*\(\s*routes\s*\)/, "app.use(routes)");

    assert.ok(corsLine < guardLine,
        "Az őr a CORS ELÉ került: a preflight (OPTIONS) válaszát is megfoghatja.");
    assert.ok(guardLine < routesLine,
        "Az őr a route-ok MÖGÉ került: soha nem fut le, a CSRF-védelem némán eltűnt.");
});

/* A KANONIKUS ORIGIN (APP_ORIGIN) - a Host-ból származtatott egyezés lezárása.
   A három teszt EGYÜTT bizonyít: a pozitív út, a mutáció-gyilkos, és a kontroll,
   ami kimondja, hogy a 403 PONTOSAN a kanonikus origintól van, nem valami mástól. */
const CANONICAL = "https://notes.pelda.hu";
const guardedWith = (canonical) => {
    const guarded = express();
    guarded.use(sameOrigin([], canonical));
    guarded.post("/", (request_, response) => response.json({ok: true}));
    return guarded;
};

test("kanonikus origin: a vele egyező Origin átmegy, a Host-tól FÜGGETLENÜL", async () => {
    // A Host szándékosan hamis: ha be van állítva a kanonikus origin, a Host már
    // nem számít az összehasonlításban.
    const response = await request(guardedWith(CANONICAL)).post("/")
        .set("Origin", CANONICAL)
        .set("Host", "barmi.hamis")
        .send({});

    assert.strictEqual(response.status, 200);
});

test("kanonikus origin: a hamisított Host+Origin pár NEM jut át (403)", async () => {
    /* Host==Origin==idegen: a Host-ból származtatott ownOrigin (http://tamado.example)
       EGYEZNE az Originnel, tehát a régi ellenőrzés ÁTENGEDNÉ. A kanonikus origin
       lezárja. EZ a mutáció-gyilkos: ha az `own` visszaáll csupán `ownOrigin(request)`-re,
       ez a teszt bukik. */
    const response = await request(guardedWith(CANONICAL)).post("/")
        .set("Origin", "http://tamado.example")
        .set("Host", "tamado.example")
        .send({});

    assert.strictEqual(response.status, 403);
});

test("kanonikus origin NÉLKÜL ugyanaz a hamisított pár átmegy - a fenti 403 KONTROLLJA", async () => {
    /* Ugyanaz a kérés, de canonicalOrigin nélkül (a mai visszaeső viselkedés): a
       Host-ból származtatott origin egyezik az Originnel, tehát átmegy. Ez KÜLÖN
       kimondja, hogy az előző teszt 403-át PONTOSAN a kanonikus origin okozza -
       enélkül a mutáció-gyilkos „ekvivalens mutánst" is elfogadhatna. */
    const response = await request(guardedWith(undefined)).post("/")
        .set("Origin", "http://tamado.example")
        .set("Host", "tamado.example")
        .send({});

    assert.strictEqual(response.status, 200);
});
