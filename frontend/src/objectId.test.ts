import {afterEach, describe, expect, it, vi} from "vitest";
import {newObjectId} from "./objectId";

/* AZ AZONOSÍTÓ ALAKJA SZERZŐDÉS a backenddel: az `validateObjectId` middleware
   pontosan 24 hexa karaktert enged át (backend/src/middleware/validators.js). Ha
   ez az alak elcsúszik, MINDEN létrehozás 400-at kap — hangosan, de csak élesben.
   Az itteni állítások ezt előbb fogják meg.

   A TARTALMA pedig adatvédelmi szerződés (E2EE.md 6.3/D6): az azonosító NEM hordozhatja
   a létrehozás idejét, különben a szerver minden elem születési idejét látná. */
describe("newObjectId", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it("24 hexa karakter", () => {
        for (let i = 0; i < 50; i++) expect(newObjectId()).toMatch(/^[0-9a-f]{24}$/);
    });

    it("MIND a 12 bájt a kriptográfiai véletlenforrásból jön — időbélyeg nincs benne", () => {
        /* A véletlenforrást rögzített mintára cseréljük: ha az azonosító bármely része nem
           innen jönne (például az ObjectId-szokás szerinti időbélyeg az első négy bájtban), az
           eredmény eltérne a mintától. */
        vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
            if (array instanceof Uint8Array) array.fill(0xab);
            return array;
        });

        expect(newObjectId()).toBe("ab".repeat(12));
    });

    it("a rendszeridő nem hat rá: két különböző időpontban ugyanabból a véletlenből ugyanaz", () => {
        vi.spyOn(crypto, "getRandomValues").mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
            if (array instanceof Uint8Array) array.forEach((unused, index) => { array[index] = index; });
            return array;
        });
        vi.useFakeTimers();

        vi.setSystemTime(Date.UTC(2026, 7, 21, 12, 0, 0));
        const early = newObjectId();
        vi.setSystemTime(Date.UTC(2040, 0, 1));
        const late = newObjectId();

        expect(late).toBe(early);
    });

    it("két hívás nem ad azonosat", () => {
        const ids = new Set(Array.from({length: 200}, () => newObjectId()));

        expect(ids.size).toBe(200);
    });
});
