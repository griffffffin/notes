import {afterEach, describe, expect, it, vi} from "vitest";
import {base64ToBytes, bytesToBase64} from "./base64";

/* A BASE64-SEGÉD tesztjei. A dekódolás két úton mehet (E2EE.md 6.3 D5): a böngésző natív
   `Uint8Array.fromBase64`-ével, ha van, különben a régi `atob`-os tartalékkal.

   A tesztkörnyezet (Node 22 + jsdom) a natív függvényt NEM ismeri, ezért a natív utat itt
   egy kém (spy) helyettesíti — azt nézzük, hogy a modul a megfelelő utat VÁLASZTJA-e, és a
   választott út eredményét adja-e vissza. Hogy a valódi natív függvény ugyanazt adja, mint
   a tartalék, azt valódi Chrome-ban mértük (l. base64.ts). A tartalék utat minden teszt
   KIMONDOTTAN kényszeríti (a natív függvény törlésével), hogy egy jövőbeli, natívat már
   ismerő Node se vigye el csendben a másik ágra. */

const nativeAtStart = Uint8Array.fromBase64;

afterEach(() => {
    if (nativeAtStart === undefined) delete Uint8Array.fromBase64;
    else Uint8Array.fromBase64 = nativeAtStart;
});

describe("base64ToBytes", () => {
    it("a natív dekódolót használja, ha a böngésző adja, és annak eredményét adja vissza", () => {
        // A kém a bemenet HOSSZÁT adja vissza: így a natív út eredménye megkülönböztethető
        // attól, amit a tartalék út adna ([1, 2, 3]).
        const native = vi.fn((text: string) => new Uint8Array([text.length]));
        Uint8Array.fromBase64 = native;

        expect(base64ToBytes("AQID")).toEqual(new Uint8Array([4]));
        expect(native).toHaveBeenCalledExactlyOnceWith("AQID");
    });

    it("natív dekódoló nélkül a tartalék út dekódol helyesen", () => {
        delete Uint8Array.fromBase64;

        expect(base64ToBytes("AQID")).toEqual(new Uint8Array([1, 2, 3]));
    });

    it("a tartalék út a kódoló kimenetét bájtra visszaadja, darabolásnál nagyobb tömbön is", () => {
        delete Uint8Array.fromBase64;
        // A kódoló 8192 bájtos darabokban dolgozik (base64.ts): három darab + maradék.
        const bytes = new Uint8Array(3 * 8192 + 5).map((_, index) => (index * 31) % 256);

        expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    });

    it("érvénytelen bemenetre a tartalék út dob, nem ad csendben hibás bájtokat", () => {
        delete Uint8Array.fromBase64;

        expect(() => base64ToBytes("AQ!D")).toThrow();
    });
});
