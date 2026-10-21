/* A KÖZÖS BORÍTÉK-ÉRTELMEZŐ tesztjei (envelope.js) — a szigorú base64, a boríték alakja, a
   valódi frontend-kimenet elfogadása, és az őr, hogy laza base64-dekódolás máshol ne bújhasson
   meg a backendben.

   A laza Node-dekódoló viselkedését a teszt KONTROLLKÉNT is kimondja (MÉRVE, Pi, Node 22,
   2026-10-05): ha egy jövőbeli Node-verzió szigorúbb lenne, a kontroll bukik, és kiderül, hogy
   a komment már nem igaz — nem marad csendben elavult indoklás. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

// A bors-titok a teszthez, mielőtt a pepper.js-t használnánk (32 bájt, kanonikus base64).
process.env.E2EE_PEPPER = process.env.E2EE_PEPPER || Buffer.alloc(32, 7).toString("base64");

const {parseEnvelope, canonicalBase64, formatOf, formatEnvelope, CONTENT_FORMAT, IV_BYTES, TAG_BYTES} = require("./envelope");
const {sealWithPepper} = require("./pepper");
const GOLDEN = require("../test/goldenVector.fixture");

const base64 = (bytes) => Buffer.from(bytes).toString("base64");
const envelopeOf = ({format = CONTENT_FORMAT, ivBytes = IV_BYTES, blobBytes = 48} = {}) =>
    [format, base64(crypto.randomBytes(ivBytes)), base64(crypto.randomBytes(blobBytes))].join(".");

/* A LAZA ALAKOK — mindegyiket a Node `Buffer.from` „sikeresen" dekódolja (ezt a kontroll
   állítja), a szigorú dekódoló mindet elutasítja. */
const LAX_FORMS = {
    "hiányzó padding": "QQ",
    "fölös bitek a záró karakterben": "QR==",
    "szóköz közben": "QQ ==",
    "záró sortörés": "QQ==\n",
    "base64url-ábécé": "-_-_",
    "idegen karakter": "Q!Q=",
    "padding középen (a Node a felét csendben eldobja)": "QQ==QQ==",
    "fölös padding": "QQ===",
};

test("KONTROLL: a Node laza dekódolója minden laza alakot hiba nélkül dekódol (a csapda valódi)", () => {
    for (const [name, text] of Object.entries(LAX_FORMS)) {
        assert.ok(Buffer.from(text, "base64").length > 0, `${name}: a laza dekódoló itt már nem dekódol — elavult a komment?`);
    }
});

test("a szigorú dekódoló minden laza alakot elutasít", () => {
    for (const [name, text] of Object.entries(LAX_FORMS)) {
        assert.strictEqual(canonicalBase64(text), null, `${name} (${JSON.stringify(text)}) átment`);
    }
});

test("a szigorú dekódoló a kanonikus alakot bájtra pontosan visszaadja", () => {
    for (const length of [0, 1, 2, 3, 12, 16, 48, 1000]) {
        const bytes = crypto.randomBytes(length);
        assert.deepStrictEqual(canonicalBase64(bytes.toString("base64")), bytes, `${length} bájt`);
    }
});

test("a szigorú dekódoló a nem szöveget elutasítja", () => {
    for (const value of [undefined, null, 42, {}, ["QQ=="]]) assert.strictEqual(canonicalBase64(value), null);
});

test("a VALÓDI frontend-kóddal gyártott borítékok átmennek (arany-vektor)", () => {
    /* A tartalom-boríték és a becsomagolt mesterkulcs is a frontend aead.ts `seal`-jéből jött:
       ha a két oldal formátuma elcsúszik, itt bukik. */
    const content = parseEnvelope(GOLDEN.ciphertext, CONTENT_FORMAT);
    assert.ok(content, "a valódi tartalom-boríték nem ment át");
    assert.strictEqual(content.iv.length, IV_BYTES);
    assert.ok(content.blob.length > TAG_BYTES);
    const wrapped = parseEnvelope(GOLDEN.wrappedMk, CONTENT_FORMAT);
    assert.ok(wrapped, "a valódi becsomagolt mesterkulcs nem ment át");
    assert.strictEqual(wrapped.blob.length, 32 + TAG_BYTES);
});

test("a szerver bors-borítéka a saját jelölőjével megy át, a kliensével nem — és fordítva", () => {
    const peppered = sealWithPepper(GOLDEN.wrappedMk);
    assert.ok(parseEnvelope(peppered, "pepper1"));
    assert.strictEqual(parseEnvelope(peppered, CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope(GOLDEN.ciphertext, "pepper1"), null);
});

test("a formátum-jelölőnek PONTOSAN egyeznie kell", () => {
    for (const format of ["e2ee2", "E2EE1", "e2ee", "", " e2ee1"]) {
        assert.strictEqual(parseEnvelope(envelopeOf({format}), CONTENT_FORMAT), null, JSON.stringify(format));
    }
});

test("pontosan három tag kell", () => {
    const [format, iv, blob] = envelopeOf().split(".");
    assert.strictEqual(parseEnvelope([format, iv].join("."), CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope([format, iv, blob, blob].join("."), CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope([format, blob].join(".") + ".", CONTENT_FORMAT), null);
});

test("az IV pontosan 12 bájt", () => {
    assert.strictEqual(parseEnvelope(envelopeOf({ivBytes: 11}), CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope(envelopeOf({ivBytes: 13}), CONTENT_FORMAT), null);
    assert.ok(parseEnvelope(envelopeOf({ivBytes: 12}), CONTENT_FORMAT));
});

test("a titkos rész legalább a 16 bájtos címke — pontosan 16 még átmegy (üres nyílt szöveg)", () => {
    assert.strictEqual(parseEnvelope(envelopeOf({blobBytes: 15}), CONTENT_FORMAT), null);
    assert.ok(parseEnvelope(envelopeOf({blobBytes: 16}), CONTENT_FORMAT));
});

test("a laza base64 az IV-ben és a titkos részben is elbukik", () => {
    const [format, iv, blob] = GOLDEN.ciphertext.split(".");
    assert.strictEqual(parseEnvelope([format, iv + " ", blob].join("."), CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope([format, iv, blob.replace(/=+$/, "")].join("."), CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope([format, iv, blob.replaceAll("+", "-")].join("."), CONTENT_FORMAT), null);
    assert.strictEqual(parseEnvelope([format, iv, blob + "\n"].join("."), CONTENT_FORMAT), null);
});

test("nem szöveg nem boríték", () => {
    for (const value of [undefined, null, 42, {}, [GOLDEN.ciphertext]]) {
        assert.strictEqual(parseEnvelope(value, CONTENT_FORMAT), null);
    }
});

test("a formatEnvelope kimenete a parseEnvelope-pal visszabontható (a kettő nem csúszhat el)", () => {
    const iv = crypto.randomBytes(IV_BYTES), blob = crypto.randomBytes(40);
    const parsed = parseEnvelope(formatEnvelope("pepper1", iv, blob), "pepper1");
    assert.deepStrictEqual(parsed, {iv, blob});
});

test("a formatOf az állított jelölőt adja, ellenőrzés nélkül", () => {
    assert.strictEqual(formatOf("pepper1.x.y"), "pepper1");
    assert.strictEqual(formatOf("e2ee1"), "e2ee1");
    assert.strictEqual(formatOf(42), null);
});

/* AZ ŐR: a backend termelő kódjában a kívülről jövő base64 CSAK az envelope.js-en át
   dekódolódhat. Egy máshol álló `Buffer.from(…, "base64")` a laza dekódolás csapdáját nyitná
   újra, csendben (l. fent). A felismerő TISZTA függvény, kontrollal: a saját fájlunkban
   MEG KELL találnia a dekódolást, különben a minta romlott el, és az őr üresen zöldülne
   (l. source-scanning-guards-two-shapes). */
const BASE64_DECODE = /Buffer\s*\.\s*from\s*\([^)]*["']base64["']\s*\)/;
const ALLOWED_DECODERS = {"src/e2ee/envelope.js": "a szigorú dekódoló maga (canonicalBase64)"};

function productionFiles(directory) {
    const out = [];
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) out.push(...productionFiles(full));
        else if (/\.[jt]s$/.test(entry.name) && !/\.test\.[jt]s$/.test(entry.name) && !full.includes(`${path.sep}test${path.sep}`)) out.push(full);
    }
    return out;
}

test("a laza base64-dekódolás felismerője diszkriminál (kontroll)", () => {
    assert.ok(BASE64_DECODE.test('Buffer.from(text, "base64")'));
    assert.ok(BASE64_DECODE.test("Buffer . from ( salt , 'base64' )"));
    assert.ok(!BASE64_DECODE.test('bytes.toString("base64")'));
    assert.ok(!BASE64_DECODE.test('Buffer.from(`${section}|${id}`, "utf8")'));
});

test("a backendben CSAK az envelope.js dekódol base64-et", () => {
    const backend = path.join(__dirname, "../..");
    const files = [...productionFiles(path.join(backend, "src")), ...productionFiles(path.join(backend, "scripts"))];
    const decoders = files
        .map((file) => path.relative(backend, file).split(path.sep).join("/"))
        .filter((relative) => BASE64_DECODE.test(fs.readFileSync(path.join(backend, relative), "utf8")));
    assert.ok(decoders.includes("src/e2ee/envelope.js"),
        "a felismerő a saját dekódolónkat sem találja — elromlott a minta vagy a bejárás?");
    assert.deepStrictEqual(decoders.filter((relative) => !Object.hasOwn(ALLOWED_DECODERS, relative)), [],
        "Laza base64-dekódolás a backendben: a Buffer.from(…, \"base64\") a hibás karaktert csendben " +
        "átugorja. Használd az e2ee/envelope.js canonicalBase64-ét (vagy a parseEnvelope-ot).");
});
