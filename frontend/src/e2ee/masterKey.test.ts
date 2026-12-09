import {argon2id} from "hash-wasm";
import {afterEach, describe, expect, it, vi} from "vitest";
import {isAllZero, isBytes} from "../test/bytes";
import {open} from "./aead";
import {generateMasterKey, generateSalt, isUsableMasterKey, type KdfParams,
    unwrapMasterKeyWithPassword, wrapMasterKeyWithPassword} from "./masterKey";

/* A KULCS-HIERARCHIA tesztjei. A cél annak bizonyítása, hogy a három szint úgy
   viselkedik, ahogy a biztonság megköveteli: a jelszóval becsomagolt MK köre bezárul a
   helyes jelszóval (a KEK tehát a jelszóból+saltból DETERMINISZTIKUS, különben nem lehetne
   feloldani), és ROSSZ jelszóval DOB - ez maga a kliens-oldali jelszó-ellenőrzés. A KEK a
   modulból nem jut ki: a tesztek a két műveleten át mérnek, és a KEK felülírását a KDF
   kimenetén nézik (l. lent). */

/* ÁTENGEDŐ KÉMEK. A KEK-et és a kibontott bájtokat a modul nem adja ki, a felülírásukat tehát
   ott látjuk, ahol születnek: az Argon2 kimenete PONTOSAN az a tömb, amivel a művelet dolgozott,
   az `open` kimenete pedig az, amit a kibontás kapott. A kémek a valódi függvényt hívják, a
   viselkedés tehát nem változik. */
vi.mock(import("hash-wasm"), async (importOriginal) => {
    const actual = await importOriginal();
    return {...actual, argon2id: vi.fn(actual.argon2id)};
});
vi.mock(import("./aead"), async (importOriginal) => {
    const actual = await importOriginal();
    return {...actual, open: vi.fn(actual.open)};
});

afterEach(() => {
    vi.mocked(argon2id).mockClear();
    vi.mocked(open).mockClear();
});

// A tesztekben MINIMÁLIS KDF-paraméter kell, különben minden művelet ~1 mp lenne. A
// biztonsági tulajdonságokat (determinizmus, a kör, a felülírás) a paraméter nem befolyásolja.
const TEST_KDF: KdfParams = {memorySize: 256, iterations: 1, parallelism: 1};

// Az utolsó KDF-futás kimenete: a KEK - ugyanaz a tömb, amivel a művelet dolgozott.
async function lastKek(): Promise<Uint8Array> {
    const result = vi.mocked(argon2id).mock.results.at(-1);
    const kek: unknown = result?.type === "return" ? await result.value : undefined;
    if (!isBytes(kek)) throw new Error("Nem futott KDF, vagy nem bájtokat adott.");
    return kek;
}

describe("a mesterkulcs és a salt generálása", () => {
    it("a mesterkulcs 32 bájt, és két hívás KÜLÖNBÖZŐ (nem konstans)", () => {
        const first = generateMasterKey();

        expect(first).toHaveLength(32);
        expect([...generateMasterKey()]).not.toEqual([...first]);
    });

    it("a salt 16 bájt, és két hívás különböző", () => {
        const first = generateSalt();

        expect(first).toHaveLength(16);
        expect([...generateSalt()]).not.toEqual([...first]);
    });
});

describe("az MK becsomagolása és kibontása a jelszóval", () => {
    const SALT = new Uint8Array(16).fill(5);

    it("a helyes jelszóval a kör bezárul - ugyanaz az MK jön vissza", async () => {
        const masterKey = generateMasterKey();
        const wrapped = await wrapMasterKeyWithPassword("helyes jelszó", SALT, TEST_KDF, masterKey);

        expect([...await unwrapMasterKeyWithPassword("helyes jelszó", SALT, TEST_KDF, wrapped)])
            .toEqual([...masterKey]);
    });

    it("ROSSZ jelszóval a kibontás DOB (ez a jelszó-ellenőrzés a kliensen)", async () => {
        const wrapped = await wrapMasterKeyWithPassword("helyes jelszó", SALT, TEST_KDF, generateMasterKey());

        await expect(unwrapMasterKeyWithPassword("rossz jelszó", SALT, TEST_KDF, wrapped)).rejects.toThrow();
    });

    it("a NORMALIZÁLT jelszóból származtat: a kétféleképpen begépelt ékezet UGYANAZT a kulcsot adja", async () => {
        /* A felbontott „e” + kombináló ékezet és az egybeírt „é” más kódpont-sor. A szerver a
           normalizált alakot hash-eli, a mentés-visszafejtő is abból származtat (l. passwordRule.ts) -
           ha itt a beírt alak menne a KDF-be, egy másik eszközről a mesterkulcs nem nyílna ki. */
        const masterKey = generateMasterKey();
        const wrapped = await wrapMasterKeyWithPassword("Tészt-jelszó 1", SALT, TEST_KDF, masterKey);

        expect([...await unwrapMasterKeyWithPassword("Tészt-jelszó 1", SALT, TEST_KDF, wrapped)])
            .toEqual([...masterKey]);
    });

    it("MÁS salt MÁS KEK-et ad: azonos jelszóval, de más sóval a kibontás DOB", async () => {
        const wrapped = await wrapMasterKeyWithPassword("jelszó", new Uint8Array(16).fill(1), TEST_KDF,
            generateMasterKey());

        await expect(unwrapMasterKeyWithPassword("jelszó", new Uint8Array(16).fill(2), TEST_KDF, wrapped))
            .rejects.toThrow();
    });

    it("a MEGPISZKÁLT becsomagolt MK DOB, nem ad ki fél-kulcsot", async () => {
        const wrapped = await wrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, generateMasterKey());
        const [format, iv, ciphertext] = wrapped.split(".");
        const bytes = Uint8Array.from(atob(ciphertext ?? ""), (character) => character.charCodeAt(0));
        bytes[0] = (bytes[0] ?? 0) ^ 1;
        const tampered = [format, iv, btoa(String.fromCharCode(...bytes))].join(".");

        await expect(unwrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, tampered)).rejects.toThrow();
    });

    it("a HIBÁS HOSSZÚ kibontott értéket nem adja ki, és a bájtjait felülírja", async () => {
        /* Ilyen becsomagolt értéket csak a KEK birtokosa készíthet - itt a teszt maga, egy 33 bájtos
           „kulccsal". A kibontott bájtok kulcsanyagot hordozhatnak, ezért dobás előtt felülíródnak. */
        const wrapped = await wrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, new Uint8Array(33).fill(9));

        await expect(unwrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, wrapped)).rejects.toThrow(/hossza/);
        const unwrapped = vi.mocked(open).mock.results.at(-1);
        if (unwrapped?.type !== "return") throw new Error("A kibontás nem jutott el az `open`-ig.");
        expect(unwrapped.value).toHaveLength(33);
        expect(isAllZero(unwrapped.value)).toBe(true);
    });
});

describe("a KEK csak a művelet idejére él - utána a bájtjai felülírva", () => {
    /* A KEK ugyanolyan titok, mint az MK: aki ismeri, a szerveren tárolt becsomagolt MK-t kibontja.
       Az elengedett tömb tartalma a memóriában maradna (e2ee/masterKey.ts `withKek`). */
    const SALT = new Uint8Array(16).fill(7);

    it("a becsomagolás után", async () => {
        await wrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, generateMasterKey());

        const kek = await lastKek();
        expect(kek).toHaveLength(32);
        expect(isAllZero(kek)).toBe(true);
    });

    it("a kibontás után", async () => {
        const wrapped = await wrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, generateMasterKey());

        await unwrapMasterKeyWithPassword("jelszó", SALT, TEST_KDF, wrapped);

        expect(vi.mocked(argon2id)).toHaveBeenCalledTimes(2);
        expect(isAllZero(await lastKek())).toBe(true);
    });

    it("ROSSZ jelszónál is - a kibontás ott dob, a felülírás mégis megtörténik", async () => {
        const wrapped = await wrapMasterKeyWithPassword("helyes jelszó", SALT, TEST_KDF, generateMasterKey());

        await expect(unwrapMasterKeyWithPassword("rossz jelszó", SALT, TEST_KDF, wrapped)).rejects.toThrow();

        expect(vi.mocked(argon2id)).toHaveBeenCalledTimes(2);
        expect(isAllZero(await lastKek())).toBe(true);
    });
});

describe("a kívülről kapott mesterkulcs vizsgálata", () => {
    it("a 32 bájtos, nem csupa nulla kulcs használható - akkor is, ha csak az UTOLSÓ bájtja nem nulla", () => {
        const lastByteOnly = new Uint8Array(32);
        lastByteOnly[31] = 1;

        expect(isUsableMasterKey(generateMasterKey())).toBe(true);
        expect(isUsableMasterKey(lastByteOnly)).toBe(true);
    });

    it("a rossz hosszú és a csupa nulla kulcs NEM", () => {
        expect(isUsableMasterKey(new Uint8Array(31).fill(1))).toBe(false);
        expect(isUsableMasterKey(new Uint8Array(33).fill(1))).toBe(false);
        expect(isUsableMasterKey(new Uint8Array(32))).toBe(false);
    });
});

describe("a KEK nem hagyja el a modult", () => {
    it("az exportlista rögzített: KEK-et kiadó függvény nem kerülhet ki észrevétlenül", async () => {
        /* Ha új export kell, ITT kell kimondani - és előtte megnézni, hogy nem ad-e ki kulcsbájtot (a
           masterKeySession.test.ts exportlistájának párja). */
        expect(Object.keys(await import("./masterKey")).sort()).toEqual([
            "KEY_BYTES", "generateMasterKey", "generateSalt", "isUsableMasterKey", "unwrapMasterKeyWithPassword",
            "wrapMasterKeyWithPassword",
        ]);
    });
});
