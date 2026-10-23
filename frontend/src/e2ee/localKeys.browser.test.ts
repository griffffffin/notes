import {describe, expect, it} from "vitest";
import {BROWSER_SALT_BYTES, DEVICE_SECRET_BYTES, deriveBrowserIdentity, deriveLocalKeys, hkdfBytes}
    from "./localKeys";

/* A HELYI TÁR KULCSAINAK tesztjei — valódi Chromiumban (vitest.config.js, `chromium` projekt),
   mert éles használatban a böngésző WebCrypto-ja számol, nem a Node-é.

   AZ ARANY VEKTOROK egy FÜGGETLEN implementációból jönnek: a Node beépített HKDF-jéből és
   AES-GCM-jéből (crypto.hkdfSync, createCipheriv), ugyanezekkel a bemenetekkel (a Pi-n
   számolva, 2026-10-23). Két dolgot rögzítenek egyszerre: hogy a böngésző ugyanazt számolja,
   mint egy másik implementáció, és hogy a származtatás (cél-címke, hossz, kódolás) nem
   változott csendben — az a régi helyi adatbázist árván hagyná (localKeys.ts). */

const sequence = (from: number): Uint8Array<ArrayBuffer> =>
    Uint8Array.from({length: 32}, (_, index) => from + index);
const MASTER_KEY = sequence(0);
const BROWSER_SALT = sequence(32);
const DEVICE_SECRET = sequence(64);

const hex = (text: string): Uint8Array<ArrayBuffer> =>
    Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
const toHex = (bytes: Uint8Array): string =>
    Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

/* A kulcs maga nem kinyerhető, ezért a kulcs AZONOSSÁGÁT a kimenetével mérjük: ugyanaz a
   kulcs ugyanazzal az IV-vel ugyanazt a titkos szöveget adja. (A rögzített IV csak itt, a
   mérésben megengedett — élesben minden titkosítás friss IV-t kap.) */
async function encryptProbe(key: CryptoKey): Promise<string> {
    const ciphertext = await crypto.subtle.encrypt({name: "AES-GCM", iv: new Uint8Array(12)}, key,
        new TextEncoder().encode("notes"));
    return toHex(new Uint8Array(ciphertext));
}

describe("hkdfBytes — szabványos HKDF-SHA-256", () => {
    // RFC 5869, A.1 és A.3 függelék (a 3. eset üres sóval és cél-címkével).
    const ikm = () => crypto.subtle.importKey("raw", new Uint8Array(22).fill(0x0b), "HKDF", false, ["deriveBits"]);

    it("az RFC 5869 1. tesztesete", async () => {
        const okm = await hkdfBytes(await ikm(), hex("000102030405060708090a0b0c"), hex("f0f1f2f3f4f5f6f7f8f9"), 42);
        expect(toHex(okm)).toBe(
            "3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865");
    });

    it("az RFC 5869 3. tesztesete (üres só és cél-címke)", async () => {
        const okm = await hkdfBytes(await ikm(), new Uint8Array(0), new Uint8Array(0), 42);
        expect(toHex(okm)).toBe(
            "8da4e775a563c18f715f802a063c5a31b8a11f5c5ee1879ec3454e5f3c738d2d9d201395faa4b61a96c8");
    });
});

describe("deriveBrowserIdentity — eszköz-azonosító és adatbázis-név a böngésző-sóból", () => {
    it("az arany vektort adja: a szerver kanonikus base64url-alakját és a hexa adatbázis-nevet", async () => {
        expect(await deriveBrowserIdentity(MASTER_KEY, BROWSER_SALT)).toEqual({
            deviceId: "hZEjVkulOILoHaKJte2zBA",
            databaseName: "notes-local-5ebd340d042180697aa107b5938009cb",
        });
    });

    it("másik fiók (másik MK) ugyanabban a böngészőben más azonosítót és más adatbázist kap", async () => {
        const own = await deriveBrowserIdentity(MASTER_KEY, BROWSER_SALT);
        const other = await deriveBrowserIdentity(sequence(1), BROWSER_SALT);

        expect(other.deviceId).not.toBe(own.deviceId);
        expect(other.databaseName).not.toBe(own.databaseName);
    });

    it("rossz hosszú böngésző-sóra hangosan dob, nem számol csendben mást", async () => {
        await expect(deriveBrowserIdentity(MASTER_KEY, new Uint8Array(BROWSER_SALT_BYTES - 1)))
            .rejects.toThrow(/böngésző-só/);
    });
});

describe("deriveLocalKeys — ujjlenyomat, vödör- és manifest-kulcs az eszköz-titokból", () => {
    it("az arany vektort adja: az ujjlenyomatot és a két kulcs titkosítását", async () => {
        const keys = await deriveLocalKeys(MASTER_KEY, DEVICE_SECRET);

        expect(keys.fingerprint).toBe("9d5b49dbc53493f69690d668117be413");
        expect(await encryptProbe(keys.bucketKey)).toBe("787250b2e3b56f0ec1708878f12aad7d8d524cde26");
        expect(await encryptProbe(keys.manifestKey)).toBe("ac5cc23b3b70bc0c0b1c2b06b4c1dd17f19d38386f");
    });

    it("a kulcsok nem kinyerhető AES-256-GCM kulcsok, csak titkosításra és visszafejtésre", async () => {
        const {bucketKey, manifestKey} = await deriveLocalKeys(MASTER_KEY, DEVICE_SECRET);

        for (const key of [bucketKey, manifestKey]) {
            expect(key.extractable).toBe(false);
            expect(key.algorithm).toEqual({name: "AES-GCM", length: 256});
            expect([...key.usages].sort()).toEqual(["decrypt", "encrypt"]);
        }
        await expect(crypto.subtle.exportKey("raw", bucketKey)).rejects.toThrow();
    });

    it("új eszköz-titokkal más az ujjlenyomat — ebből látszik a titok cseréje", async () => {
        const before = await deriveLocalKeys(MASTER_KEY, DEVICE_SECRET);
        const after = await deriveLocalKeys(MASTER_KEY, sequence(65));

        expect(after.fingerprint).not.toBe(before.fingerprint);
    });

    it("rossz hosszú eszköz-titokra hangosan dob", async () => {
        await expect(deriveLocalKeys(MASTER_KEY, new Uint8Array(DEVICE_SECRET_BYTES + 1)))
            .rejects.toThrow(/eszköz-titok/);
    });
});
