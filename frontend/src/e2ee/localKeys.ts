/* A HELYI TÁR KULCSAI — HKDF-fel a mesterkulcsból (E2EE.md 6.5, 6.6 F3b-2).

   MI A HKDF. Egy erős kulcsból (itt az MK: 256 véletlen bit) több, egymástól független
   alkulcsot csinál. A „só" (salt) és a „cél-címke" (info) minden kimenetet külön világba
   tesz: egyik kimenetből sem következik a másik, sem a bemenet. Nem lassú, mert a bemenete
   nem jelszó, tehát nincs mit nehezíteni. A böngésző beépített, auditált WebCrypto-ja
   számolja, nem saját kód.

   KÉT CSOPORT, KÉT SÓ:
   - A BÖNGÉSZŐ-SÓ (32 véletlen bájt, böngészőnként egyszer, nem titok) adja az
     eszköz-azonosítót és az adatbázis nevét. Az MK fiókonként más, ezért ugyanabban a
     böngészőben is fiókonként más mindkettő: a szerver nem tudja összekapcsolni a két
     fiókot, és a lemezen a DB neve sem árulja el, kié. Hogy miért a sóból és nem az
     eszköz-titokból: ezek a titok lekérése ELŐTT kellenek (az azonosítóval kérjük le), és
     egy titok-csere után is ugyanazok maradnak — különben a régi adatbázis árván maradna a
     lemezen.
   - Az ESZKÖZ-TITOK (32 bájt a szervertől, F3b-1) adja a kulcs-ujjlenyomatot, a vödör- és a
     manifest-kulcsot. A titok tartósan csak a szerveren él: ha ott törlődik (kijelentkezés
     máshol, 7 nap távollét), a lemezen maradt tár az MK ismeretében sem nyitható.

   AZ UJJLENYOMAT NYÍLT, a tár mellett áll. Arra kell, hogy szétválassza a két esetet, ami
   különben ugyanúgy nézne ki: ha eltér, az eszköz-titok cserélődött (csendes törlés és
   újraszinkron); ha egyezik, és mégis bukik a GCM, az integritás-hiba (jelentés is jár
   mellé). Próbakövet nem ad: bármelyik titkosított vödör ugyanannyit árul el a kulcsról.

   A KULCSOK NEM KINYERHETŐK (`extractable: false`), és csak a memóriában élnek: a JS-ből
   sem lehet kiolvasni a bájtjaikat, csak titkosítani és visszafejteni velük. Lemezre a nem
   kinyerhető kulcs is nyersen kerülne (MÉRVE, E2EE.md 6.5 O4), ezért nem is tároljuk.

   A SZÁRMAZTATÁS NEM VÁLTOZHAT CSENDBEN. Egy átírt cél-címke vagy hossz új adatbázis-nevet
   és új kulcsokat adna: a régi tár árván maradna, és mindenki teljes újraszinkronba futna.
   Ezért rögzítik a tesztek egy független implementáció (a Node HKDF-je) arany vektoraival. */

import {bytesToBase64} from "./base64";

export const BROWSER_SALT_BYTES = 32;
/* 16 bájt = 128 bit: ütközés gyakorlatilag kizárt, és a szerver kanonikus alakja (22
   karakteres base64url) erre a hosszra szól — a kettőt a frontendContract.test.js köti. */
const DEVICE_ID_BYTES = 16;
// A szerver által kiadott titok hossza (backend/src/deviceSecrets.js) — szerződés-teszt köti.
export const DEVICE_SECRET_BYTES = 32;
const DATABASE_NAME_BYTES = 16;
const FINGERPRINT_BYTES = 16;

const INFO_PREFIX = "notes/local/v1/";
const DATABASE_PREFIX = "notes-local-";

const info = (purpose: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(INFO_PREFIX + purpose);

/* A sót és a titkot kívülről kapjuk (IndexedDB, szerver), ezért a hosszuk futásidőben
   kérdés. Rossz hosszal a HKDF csendben mást számolna — itt ez hangos hiba. */
function requireLength(bytes: Uint8Array, expected: number, what: string): void {
    if (bytes.length !== expected)
        throw new Error(`A(z) ${what} hossza ${bytes.length} bájt, ${expected} kellene.`);
}

/* Egy HKDF-SHA-256 lépés: a már importált bemeneti kulcsból (`ikm`), sóval és
   cél-címkével, `length` bájtnyi kimenet. Szabványos HKDF (RFC 5869) — a teszt az RFC
   vektoraival méri. */
export async function hkdfBytes(ikm: CryptoKey, salt: Uint8Array<ArrayBuffer>,
                                purpose: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const bits = await crypto.subtle.deriveBits({name: "HKDF", hash: "SHA-256", salt, info: purpose}, ikm,
        length * 8);
    return new Uint8Array(bits);
}

const importMasterKey = (masterKey: Uint8Array<ArrayBuffer>): Promise<CryptoKey> =>
    crypto.subtle.importKey("raw", masterKey, "HKDF", false, ["deriveBits", "deriveKey"]);

/* A szerver kanonikus alakja: kitöltés (`=`) nélküli base64url. A 16 bájt utolsó karakterének
   alsó 4 bitje kitöltés, amit a kódoló nullára állít — ezért kanonikus a kimenet. */
const toBase64Url = (bytes: Uint8Array): string =>
    bytesToBase64(bytes).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

const toHex = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export type BrowserIdentity = {deviceId: string; databaseName: string};

export async function deriveBrowserIdentity(masterKey: Uint8Array<ArrayBuffer>,
                                            browserSalt: Uint8Array<ArrayBuffer>): Promise<BrowserIdentity> {
    requireLength(browserSalt, BROWSER_SALT_BYTES, "böngésző-só");
    const ikm = await importMasterKey(masterKey);
    const [deviceId, databaseName] = await Promise.all([
        hkdfBytes(ikm, browserSalt, info("device-id"), DEVICE_ID_BYTES),
        hkdfBytes(ikm, browserSalt, info("database-name"), DATABASE_NAME_BYTES),
    ]);
    return {deviceId: toBase64Url(deviceId), databaseName: DATABASE_PREFIX + toHex(databaseName)};
}

export type LocalKeys = {fingerprint: string; bucketKey: CryptoKey; manifestKey: CryptoKey};

/* A nyers eszköz-titokra a levezetés után nincs többé szükség: a hívó, akié a puffer, utána
   nullákkal felülírja (E2EE.md 1.: ami a memóriában sincs, azt a swap sem viheti lemezre). */
export async function deriveLocalKeys(masterKey: Uint8Array<ArrayBuffer>,
                                      deviceSecret: Uint8Array<ArrayBuffer>): Promise<LocalKeys> {
    requireLength(deviceSecret, DEVICE_SECRET_BYTES, "eszköz-titok");
    const ikm = await importMasterKey(masterKey);
    const aesKey = (purpose: string): Promise<CryptoKey> => crypto.subtle.deriveKey(
        {name: "HKDF", hash: "SHA-256", salt: deviceSecret, info: info(purpose)}, ikm,
        {name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
    const [fingerprint, bucketKey, manifestKey] = await Promise.all([
        hkdfBytes(ikm, deviceSecret, info("fingerprint"), FINGERPRINT_BYTES),
        aesKey("buckets"),
        aesKey("manifest"),
    ]);
    return {fingerprint: toHex(fingerprint), bucketKey, manifestKey};
}
