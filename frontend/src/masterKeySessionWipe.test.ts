import {waitFor} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {decryptContent} from "./e2ee/content";
import {isAllZero} from "./test/bytes";
import type {Enrollment} from "./types/api";

/* A MESTERKULCS BÁJTJAINAK FELÜLÍRÁSA (masterKeySession.ts). Az elengedett tömb tartalma a memóriában
   marad, amíg a helyére valami más nem kerül; ezért a session minden kulcsot felülír, amit elenged: a
   kijelentkezéskor eldobottat, a lecseréltet, a fölöslegesen kapottat és a soha be nem állítottat.

   A KULCSOT A MODUL NEM ADJA KI, a felülírást tehát ott látjuk, ahol a tömb született: a regisztráció
   friss kulcsa, a feloldás kibontott kulcsa és a csatornán kapott, dekódolt kulcs PONTOSAN az a tömb,
   amit a session megtart (a beállítás nem másol). Átengedő kémek fogják meg őket; a viselkedés nem
   változik.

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
vi.mock(import("./e2ee/base64"), async (importOriginal) => {
    const actual = await importOriginal();
    return {...actual, base64ToBytes: vi.fn(actual.base64ToBytes)};
});

type Session = typeof import("./masterKeySession");
type Keys = typeof import("./e2ee/masterKey");
type Base64 = typeof import("./e2ee/base64");

const CHANNEL_NAME = "e2ee-master-key";
const TEST_KDF = {memorySize: 256, iterations: 1, parallelism: 1};
const MK = new Uint8Array(32).fill(7);
const OTHER_MK = new Uint8Array(32).fill(9);

let session: Session;
let keys: Keys;
let base64: Base64;
const peers: BroadcastChannel[] = [];

beforeEach(async () => {
    vi.resetModules();
    session = await import("./masterKeySession");
    keys = await import("./e2ee/masterKey");
    base64 = await import("./e2ee/base64");
    vi.clearAllMocks();
});

afterEach(() => {
    session.clearMasterKey();
    session.stopSharingMasterKey();
    peers.forEach((peer) => { peer.close(); });
    peers.length = 0;
});

// Egy másik lap, ami kulcsot ajánl fel. A felajánlott szöveget visszaadja: a dekódolását ez alapján keressük.
function offerFromPeer(key: Uint8Array | string): string {
    const peer = new BroadcastChannel(CHANNEL_NAME);
    peers.push(peer);
    const text = typeof key === "string" ? key : base64.bytesToBase64(key);
    peer.postMessage({type: "provide", mk: text});
    return text;
}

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

/* A csatornán kapott szöveg dekódolásai. A dekódolót más is hívja (a feloldás a sót, a visszafejtés
   a borítékot), ezért a bemenete alapján választjuk ki. */
function decodedOffers(text: string): ReturnType<Base64["base64ToBytes"]>[] {
    const {calls, results} = vi.mocked(base64.base64ToBytes).mock;
    return calls.flatMap(([input], index) => {
        const result = results[index];
        return input === text && result?.type === "return" ? [result.value] : [];
    });
}

// Beiratkozás a megadott kulccsal, a session érintése nélkül - mintha egy fiók máshol regisztrált volna.
async function enrollmentFor(masterKey: Uint8Array): Promise<Enrollment> {
    const salt = keys.generateSalt();
    const wrappedMk = await keys.wrapMasterKeyWithPassword("jelszó", salt, TEST_KDF, masterKey);
    return {wrappedMk, kdfSalt: base64.bytesToBase64(salt), kdf: {algorithm: "argon2id", ...TEST_KDF}};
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
        const offer = offerFromPeer(MK);
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
        const [adopted] = decodedOffers(offer);
        expect([...adopted ?? []], "kontroll: az átvett kulcs él").toEqual([...MK]);

        session.clearMasterKey();

        expect(isAllZero(adopted ?? MK)).toBe(true);
    });
});

describe("a lecserélt kulcs bájtjai felülírva", () => {
    it("egy másik laptól átvett kulcs mellett belépve a régi kulcs felülíródik, és az új dolgozik", async () => {
        /* Így áll elő élesben: a kijelentkezett lap is átveszi a felajánlott kulcsot, majd valaki belép
           rajta. A belépés kulcsa a mérvadó, a régi nem maradhat a memóriában. */
        const offer = offerFromPeer(MK);
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
        const [adopted] = decodedOffers(offer);

        await session.unlock("jelszó", await enrollmentFor(OTHER_MK));

        expect(isAllZero(adopted ?? MK)).toBe(true);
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

describe("a csatornán kapott kulcs", () => {
    it("a FELOLDOTT lap a fölöslegesen kapott kulcsot felülírja, a sajátját megtartja", async () => {
        await session.enroll("jelszó", TEST_KDF);
        const own = enrolledKey().slice();

        const offer = offerFromPeer(OTHER_MK);
        await waitFor(() => expect(decodedOffers(offer)).toHaveLength(1));

        expect(isAllZero(decodedOffers(offer)[0] ?? OTHER_MK)).toBe(true);
        expect(sessionKeyEquals(own)).toBe(true);
    });

    it("a ROSSZ HOSSZÚ kulcsot a zárolt lap nem veszi át, és a dekódolt bájtokat felülírja", async () => {
        const offer = offerFromPeer(new Uint8Array(31).fill(7));
        await waitFor(() => expect(decodedOffers(offer)).toHaveLength(1));

        expect(session.hasMasterKey()).toBe(false);
        expect(isAllZero(decodedOffers(offer)[0] ?? MK)).toBe(true);
    });

    it("a CSUPA NULLA kulcsot sem veszi át: azzal nem dolgozunk", async () => {
        const offer = offerFromPeer(new Uint8Array(32));
        await waitFor(() => expect(decodedOffers(offer)).toHaveLength(1));

        expect(session.hasMasterKey()).toBe(false);
    });

    it("a dekódolhatatlan szöveget elengedi, kezeletlen hiba nélkül, és utána egy jó kulcsot átvesz", async () => {
        /* A dekódoló a hibás base64-re DOB. Elkapás nélkül a hiba a csatorna-kezelőből kezeletlenül
           szállna el, és azt a folyamat `uncaughtException` eseménye jelzi: azt figyeljük, hogy a
           bukás ennél a tesztnél látsszon, ne csak a futás végén, gazdátlanul. */
        const uncaught = vi.fn();
        process.on("uncaughtException", uncaught);
        try {
            const garbage = offerFromPeer("nem base64!");
            offerFromPeer(MK);
            await waitFor(() => expect(session.hasMasterKey()).toBe(true));

            const {calls, results} = vi.mocked(base64.base64ToBytes).mock;
            expect(results[calls.findIndex(([input]) => input === garbage)]?.type).toBe("throw");
            expect(uncaught).not.toHaveBeenCalled();
            expect(sessionKeyEquals(MK)).toBe(true);
        } finally {
            process.off("uncaughtException", uncaught);
        }
    });
});
