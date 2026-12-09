import {waitFor} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {decryptContent} from "./e2ee/content";
import {isAllZero} from "./test/bytes";
import {askWhileLocked, closePeers, enrollmentFor, openPeer, pauseOpen, resultOf, sealFor, TEST_KDF}
    from "./test/keyHandoverPeer";
import {settle} from "./test/realTime";

/* A MESTERKULCS BÁJTJAINAK FELÜLÍRÁSA (masterKeySession.ts). Az elengedett tömb tartalma a memóriában
   marad, amíg a helyére valami más nem kerül; ezért a session minden kulcsot felülír, amit elenged: a
   kijelentkezéskor eldobottat, a lecseréltet, a fölöslegesen kapottat és a soha be nem állítottat.

   A KULCSOT A MODUL NEM ADJA KI, a felülírást tehát ott látjuk, ahol a tömb született: a regisztráció
   friss kulcsa, a feloldás kibontott kulcsa és a másik laptól kapott, kibontott kulcs PONTOSAN az a
   tömb, amit a session megtart (a beállítás nem másol). Átengedő kémek fogják meg őket; a viselkedés
   nem változik. A „másik lap" a test/keyHandoverPeer.ts.

   FRISS MODULPÉLDÁNY minden tesztben, mint a masterKeySessionSharing.test.ts-ben: a kulcs és a
   csatorna-kezelő modul-szintű, és a régi példány a csatornán tovább hallgatna. A kémeket ezért a
   friss példánnyal együtt kérjük el, és a hívás-listájukat nullázzuk. */

vi.mock(import("./e2ee/masterKey"), async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        generateMasterKey: vi.fn(actual.generateMasterKey),
        unwrapMasterKeyWithPassword: vi.fn(actual.unwrapMasterKeyWithPassword),
        wrapMasterKeyWithPassword: vi.fn(actual.wrapMasterKeyWithPassword),
    };
});
vi.mock(import("./e2ee/keyHandover"), async (importOriginal) => {
    const actual = await importOriginal();
    return {...actual, openSealedKey: vi.fn(actual.openSealedKey)};
});

type Session = typeof import("./masterKeySession");
type Keys = typeof import("./e2ee/masterKey");
type Handover = typeof import("./e2ee/keyHandover");

const MK = new Uint8Array(32).fill(7);
const OTHER_MK = new Uint8Array(32).fill(9);

let session: Session;
let keys: Keys;
let handover: Handover;

beforeEach(async () => {
    vi.resetModules();
    session = await import("./masterKeySession");
    keys = await import("./e2ee/masterKey");
    handover = await import("./e2ee/keyHandover");
    vi.clearAllMocks();
});

afterEach(() => {
    session.clearMasterKey();
    session.stopSharingMasterKey();
    closePeers();
});

// A másik laptól kapott kulcsok: a kibontások eredménye, megvárva - az a tömb, amit a session átvesz.
const opened = (index: number): Promise<Uint8Array | null> =>
    resultOf(vi.mocked(handover.openSealedKey).mock.results, index);

// A regisztráció friss kulcsa - az a tömb, amit a session megtart.
function enrolledKey(): Uint8Array {
    const result = vi.mocked(keys.generateMasterKey).mock.results.at(-1);
    if (result?.type !== "return") throw new Error("Nem futott regisztráció.");
    return result.value;
}

// A feloldás kibontott kulcsa - ugyanígy.
async function unlockedKey(): Promise<Uint8Array> {
    const result = vi.mocked(keys.unwrapMasterKeyWithPassword).mock.results.at(-1);
    if (result?.type !== "return") throw new Error("Nem futott feloldás.");
    return await result.value;
}

// A ZÁROLT LAP ÁTVESZI A KULCSOT egy másik laptól: kér, a másik lap titkosítva átadja.
async function adoptFromPeer(key: Uint8Array<ArrayBuffer>): Promise<void> {
    const enrollment = await enrollmentFor(key);
    const peer = openPeer();
    const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
    peer.provide(await sealFor(publicKey, enrollment.wrappedMk, key));
    await waitFor(() => expect(session.hasMasterKey()).toBe(true));
}

/* MELYIK KULCS VAN A SESSIONNÉL - a viselkedéséből (a nyers kulcsot nem adja ki): amit titkosít, azt a
   megadott kulcs visszafejti. */
function sessionKeyEquals(key: Uint8Array): boolean {
    const envelope = session.encryptWithMasterKey("probe", "probe-id", "probe");
    try {
        return decryptContent(key, "probe", "probe-id", envelope) === "probe";
    } catch {
        return false;
    }
}

describe("az eldobott kulcs bájtjai felülírva (clearMasterKey)", () => {
    it("a regisztrált kulcsé", async () => {
        await session.enroll("jelszó", TEST_KDF);
        const key = enrolledKey();
        expect(isAllZero(key), "kontroll: a regisztráció után a kulcs él").toBe(false);

        session.clearMasterKey();

        expect(isAllZero(key)).toBe(true);
        expect(session.hasMasterKey()).toBe(false);
    });

    it("a feloldott kulcsé", async () => {
        await session.unlock("jelszó", await enrollmentFor(MK));
        const key = await unlockedKey();
        expect([...key], "kontroll: a feloldás után a kulcs él").toEqual([...MK]);

        session.clearMasterKey();

        expect(isAllZero(key)).toBe(true);
    });

    it("a másik laptól átvett kulcsé", async () => {
        await adoptFromPeer(MK);
        const adopted = await opened(0);
        expect([...adopted ?? []], "kontroll: az átvett kulcs él").toEqual([...MK]);

        session.clearMasterKey();

        expect(isAllZero(adopted ?? MK)).toBe(true);
    });
});

describe("a lecserélt kulcs bájtjai felülírva", () => {
    it("ha a lapnak már van kulcsa, és újat kap, a régi felülíródik, és az új dolgozik", async () => {
        /* Élesben ma nincs ilyen út: a belépés és a regisztráció kulcs nélküli lapon fut, és a másik laptól
           csak a zárolt lap vesz át. A beállítás azonban erre nem épít - egy elengedett kulcs nem maradhat a
           memóriában. */
        await session.enroll("jelszó", TEST_KDF);
        const replaced = enrolledKey();

        await session.unlock("jelszó", await enrollmentFor(OTHER_MK));

        expect(isAllZero(replaced)).toBe(true);
        expect(sessionKeyEquals(OTHER_MK)).toBe(true);
    });
});

describe("a soha be nem állított kulcs bájtjai felülírva", () => {
    it("ha a regisztráció becsomagolása elbukik, a friss kulcs felülíródik, és a lap zárolva marad", async () => {
        vi.mocked(keys.wrapMasterKeyWithPassword).mockRejectedValueOnce(new Error("Az Argon2 nem kapott memóriát."));

        await expect(session.enroll("jelszó", TEST_KDF)).rejects.toThrow("nem kapott memóriát");

        const fresh = enrolledKey();
        expect(fresh).toHaveLength(32);
        expect(isAllZero(fresh)).toBe(true);
        expect(session.hasMasterKey()).toBe(false);
    });
});

describe("a másik laptól kapott kulcs", () => {
    it("ha egy kérésre két lap is válaszol, az egyiket átveszi, a fölöslegesen kibontott másikat felülírja", async () => {
        /* Az első választ kibontja, de mielőtt átvenné, megáll; közben a második válasz kibontása végigmegy,
           és azt átveszi. Az elsőnek így már nincs helye: a lap nem zárolt, a függő kérés megszűnt. */
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        const paused = pauseOpen(vi.mocked(handover.openSealedKey));

        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));
        await paused.reached;
        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
        paused.release();
        const [superfluous, adopted] = [await opened(0), await opened(1)];
        await settle();

        expect(isAllZero(superfluous ?? MK), "a fölöslegesen kibontott kulcs a memóriában maradt").toBe(true);
        expect([...adopted ?? []], "kontroll: az átvett kulcs él").toEqual([...MK]);
        expect(sessionKeyEquals(MK)).toBe(true);
    });

    it("a CSUPA NULLA kulcsot nem veszi át: azzal nem dolgozunk", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);

        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, new Uint8Array(32)));
        await waitFor(() => expect(handover.openSealedKey).toHaveBeenCalledTimes(1));
        expect([...await opened(0) ?? []], "kontroll: a kibontás sikerült").toEqual([...new Uint8Array(32)]);
        await settle();

        expect(session.hasMasterKey()).toBe(false);
    });
});
