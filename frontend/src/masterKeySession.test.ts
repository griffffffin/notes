import {act, renderHook} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {clearMasterKey, decryptWithMasterKey, deriveFromMasterKey, encryptWithMasterKey, enroll, hasMasterKey,
    unlock, useMasterKeyStatus} from "./masterKeySession";
import {decryptContent} from "./e2ee/content";
import {hkdfBytes, importDerivationKey} from "./e2ee/localKeys";
import {enrollmentFor} from "./test/keyHandoverPeer";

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
            "hasMasterKey", "stopSharingMasterKey", "unlock", "useMasterKeyStatus", "usePeerUnlockAttempt",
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

/* A LAPOK KÖZTI KULCS-ÁTADÁS tesztjei külön fájlokban, a modul friss példányával: a függő kérés és a
   megosztás állapota modul-szintű (masterKeySessionHandover.test.ts, masterKeySessionSharing.test.ts,
   masterKeySessionWipe.test.ts). */

/* A LEVEZETÉS (deriveFromMasterKey): a helyi tár kulcsai a mesterkulcsból, a nyers kulcs kiadása nélkül.
   Az eredmény csak akkor jut ki, ha a kulcs a levezetés végén is ugyanaz, mint az elején. */
describe("deriveFromMasterKey", () => {
    afterEach(() => { clearMasterKey(); });

    const MK = new Uint8Array(32).fill(7);
    const SALT = new Uint8Array(32).fill(1);
    const INFO = new TextEncoder().encode("probe");
    // A session kulcsa a megadott MK legyen: feloldás egy vele készült beiratkozásból.
    async function unlockWith(key: Uint8Array): Promise<void> {
        await unlock("jelszó", await enrollmentFor(key));
    }

    it("zárolva locked, és a levezetés le sem fut", async () => {
        let ran = false;
        expect(await deriveFromMasterKey(async () => { ran = true; })).toEqual({kind: "locked"});
        expect(ran).toBe(false);
    });

    it("feloldva a session kulcsából vezet le: ugyanazt adja, mint a kulcs saját levezetése", async () => {
        await unlockWith(MK);
        const expected = await hkdfBytes(await importDerivationKey(MK), SALT, INFO, 16);
        const result = await deriveFromMasterKey((ikm) => hkdfBytes(ikm, SALT, INFO, 16));
        expect(result).toEqual({kind: "derived", value: expected});
    });

    it("ha a kulcsot a levezetés KÖZBEN eldobják, az eredmény nem jut ki (locked)", async () => {
        await unlockWith(MK);
        const result = await deriveFromMasterKey(async (ikm) => {
            const bytes = await hkdfBytes(ikm, SALT, INFO, 16);
            clearMasterKey();
            return bytes;
        });
        expect(result).toEqual({kind: "locked"});
    });

    it("ha a kulcs a levezetés közben KICSERÉLŐDIK (eldobás nélkül), az eredmény nem jut ki (locked)", async () => {
        await unlockWith(MK);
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
