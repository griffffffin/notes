/* AZ AES-GCM BORÍTÉK SZERKEZETE — EGY értelmező a backend minden borítékához.

   A boríték szöveges alakja `<formátum>.<IV base64>.<titkos rész base64>`: elöl a
   formátum-jelölő (a tárolt érték minket túlél, egy jövőbeli formátumot meg kell tudni
   különböztetni), utána a GCM 12 bájtos IV-je, végül a titkosított bájtok, a 16 bájtos
   hitelesítő címkével a végükön. Két formátum él ebben az alakban:
     - `e2ee1` — a KLIENS borítéka (frontend/src/e2ee/aead.ts): az idézet tartalma és a
       becsomagolt mesterkulcs. A szerver nem tudja kinyitni, csak az alakját ellenőrzi;
     - `pepper1` — a SZERVER bors-borítéka a tárolt wrappedMk körül (pepper.js).

   MIÉRT EGY ÉRTELMEZŐ. Ugyanezt a szerkezetet korábban a mentés-visszafejtő
   (scripts/decrypt-export.js) és a bors-réteg (pepper.js) külön-külön bontotta szét, és az
   írás-validátornak (middleware/validateQuote.js) kellett volna egy harmadik. Ha az írás és
   a visszaállítás mást fogadna el, a validátor átengedhetne olyan borítékot, amit a
   visszafejtő elutasít — és ez a legrosszabb pillanatban derülne ki: visszaállításkor. Így
   a szabály egy helyen van, és egy jövőbeli formátumváltás is itt kezdődik.

   A FRONTEND SAJÁT ÉRTELMEZŐJE (aead.ts `open`) KÜLÖN MARAD: a két csomag egyetlen sor kódot
   sem oszt meg (a backend azt a modult be sem tudná tölteni). A kettőt a szerződés-teszt köti
   össze (frontendContract.test.js: a formátum-jelölő és az IV-hossz egyezése), és a VALÓDI
   frontend-kóddal gyártott arany-vektornak (test/goldenVector.fixture.js) ezen az értelmezőn
   is át kell mennie (envelope.test.js). */

const SEPARATOR = ".";

/* A GCM ajánlott IV-hossza: 96 bit = 12 bájt (az indoklás a frontend draftCrypto.ts-ében).
   A frontend aead.ts IV_BYTES-ával egyezik — a frontendContract.test.js őrzi. */
const IV_BYTES = 12;

/* A GCM hitelesítő címkéje a titkos rész VÉGÉN: 16 bájt. Ennél rövidebb titkos rész nem
   lehet — üres nyílt szövegnél is ott a címke. */
const TAG_BYTES = 16;

// A kliens borítékának jelölője — a frontend aead.ts FORMAT-ja (frontendContract.test.js).
const CONTENT_FORMAT = "e2ee1";

/* KANONIKUS base64 → bájtok, vagy null.

   A Node `Buffer.from(szöveg, "base64")` LAZA, és ez itt csapda (mérve, l. envelope.test.js):
   a nem base64 karaktert — szóközt, sortörést, felkiáltójelet — CSENDBEN átugorja, a
   hiányzó `=` paddinget pótolja, a base64url-ábécét (`-`, `_`) is elfogadja, az utolsó
   karakter fölös bitjeit pedig eldobja. Az ilyen bemenet tehát „sikeresen" dekódolódik, csak
   nem az, ami be volt írva — és egy validátor, ami erre építene, bármit átengedne.

   A védelem EGYETLEN feltétel: a dekódolt bájtokat VISSZAKÓDOLJUK, és csak akkor fogadjuk el,
   ha pontosan a bemenetet kapjuk vissza. A Node kódolója kanonikus (szabványos ábécé, helyes
   padding, nulla fölös bit), így minden laza alak elbukik — a két írónk, a böngésző `btoa`-ja
   és a Node `toString("base64")`-e pedig mindig kanonikus alakot gyárt.

   Ez az EGYETLEN hely a backendben, ahol kívülről jövő base64 dekódolódik — a forrás-szken őr
   (envelope.test.js) minden más `Buffer.from(…, "base64")`-et hibának vesz. */
function canonicalBase64(text) {
    if (typeof text !== "string") return null;
    const bytes = Buffer.from(text, "base64");
    return bytes.toString("base64") === text ? bytes : null;
}

/**
 * Egy boríték szétbontása — vagy null, ha a szöveg nem PONTOSAN a `format` szerinti alak.
 *
 * Null, nem kivétel: az írás-validátornak igen/nem válasz kell, a visszafejtőnek és a
 * bors-rétegnek a saját hibaüzenete. A titkos részt NEM nyitja ki (ahhoz kulcs kell, a kliens
 * borítékához pedig a szervernek nincs is) — csak azt dönti el, borítéknak nevezhető-e.
 *
 * @param text    a beküldött vagy tárolt szöveg
 * @param format  a várt formátum-jelölő ("e2ee1", "pepper1")
 * @returns {{iv: Buffer, blob: Buffer} | null} — a `blob` a titkosított bájtok + a címke
 */
function parseEnvelope(text, format) {
    if (typeof text !== "string") return null;
    const parts = text.split(SEPARATOR);
    if (parts.length !== 3 || parts[0] !== format) return null;
    const iv = canonicalBase64(parts[1]);
    const blob = canonicalBase64(parts[2]);
    if (iv === null || iv.length !== IV_BYTES || blob === null || blob.length < TAG_BYTES) return null;
    return {iv, blob};
}

/* A boríték ÁLLÍTOTT formátuma — az első elválasztó előtti jelölő, ellenőrzés NÉLKÜL. Arra
   való, hogy egy hívó a jelölő alapján utat válasszon (borsozott-e a tárolt érték), mielőtt
   a parseEnvelope a formátum szabályait számon kéri — így az elválasztó itt marad, nem
   másolódik át a hívókba. */
const formatOf = (text) => (typeof text === "string" ? text.split(SEPARATOR, 1)[0] : null);

/* A szerver SAJÁT borítékának összerakása (pepper.js) — ugyanazzal az elválasztóval, amit a
   parseEnvelope bont, hogy a kettő ne csúszhasson el egymástól. */
const formatEnvelope = (format, iv, blob) =>
    [format, iv.toString("base64"), blob.toString("base64")].join(SEPARATOR);

module.exports = {parseEnvelope, canonicalBase64, formatOf, formatEnvelope, CONTENT_FORMAT, IV_BYTES, TAG_BYTES};
