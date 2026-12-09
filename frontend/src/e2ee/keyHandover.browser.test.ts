import {describe, expect, it} from "vitest";
import {createKeyRequest, openSealedKey, PUBLIC_KEY_BYTES, SEALED_KEY_BYTES, sealKeyFor} from "./keyHandover";
import {GOLDEN, goldenRequest, POINTS} from "../test/keyHandoverVector";

/* A KULCS-ÁTADÁS valódi böngészőkben (vitest.config.js, `browser` projekt), mindhárom motorban: élesben a
   böngésző WebCrypto-ja számol, és a P-256 ECDH, az üres sójú HKDF meg az AES-GCM viselkedése motoronként
   is mérendő. Ha egy motor valamelyiket nem tudná, a lapok közti átadás ott némán elmaradna (a lap a
   jelszót kérné) - ez a teszt hangosan mondja meg.

   AZ ARANY VEKTOR egy független implementációból jön (test/keyHandoverVector.ts): ugyanazt kell
   kibontania minden motornak, amit a Node kriptója titkosított. A logika többi részét a jsdom-teszt
   méri (keyHandover.test.ts). */

const MK = new Uint8Array(32).fill(7);
const BINDING = "e2ee1.kötés";
const ZERO_POINT = POINTS.invalid["a (0, 0)"];

/* AMIT BÁRKI KISZÁMOL: ha egy motor a (0, 0) „pontra" csupa nulla közös titkot ad (a WebKit ilyen, MÉRVE),
   akkor erre a pontra titkos kulcs nélkül is lehet „átadni" - a levezetés többi bemenete nyilvános. Így
   készülne egy ilyen válasz. */
async function sealUnderZeroSecret(requester: Uint8Array<ArrayBuffer>, binding: string,
                                   key: Uint8Array<ArrayBuffer>): Promise<{from: Uint8Array<ArrayBuffer>;
                                       iv: Uint8Array<ArrayBuffer>; sealed: Uint8Array<ArrayBuffer>}> {
    const encoder = new TextEncoder();
    const base = await crypto.subtle.importKey("raw", new Uint8Array(32), "HKDF", false, ["deriveKey"]);
    const info = Uint8Array.from([...encoder.encode("notes/e2ee/key-handover/v1"), ...requester, ...ZERO_POINT,
        ...encoder.encode(binding)]);
    const aesKey = await crypto.subtle.deriveKey({name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info}, base,
        {name: "AES-GCM", length: 256}, false, ["encrypt"]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return {from: ZERO_POINT, iv, sealed: new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv}, aesKey, key))};
}

describe("kulcs-átadás a böngésző WebCrypto-jával", () => {
    it("az arany vektort bontja ki, és csak a helyes kötéssel", async () => {
        const answer = {from: GOLDEN.providerPublic, iv: GOLDEN.iv, sealed: GOLDEN.sealed};

        expect([...await openSealedKey(await goldenRequest(), answer, GOLDEN.binding) ?? []])
            .toEqual([...GOLDEN.masterKey]);
        expect(await openSealedKey(await goldenRequest(), answer, `${GOLDEN.binding}.`)).toBeNull();
    });

    it("a kérés nem kinyerhető P-256 kulcspár, és a saját válaszát a kérő bontja ki - más nem", async () => {
        const request = await createKeyRequest();
        expect(request.publicKey).toHaveLength(PUBLIC_KEY_BYTES);
        expect(request.privateKey.extractable).toBe(false);

        const answer = await sealKeyFor(request.publicKey, BINDING, () => MK);
        if (answer === null) throw new Error("A titkosítás elmaradt.");

        expect(answer.sealed).toHaveLength(SEALED_KEY_BYTES);
        expect([...await openSealedKey(request, answer, BINDING) ?? []]).toEqual([...MK]);
        expect(await openSealedKey(await createKeyRequest(), answer, BINDING)).toBeNull();
        expect(await openSealedKey(request, answer, `${BINDING}x`)).toBeNull();
    });

    it("a görbén kívüli pontokra nincs válasz, és nem is dob - az érvényesre van (kontroll)", async () => {
        const answers = await Promise.all(Object.values(POINTS.invalid)
            .map((point) => sealKeyFor(point, BINDING, () => MK)));

        expect(answers).toEqual(Object.values(POINTS.invalid).map(() => null));
        expect(await sealKeyFor(POINTS.valid, BINDING, () => MK)).not.toBeNull();
    });

    it("a (0, 0) pontra, titkos kulcs nélkül lezárt kulcsot nem bontja ki", async () => {
        /* A WebKit a (0, 0) „pontra" nem mindig ad nulla titkot: 50 friss kulcsból 18-szor (MÉRVE), a többiben
           hibát dob. Húsz friss kéréssel ellenőrzés nélkül legalább egy szinte biztosan átmenne (annak az
           esélye, hogy mind elbukik, 0,64^20, kb. 1/7700); az ellenőrzéssel egy sem. */
        const opened = await Promise.all(Array.from({length: 20}, async () => {
            const request = await createKeyRequest();
            return openSealedKey(request, await sealUnderZeroSecret(request.publicKey, BINDING, MK), BINDING);
        }));

        expect(opened.filter((bytes) => bytes !== null)).toEqual([]);
    });
});
