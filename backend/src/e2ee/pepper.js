/* A "BORS" (pepper) — SZERVER-OLDALI titok, amivel a tárolt `wrappedMk`-t még egyszer
   titkosítjuk. AES-256-GCM, a node beépített kriptójával (a natív @noble a frontend
   dolga; a backendnek a node:crypto elég, nulla új függőség).

   MIT AD. A `wrappedMk`-t a KLIENS a jelszóból származtatott kulccsal (KEK) csomagolja be
   — de egy GYENGE jelszó offline kitalálható egy kiszivárgott adatbázisból. A bors ezt
   zárja: a `wrappedMk` tárolás előtt EBBEN a szerver-titokban is fürdik, tehát egy ellopott
   `pg_dump` ÖNMAGÁBAN (az `.env` nélkül) használhatatlan — a támadónak a bors-titok is
   kellene. NEM sérti az E2EE-t: a szerver a jelszót/MK-t továbbra sem látja, csak egy
   opaque borítékot vesz körül még egy réteggel.

   MIT NEM AD. Ha a FUTÓ gépet feltörik (DB + `.env` + memória együtt), a bors is elvész —
   ez ellen semmi (egygépes web-E2EE korlát, l. E2EE.md). A bors a NYUGALMI, RÉSZLEGES
   szivárgás (mentés/dump `.env` nélkül) ellen véd. Részletes mérleg: a repó E2EE.md-jében.

   A KULCS AZ `E2EE_PEPPER` KÖRNYEZETI VÁLTOZÓBÓL jön (32 bájt base64), a JWT_SECRET
   mintájára. HASZNÁLATKOR olvassuk, nem betöltéskor: így ez a modul importálható a
   szerver-titok nélkül is (teszt, eszközök), és a hiány ott hasal el hangosan, ahol
   tényleg borsozni kellene — nem néma fél-védelemként. */

const crypto = require("node:crypto");
/* A boríték SZERKEZETE (jelölő.IV.titkos rész) és a base64 szigorú dekódolása a közös
   envelope.js-ből jön — ugyanaz az értelmező bontja a kliens `e2ee1` borítékát is. A
   formátum-JELÖLŐ viszont ennek a rétegnek a sajátja, ezért marad itt. */
const {parseEnvelope, canonicalBase64, formatOf, formatEnvelope, IV_BYTES, TAG_BYTES} = require("./envelope");

const ALGORITHM = "aes-256-gcm";
const KEY_BYTES = 32;
const FORMAT = "pepper1";

/* A bors-kulcs kiolvasása és ellenőrzése — MINDEN hívásnál (olcsó: egy 44 karakteres
   base64 dekódolása). Így egy teszt, ami a fájl elején állítja az env-et, biztosan a
   friss értéket kapja, és nincs modul-szintű gyorsítótár, ami elavulhatna. */
function pepperKey() {
    const base64 = process.env.E2EE_PEPPER;
    if (typeof base64 !== "string" || base64 === "")
        throw new Error("Hiányzó E2EE_PEPPER — a szerver a wrappedMk borsozásához titkot vár.");
    /* Szigorúan, kanonikus base64-ként: egy elgépelt vagy szeméttel kevert érték ne
       dekódolódjon „véletlenül" 32 bájtra (a laza dekódolás csapdája, l. envelope.js). */
    const key = canonicalBase64(base64);
    if (key === null)
        throw new Error("Az E2EE_PEPPER nem kanonikus base64.");
    if (key.length !== KEY_BYTES)
        throw new Error(`Az E2EE_PEPPER ${key.length} bájt, pedig ${KEY_BYTES} kellene.`);
    return key;
}

/* BORSOZÁS. Friss, véletlen IV minden hívásnál (GCM-szabály). A tárolt alak
   "pepper1.<iv-b64>.<ct+tag-b64>" — a formátum-jelölő itt is azért kell, mert a tárolt
   érték minket túlél: ha a bors egyszer változik, a régit meg kell tudni különböztetni. */
function sealWithPepper(plaintext) {
    const iv = crypto.randomBytes(IV_BYTES);
    const cipher = crypto.createCipheriv(ALGORITHM, pepperKey(), iv);
    const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    const blob = Buffer.concat([ciphertext, cipher.getAuthTag()]);
    return formatEnvelope(FORMAT, iv, blob);
}

/* LESZEDÉS. DOB, ha a boríték nem a mi formátumunk, vagy ha a hitelesítő címke nem
   stimmel (más bors-kulcs, megbuherált tárolt érték) — a hibát a hívó (login/me
   controller) fordítja 500-zá és naplózza; néma fél-eredményt sosem adunk. */
function openWithPepper(envelope) {
    const parsed = parseEnvelope(envelope, FORMAT);
    if (parsed === null)
        throw new Error("A bors-boríték nem a mi formátumunk, vagy hibás alakú.");
    const {iv, blob} = parsed;
    const ciphertext = blob.subarray(0, blob.length - TAG_BYTES);
    const tag = blob.subarray(blob.length - TAG_BYTES);
    const decipher = crypto.createDecipheriv(ALGORITHM, pepperKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
}

/* Borsozott alak-e — a jelölő alapján. A mentés-visszafejtő (scripts/decrypt-export.js) ebből
   dönti el, hogy a beiratkozás a szerver tárolt (borsozott) alakja vagy a kliensnek adott
   borstalan alak; így a jelölő ennek a modulnak a sajátja marad, nem másolódik át oda. */
const isPeppered = (text) => formatOf(text) === FORMAT;

module.exports = {sealWithPepper, openWithPepper, isPeppered};
