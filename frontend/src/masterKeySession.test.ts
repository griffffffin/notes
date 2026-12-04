import {act, renderHook, waitFor} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {clearMasterKey, decryptWithMasterKey, deriveFromMasterKey, encryptWithMasterKey, enroll, hasMasterKey,
    requestMasterKeyFromPeers, unlock, useMasterKeyStatus, usePeerUnlockAttempt} from "./masterKeySession";
import {bytesToBase64} from "./e2ee/base64";
import {decryptContent} from "./e2ee/content";
import {hkdfBytes, importDerivationKey} from "./e2ee/localKeys";

/* A MESTERKULCS-SESSION tesztjei. A lényeg a kulcs-hierarchia kör-bezárása: a
   regisztráció feloldva indul, a HELYES jelszó UGYANAZT a mesterkulcsot oldja fel, a
   ROSSZ jelszó pedig DOB (ez a jelszó-ellenőrzés a kliensen). A modul-szintű kulcsot
   tesztenként nullázzuk. */

// MINIMÁLIS KDF a gyorsaságért - a biztonsági tulajdonságokat (kör, rossz jelszó) a
// paraméter nem befolyásolja, csak a futásidőt. Éles hívó a DEFAULT_KDF-et használja.
const TEST_KDF = {memorySize: 256, iterations: 1, parallelism: 1};

beforeEach(() => { clearMasterKey(); });

/* A KULCS AZONOSSÁGA A VISELKEDÉSÉBŐL. A modul a nyers kulcsot nem adja ki (ez a lényege), ezért azt,
   hogy MELYIK kulcs van nála, a műveleteiből mérjük: amit a session titkosít, azt a megadott kulcs
   visszafejti - egy másik kulcsnál a GCM-címke bukik. */
function sessionKeyEquals(key: Uint8Array): boolean {
    const envelope = encryptWithMasterKey("probe", "probe-id", "probe");
    try {
        return decryptContent(key, "probe", "probe-id", envelope) === "probe";
    } catch {
        return false;
    }
}

describe("a nyers kulcs nem hagyja el a modult", () => {
    it("az exportlista rögzített: kulcsot (vagy rá mutató hivatkozást) kiadó függvény nem kerülhet ki észrevétlenül", async () => {
        /* Ha új export kell, ITT kell kimondani - és előtte megnézni, hogy nem ad-e ki kulcsbájtot. Egy
           kiadott hivatkozásról másolat készülhet, amiről a kijelentkezés nem tud, és aki a kulcsot egy
           await-en át tartja, a zárolás után is dolgozna vele (l. a modul fejkommentjét). */
        expect(Object.keys(await import("./masterKeySession")).sort()).toEqual([
            "clearMasterKey", "decryptWithMasterKey", "deriveFromMasterKey", "encryptWithMasterKey", "enroll",
            "hasMasterKey", "requestMasterKeyFromPeers", "stopSharingMasterKey", "unlock", "useMasterKeyStatus",
            "usePeerUnlockAttempt",
        ]);
    });
});

describe("regisztráció (enroll)", () => {
    it("feloldva indul, és a beiratkozást adja vissza", async () => {
        const enrollment = await enroll("jelszó", TEST_KDF);

        expect(hasMasterKey()).toBe(true);
        expect(decryptWithMasterKey("quotes", "id", encryptWithMasterKey("quotes", "id", "szöveg"))).toBe("szöveg");
        expect(typeof enrollment.wrappedMk).toBe("string");
        expect(typeof enrollment.kdfSalt).toBe("string");
        expect(enrollment.kdf).toEqual({algorithm: "argon2id", ...TEST_KDF});
    });
});

describe("feloldás (unlock)", () => {
    it("a HELYES jelszó UGYANAZT a mesterkulcsot oldja fel (a kör bezárul)", async () => {
        const enrollment = await enroll("helyes jelszó", TEST_KDF);
        const sealedBefore = encryptWithMasterKey("quotes", "id", "a regisztráció kulcsával");

        clearMasterKey();
        expect(hasMasterKey()).toBe(false);

        await unlock("helyes jelszó", enrollment);

        expect(decryptWithMasterKey("quotes", "id", sealedBefore)).toBe("a regisztráció kulcsával");
    });

    it("ROSSZ jelszóval DOB, és zárolt marad", async () => {
        const enrollment = await enroll("helyes jelszó", TEST_KDF);
        clearMasterKey();

        await expect(unlock("rossz jelszó", enrollment)).rejects.toThrow();
        expect(hasMasterKey()).toBe(false);
    });
});

describe("a zárolt állapot", () => {
    it("kulcs nélkül a titkosítás és a visszafejtés is DOB - nyílt szöveggel sosem esünk vissza", () => {
        expect(hasMasterKey()).toBe(false);
        expect(() => encryptWithMasterKey("quotes", "id", "szöveg")).toThrow(/zárolva/);
        expect(() => decryptWithMasterKey("quotes", "id", "e2ee1.AAAA.AAAA")).toThrow(/zárolva/);
    });

    it("a kulcs eldobása zárol", async () => {
        await enroll("jelszó", TEST_KDF);
        expect(hasMasterKey()).toBe(true);

        clearMasterKey();

        expect(hasMasterKey()).toBe(false);
        expect(() => encryptWithMasterKey("quotes", "id", "szöveg")).toThrow(/zárolva/);
    });
});

/* A KAPU-HOOK: a felület ebből tudja, zárolt-e - és a kulcs megérkezésekor/eldobásakor
   ÚJRA KELL rajzolnia (a lock-képernyő ezen múlik). Ez a reaktív store (emit/subscribe)
   viselkedésének próbája is. */
describe("useMasterKeyStatus", () => {
    it("követi a zárolt→feloldott→zárolt átmenetet", async () => {
        const {result} = renderHook(() => useMasterKeyStatus());
        expect(result.current).toBe(false);

        await act(async () => { await enroll("jelszó", TEST_KDF); });
        expect(result.current).toBe(true);

        act(() => { clearMasterKey(); });
        expect(result.current).toBe(false);
    });
});

/* LAPOK KÖZTI KULCS-MEGOSZTÁS (BroadcastChannel). A "másik lapot" egy második, azonos
   nevű csatorna játssza: Node-ban (és a jsdom-teszt alatt) az azonos nevű csatornák egy
   folyamaton belül üzennek egymásnak, és egy példány a SAJÁT üzenetét nem kapja meg. A
   modul csatornája a betöltéskor jött létre; a "peer" itt a teszté. */
describe("lapok közti kulcs-megosztás", () => {
    const CHANNEL_NAME = "e2ee-master-key";
    const peers: BroadcastChannel[] = [];
    const makePeer = (): BroadcastChannel => {
        const peer = new BroadcastChannel(CHANNEL_NAME);
        peers.push(peer);
        return peer;
    };
    // A csatorna következő üzenete Promise-ként - a peer a SAJÁT üzenetét nem kapja vissza.
    const nextMessage = (peer: BroadcastChannel): Promise<unknown> =>
        new Promise((resolve) => { peer.onmessage = (event) => resolve(event.data); });
    const wait = (ms: number): Promise<void> =>
        new Promise((resolve) => { setTimeout(resolve, ms); });

    afterEach(() => {
        peers.forEach((peer) => peer.close());
        peers.length = 0;
        clearMasterKey();
    });

    const MK = new Uint8Array(32).fill(7);

    it("egy másik lap provide-ja feloldja a zárolt lapot", async () => {
        expect(hasMasterKey()).toBe(false);
        makePeer().postMessage({type: "provide", mk: bytesToBase64(MK)});

        await waitFor(() => expect(hasMasterKey()).toBe(true));
        expect(sessionKeyEquals(MK)).toBe(true);
    });

    it("feloldott lapként a request-re átadja a kulcsot", async () => {
        const peer = makePeer();
        // A kulcsot NEM enroll-lal állítjuk be (az külön announce-t szórna), hanem provide-dal.
        peer.postMessage({type: "provide", mk: bytesToBase64(MK)});
        await waitFor(() => expect(hasMasterKey()).toBe(true));

        const reply = nextMessage(peer);
        peer.postMessage({type: "request"});

        expect(await reply).toEqual({type: "provide", mk: bytesToBase64(MK)});
    });

    it("zárolt lapként a request-re HALLGAT (nem küld üres/hamis választ)", async () => {
        expect(hasMasterKey()).toBe(false);
        const peer = makePeer();
        let replied = false;
        peer.onmessage = () => { replied = true; };

        peer.postMessage({type: "request"});
        await wait(60);

        expect(replied).toBe(false);
    });

    it("a provide NEM írja felül a már feloldott kulcsot", async () => {
        const peer = makePeer();
        peer.postMessage({type: "provide", mk: bytesToBase64(MK)});
        await waitFor(() => expect(hasMasterKey()).toBe(true));

        peer.postMessage({type: "provide", mk: bytesToBase64(new Uint8Array(32).fill(9))});
        await wait(60);

        expect(sessionKeyEquals(MK)).toBe(true);
    });

    it("feloldáskor (unlock) felajánlja a kulcsot a többi lapnak", async () => {
        const enrollment = await enroll("jelszó", {memorySize: 256, iterations: 1, parallelism: 1});
        clearMasterKey();
        const peer = makePeer();
        const announced = nextMessage(peer);

        await unlock("jelszó", enrollment);

        expect(await announced).toMatchObject({type: "provide"});
    });

    it("hibás alakú üzenetet figyelmen kívül hagy (nem old fel garázs kulccsal)", async () => {
        // A séma-ellenőrzés nélkül a base64ToBytes(42) is DEKÓDOLNA (atob("42")) → egy
        // rossz típusú mk hibás kulcsot állítana be. A parseChannelMessage ezt kizárja.
        expect(hasMasterKey()).toBe(false);
        const peer = makePeer();
        peer.postMessage({type: "provide", mk: 42});   // rossz típusú mk
        peer.postMessage({type: "provide"});           // hiányzó mk
        peer.postMessage({nonsense: true});            // ismeretlen alak
        await wait(60);

        expect(hasMasterKey()).toBe(false);
    });

    it("requestMasterKeyFromPeers request üzenetet küld", async () => {
        const peer = makePeer();
        const request = nextMessage(peer);

        requestMasterKeyFromPeers();

        expect(await request).toEqual({type: "request"});
    });
});

/* A LEVEZETÉS (deriveFromMasterKey): a helyi tár kulcsai a mesterkulcsból, a nyers kulcs kiadása nélkül.
   Az eredmény csak akkor jut ki, ha a kulcs a levezetés végén is ugyanaz, mint az elején. */
describe("deriveFromMasterKey", () => {
    const peers: BroadcastChannel[] = [];
    afterEach(() => { peers.forEach((peer) => peer.close()); peers.length = 0; clearMasterKey(); });

    const MK = new Uint8Array(32).fill(7);
    const SALT = new Uint8Array(32).fill(1);
    const INFO = new TextEncoder().encode("probe");
    // A session kulcsa a megadott MK legyen - a másik lap átadásával, ahogy élesben is jöhet.
    async function provide(key: Uint8Array): Promise<void> {
        const peer = new BroadcastChannel("e2ee-master-key");
        peers.push(peer);
        peer.postMessage({type: "provide", mk: bytesToBase64(key)});
        await waitFor(() => expect(hasMasterKey()).toBe(true));
    }

    it("zárolva locked, és a levezetés le sem fut", async () => {
        let ran = false;
        expect(await deriveFromMasterKey(async () => { ran = true; })).toEqual({kind: "locked"});
        expect(ran).toBe(false);
    });

    it("feloldva a session kulcsából vezet le: ugyanazt adja, mint a kulcs saját levezetése", async () => {
        await provide(MK);
        const expected = await hkdfBytes(await importDerivationKey(MK), SALT, INFO, 16);
        const result = await deriveFromMasterKey((ikm) => hkdfBytes(ikm, SALT, INFO, 16));
        expect(result).toEqual({kind: "derived", value: expected});
    });

    it("ha a kulcsot a levezetés KÖZBEN eldobják, az eredmény nem jut ki (locked)", async () => {
        await provide(MK);
        const result = await deriveFromMasterKey(async (ikm) => {
            const bytes = await hkdfBytes(ikm, SALT, INFO, 16);
            clearMasterKey();
            return bytes;
        });
        expect(result).toEqual({kind: "locked"});
    });

    it("ha a kulcs a levezetés közben KICSERÉLŐDIK (eldobás nélkül), az eredmény nem jut ki (locked)", async () => {
        await provide(MK);
        const result = await deriveFromMasterKey(async (ikm) => {
            const bytes = await hkdfBytes(ikm, SALT, INFO, 16);
            await enroll("másik jelszó", TEST_KDF);
            return bytes;
        });
        expect(result).toEqual({kind: "locked"});
        expect(hasMasterKey()).toBe(true);
        expect(sessionKeyEquals(MK)).toBe(false);
    });
});

/* A LOCK-KÉPERNYŐ ELŐTTI PEER-KÍSÉRLET hookja. Zárolt lapon kérdez és VÁR (a hívó karikát
   mutat), a határidő után feladja; nem-zárolt lapon nem csinál semmit. */
describe("usePeerUnlockAttempt", () => {
    const peers: BroadcastChannel[] = [];
    const makePeer = (): BroadcastChannel => {
        const peer = new BroadcastChannel("e2ee-master-key");
        peers.push(peer);
        return peer;
    };
    afterEach(() => { peers.forEach((peer) => peer.close()); peers.length = 0; clearMasterKey(); });

    it("zárolt lapon kérdez, karikát jelez, majd a határidő után feladja", async () => {
        const peer = makePeer();
        const request = new Promise((resolve) => { peer.onmessage = (event) => resolve(event.data); });

        const {result} = renderHook(() => usePeerUnlockAttempt(true));

        expect(result.current).toBe(true);
        expect(await request).toEqual({type: "request"});
        await waitFor(() => expect(result.current).toBe(false));
    });

    it("nem-zárolt lapon nem kérdez és nem vár (kontroll)", async () => {
        const peer = makePeer();
        let asked = false;
        peer.onmessage = () => { asked = true; };

        const {result} = renderHook(() => usePeerUnlockAttempt(false));

        expect(result.current).toBe(false);
        await new Promise((resolve) => { setTimeout(resolve, 60); });
        expect(asked).toBe(false);
    });
});
