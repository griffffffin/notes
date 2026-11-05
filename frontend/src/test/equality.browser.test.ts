import {describe, expect, it} from "vitest";

/* A KÖZÖS EGYENLŐSÉG-VIZSGÁLÓ (test/equality.ts) a valódi böngészőben: a natív, tartalom nélküli
   objektumok (CryptoKey, AbortSignal) - ezeket a jsdom nem a böngészőé szerint adja. */

const aesKey = (): Promise<CryptoKey> => crypto.subtle.generateKey({name: "AES-GCM", length: 256}, false, ["encrypt"]);

describe("a közös egyenlőség-vizsgáló a böngészőben", () => {
    it("két különböző CryptoKey szerkezeti összevetése HANGOSAN megáll (azonosság kell)", async () => {
        const key = await aesKey();
        const other = await aesKey();
        expect(key).toBe(key);
        expect(() => expect(key).toEqual(other)).toThrow(/szerkezeti összevetése üres/);
    });

    it("a natív AbortSignal sem csúszik át (egy lemondott és egy nem lemondott jel)", () => {
        expect(() => expect(new AbortController().signal).toEqual(AbortSignal.abort())).toThrow(/AZONOSSÁGA számít/);
    });
});
