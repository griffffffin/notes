import {describe, expect, it} from "vitest";
import {BROWSER_SALT_BYTES, DEVICE_SECRET_BYTES, deriveBrowserIdentity, deriveLocalKeys, hkdfBytes,
    importDerivationKey, sectionTag} from "./localKeys";

/* A HELYI TÁR KULCSAINAK tesztjei - valódi böngészőkben (vitest.config.js, `browser` projekt),
   mert éles használatban a böngésző WebCrypto-ja számol, nem a Node-é.

   AZ ARANY VEKTOROK egy FÜGGETLEN implementációból jönnek: a Node beépített HKDF-, AES-GCM- és
   HMAC-függvényeiből (crypto.hkdfSync, createCipheriv, createHmac), ugyanezekkel a bemenetekkel (a
   Pi-n számolva, 2026-10-23; a fej-, az elem- és a címke-kulcsé 2026-11-26-án, amikor a tár C+
   szerkezete szerint új cél-címkéket kaptak - a számoló a régi vektorokat bájtra visszaadta). Két dolgot rögzítenek egyszerre: hogy a böngésző ugyanazt számolja,
   mint egy másik implementáció, és hogy a származtatás (cél-címke, hossz, kódolás) nem
   változott csendben - az a régi helyi adatbázist árván hagyná (localKeys.ts). */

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
   mérésben megengedett - élesben minden titkosítás friss IV-t kap.) */
async function encryptProbe(key: CryptoKey): Promise<string> {
    const ciphertext = await crypto.subtle.encrypt({name: "AES-GCM", iv: new Uint8Array(12)}, key,
        new TextEncoder().encode("notes"));
    return toHex(new Uint8Array(ciphertext));
}

describe("hkdfBytes - szabványos HKDF-SHA-256", () => {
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

describe("deriveBrowserIdentity - eszköz-azonosító és adatbázis-név a böngésző-sóból", () => {
    it("az arany vektort adja: a szerver kanonikus base64url-alakját és a hexa adatbázis-nevet", async () => {
        expect(await deriveBrowserIdentity(await importDerivationKey(MASTER_KEY), BROWSER_SALT)).toEqual({
            deviceId: "hZEjVkulOILoHaKJte2zBA",
            databaseName: "notes-local-5ebd340d042180697aa107b5938009cb",
        });
    });

    it("másik fiók (másik MK) ugyanabban a böngészőben más azonosítót és más adatbázist kap", async () => {
        const own = await deriveBrowserIdentity(await importDerivationKey(MASTER_KEY), BROWSER_SALT);
        const other = await deriveBrowserIdentity(await importDerivationKey(sequence(1)), BROWSER_SALT);

        expect(other.deviceId).not.toBe(own.deviceId);
        expect(other.databaseName).not.toBe(own.databaseName);
    });

    it("rossz hosszú böngésző-sóra hangosan dob, nem számol csendben mást", async () => {
        await expect(deriveBrowserIdentity(await importDerivationKey(MASTER_KEY), new Uint8Array(BROWSER_SALT_BYTES - 1)))
            .rejects.toThrow(/böngésző-só/);
    });
});

describe("deriveLocalKeys - ujjlenyomat, fej-, elem- és címke-kulcs az eszköz-titokból", () => {
    it("az arany vektort adja: az ujjlenyomatot, a két titkosító kulcs kimenetét és a címkéket", async () => {
        const keys = await deriveLocalKeys(await importDerivationKey(MASTER_KEY), DEVICE_SECRET);

        expect(keys.fingerprint).toBe("9d5b49dbc53493f69690d668117be413");
        expect(await encryptProbe(keys.headKey)).toBe("d50351c12e160357166b83c3c5c5c0ac4d7ae4b45f");
        expect(await encryptProbe(keys.itemKey)).toBe("2ddd79c9c4478c308b18576e5c385d29e1d60c3dcf");
        expect(await sectionTag(keys.sectionTagKey, "quotes")).toBe("272f28f7f87affd11f84645141ad9daf");
        expect(await sectionTag(keys.sectionTagKey, "contract-test")).toBe("37c9c0eb0c2332c48dc0e8bffe8b96b1");
    });

    it("a titkosító kulcsok nem kinyerhető AES-256-GCM kulcsok, csak titkosításra és visszafejtésre", async () => {
        const {headKey, itemKey} = await deriveLocalKeys(await importDerivationKey(MASTER_KEY), DEVICE_SECRET);

        for (const key of [headKey, itemKey]) {
            expect(key.extractable).toBe(false);
            expect(key.algorithm).toEqual({name: "AES-GCM", length: 256});
            expect([...key.usages].sort()).toEqual(["decrypt", "encrypt"]);
        }
        await expect(crypto.subtle.exportKey("raw", itemKey)).rejects.toThrow();
    });

    it("a címke-kulcs nem kinyerhető HMAC-SHA-256 kulcs, csak aláírásra (címke-számolásra)", async () => {
        const {sectionTagKey} = await deriveLocalKeys(await importDerivationKey(MASTER_KEY), DEVICE_SECRET);

        expect(sectionTagKey.extractable).toBe(false);
        expect(sectionTagKey.algorithm).toEqual({name: "HMAC", hash: {name: "SHA-256"}, length: 256});
        expect([...sectionTagKey.usages]).toEqual(["sign"]);
        await expect(crypto.subtle.exportKey("raw", sectionTagKey)).rejects.toThrow();
    });

    it("a címke 32 hexa-jegy, szekciónként más, és nem a szekció neve", async () => {
        const {sectionTagKey} = await deriveLocalKeys(await importDerivationKey(MASTER_KEY), DEVICE_SECRET);
        const quotes = await sectionTag(sectionTagKey, "quotes");

        expect(quotes).toMatch(/^[0-9a-f]{32}$/);
        expect(await sectionTag(sectionTagKey, "to-dos")).not.toBe(quotes);
    });

    it("új eszköz-titokkal más az ujjlenyomat - ebből látszik a titok cseréje -, és más a címke is", async () => {
        const before = await deriveLocalKeys(await importDerivationKey(MASTER_KEY), DEVICE_SECRET);
        const after = await deriveLocalKeys(await importDerivationKey(MASTER_KEY), sequence(65));

        expect(after.fingerprint).not.toBe(before.fingerprint);
        expect(await sectionTag(after.sectionTagKey, "quotes")).not.toBe(await sectionTag(before.sectionTagKey, "quotes"));
    });

    it("rossz hosszú eszköz-titokra hangosan dob", async () => {
        await expect(deriveLocalKeys(await importDerivationKey(MASTER_KEY), new Uint8Array(DEVICE_SECRET_BYTES + 1)))
            .rejects.toThrow(/eszköz-titok/);
    });
});
