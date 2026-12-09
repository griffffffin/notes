import {afterEach, describe, expect, it, vi} from "vitest";
import {createKeyRequest, IV_BYTES, openSealedKey, PUBLIC_KEY_BYTES, SEALED_KEY_BYTES, sealKeyFor} from "./keyHandover";
import {isAllZero} from "../test/bytes";
import {openProvide, peerKeyPair, resultOf, sealFor} from "../test/keyHandoverPeer";
import {GOLDEN, goldenRequest, POINTS} from "../test/keyHandoverVector";

/* A KULCS-ÁTADÁS tesztjei (keyHandover.ts) - jsdom alatt, a Node WebCrypto-jával. Ugyanez a mérce valódi
   böngészőkben, mindhárom motorban: keyHandover.browser.test.ts.

   KÉT FÜGGETLEN MÉRCE: az arany vektort a Node saját kriptója számolta (test/keyHandoverVector.ts), a
   „másik lap" pedig külön, a protokoll leírásából megírt implementáció (test/keyHandoverPeer.ts) - így
   egy mindkét oldalon egyformán elrontott levezetés sem marad rejtve. */

const MK = new Uint8Array(32).fill(7);
const BINDING = "e2ee1.kötés";

afterEach(() => { vi.restoreAllMocks(); });

describe("a kérés", () => {
    it("egyszer használatos P-256 kulcspár: a nyilvános fele tömörítetlen pont, a titkos fele nem kinyerhető", async () => {
        const request = await createKeyRequest();

        expect(request.publicKey).toHaveLength(PUBLIC_KEY_BYTES);
        expect(request.publicKey[0]).toBe(4);
        expect(request.privateKey.extractable).toBe(false);
        expect(request.privateKey.algorithm).toEqual({name: "ECDH", namedCurve: "P-256"});
        await expect(crypto.subtle.exportKey("pkcs8", request.privateKey)).rejects.toThrow();
        expect([...(await createKeyRequest()).publicKey], "két kérés ugyanazt a kulcspárt kapta")
            .not.toEqual([...request.publicKey]);
    });
});

describe("az arany vektor (a Node saját kriptójával számolva)", () => {
    it("az ismert kulcsokból pontosan a várt kulcsot bontja ki", async () => {
        const opened = await openSealedKey(await goldenRequest(),
            {from: GOLDEN.providerPublic, iv: GOLDEN.iv, sealed: GOLDEN.sealed}, GOLDEN.binding);

        expect([...opened ?? []]).toEqual([...GOLDEN.masterKey]);
    });

    it("más kötéssel ugyanez nem nyílik (kontroll: a kötés tényleg a levezetés része)", async () => {
        const opened = await openSealedKey(await goldenRequest(),
            {from: GOLDEN.providerPublic, iv: GOLDEN.iv, sealed: GOLDEN.sealed}, `${GOLDEN.binding}.`);

        expect(opened).toBeNull();
    });
});

describe("átadás és kibontás", () => {
    it("a kérő visszakapja a kulcsot, és a válasz pontosan a várt méretű", async () => {
        const request = await createKeyRequest();

        const answer = await sealKeyFor(request.publicKey, BINDING, () => MK);

        expect(answer?.from).toHaveLength(PUBLIC_KEY_BYTES);
        expect(answer?.iv).toHaveLength(IV_BYTES);
        expect(answer?.sealed).toHaveLength(SEALED_KEY_BYTES);
        expect([...(answer === null ? [] : await openSealedKey(request, answer, BINDING)) ?? []]).toEqual([...MK]);
    });

    it("a független implementációval mindkét irányban együttműködik", async () => {
        const peerRequest = await peerKeyPair();
        const toPeer = await sealKeyFor(peerRequest.publicKey, BINDING, () => MK);
        expect(toPeer).not.toBeNull();
        const opened = toPeer === null ? null : await openProvide(peerRequest, {to: peerRequest.publicKey, ...toPeer},
            BINDING);
        expect([...opened ?? []], "a független kérő nem tudta kibontani").toEqual([...MK]);

        const request = await createKeyRequest();
        const fromPeer = await sealFor(request.publicKey, BINDING, MK);
        expect([...(await openSealedKey(request, fromPeer, BINDING)) ?? []], "a független átadótól nem nyílt")
            .toEqual([...MK]);
    });

    it("más kötéssel, más kérőnek, más IV-vel vagy sérülten nem nyílik", async () => {
        const request = await createKeyRequest();
        const answer = await sealKeyFor(request.publicKey, BINDING, () => MK);
        if (answer === null) throw new Error("A titkosítás elmaradt.");
        const flipped = answer.sealed.map((byte, index) => (index === 0 ? byte ^ 1 : byte));

        expect(await openSealedKey(request, answer, `${BINDING}x`), "más kötéssel").toBeNull();
        expect(await openSealedKey(await createKeyRequest(), answer, BINDING), "más kérőnek").toBeNull();
        expect(await openSealedKey(request, {...answer, iv: new Uint8Array(IV_BYTES)}, BINDING), "más IV-vel").toBeNull();
        expect(await openSealedKey(request, {...answer, sealed: flipped}, BINDING), "sérülten").toBeNull();
        expect(await openSealedKey(request, {...answer, from: (await createKeyRequest()).publicKey}, BINDING),
            "más átadó kulcsával").toBeNull();
        expect([...await openSealedKey(request, answer, BINDING) ?? []], "kontroll: épen nyílik").toEqual([...MK]);
    });

    /* A GÖRBÉN KÍVÜLI PONT: a kód maga utasítja el, mielőtt a WebCrypto-nak átadná. A Node (és a Chromium,
       a Firefox) az importnál amúgy is elutasítaná, a WebKit nem (keyHandover.browser.test.ts) - ezért
       itt nem a végeredmény a mérce, hanem hogy a pont be sem jut az importba. */
    describe.each(Object.entries(POINTS.invalid))("%s pont", (_, point) => {
        it("a kérő kulcsaként: nincs válasz, és a pontot be sem importálja", async () => {
            const importKey = vi.spyOn(crypto.subtle, "importKey");

            expect(await sealKeyFor(point, BINDING, () => MK)).toBeNull();
            expect(importKey).not.toHaveBeenCalled();
        });

        it("az átadó kulcsaként: nem bontja ki, és a pontot be sem importálja", async () => {
            const request = await createKeyRequest();
            const answer = await sealKeyFor(request.publicKey, BINDING, () => MK);
            if (answer === null) throw new Error("A titkosítás elmaradt.");
            const importKey = vi.spyOn(crypto.subtle, "importKey");

            expect(await openSealedKey(request, {...answer, from: point}, BINDING)).toBeNull();
            expect(importKey).not.toHaveBeenCalled();
        });
    });

    it("az érvényes pontot elfogadja (kontroll: a görbén kívüliek ebből készültek)", async () => {
        const importKey = vi.spyOn(crypto.subtle, "importKey");

        expect(await sealKeyFor(POINTS.valid, BINDING, () => MK)).not.toBeNull();
        expect(importKey).toHaveBeenCalledWith("raw", POINTS.valid, {name: "ECDH", namedCurve: "P-256"}, false, []);
    });

    it("a saját kulcspárjai mind érvényes pontok (kontroll: az ellenőrzés nem utasít el jót)", async () => {
        const requests = await Promise.all(Array.from({length: 20}, () => createKeyRequest()));
        const answers = await Promise.all(requests.map((request) => sealKeyFor(request.publicKey, BINDING, () => MK)));

        expect(answers.filter((answer) => answer === null)).toEqual([]);
    });

    it("ha a titkosítás pillanatában nincs átadható kulcs, nincs válasz, és nem is titkosít", async () => {
        const request = await createKeyRequest();
        const encrypt = vi.spyOn(crypto.subtle, "encrypt");

        expect(await sealKeyFor(request.publicKey, BINDING, () => null)).toBeNull();
        expect(encrypt).not.toHaveBeenCalled();
    });

    it("a levezetett AES-kulcs sem kinyerhető, és mindkét oldalon csak arra jó, amire kell", async () => {
        const deriveKey = vi.spyOn(crypto.subtle, "deriveKey");
        const request = await createKeyRequest();

        const answer = await sealKeyFor(request.publicKey, BINDING, () => MK);
        if (answer === null) throw new Error("A titkosítás elmaradt.");
        expect([...await openSealedKey(request, answer, BINDING) ?? []], "kontroll: az átadás működik").toEqual([...MK]);

        const {results} = deriveKey.mock;
        const keys = await Promise.all(results.map((_, index) => resultOf(results, index)));
        expect(keys.map((key) => ({extractable: key.extractable, usages: key.usages})))
            .toEqual([{extractable: false, usages: ["encrypt"]}, {extractable: false, usages: ["decrypt"]}]);
    });

    it("a közös titkot a levezetés után mindkét oldalon felülírja", async () => {
        /* A közös titok az egyetlen titok, ami a JavaScriptben jár (a többi a WebCrypto nem kinyerhető
           kulcsa). A `deriveBits` által adott puffert a kód csomagolja be, másolás nélkül; ha felülírja, a
           kém által látott puffer is csupa nulla. */
        const deriveBits = vi.spyOn(crypto.subtle, "deriveBits");
        const request = await createKeyRequest();

        const answer = await sealKeyFor(request.publicKey, BINDING, () => MK);
        if (answer === null) throw new Error("A titkosítás elmaradt.");
        expect([...await openSealedKey(request, answer, BINDING) ?? []], "kontroll: az átadás működik").toEqual([...MK]);

        const {results} = deriveBits.mock;
        const secrets = await Promise.all(results.map((_, index) => resultOf(results, index)));
        expect(secrets).toHaveLength(2);
        secrets.forEach((secret) => {
            expect(secret.byteLength).toBe(32);
            expect(isAllZero(new Uint8Array(secret))).toBe(true);
        });
    });
});
