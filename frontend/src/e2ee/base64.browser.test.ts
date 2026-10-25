import {afterEach, describe, expect, it, vi} from "vitest";
import {base64ToBytes, bytesToBase64} from "./base64";

/* A NATÍV ÉS A TARTALÉK BASE64-ÚT EGYEZÉSE - valódi Chromiumban (vitest.config.js,
   `chromium` projekt).

   Miért kell: a dekódolás két úton mehet (base64.ts): a böngésző natív
   `Uint8Array.fromBase64`-ével, vagy a régi `atob`-os tartalékkal. Hogy melyiken, az a
   BÖNGÉSZŐ VERZIÓJÁN múlik, nem rajtunk. Ha a kettő egy bemenetre mást adna, ugyanaz a
   titkosított tartalom két telefonon kétféleképp dekódolódna, és ezt semmi nem jelezné.
   A jsdom-os teszt (base64.test.ts) csak azt nézi, hogy a modul a megfelelő utat
   VÁLASZTJA - a natív függvény ott nem is létezik (Node 22). Ez a fájl a VALÓDI natív
   függvényt veti össze a tartalékkal: ugyanazt fogadják-e el, és ugyanazt adják-e. */

const nativeDescriptor = Object.getOwnPropertyDescriptor(Uint8Array, "fromBase64");

/* A tartalék utat a natív függvény ideiglenes eltávolításával kényszerítjük, ugyanúgy, mint
   a jsdom-os teszt. A visszaállítás az EREDETI tulajdonság-leíróval megy, nem sima
   értékadással: így a beépített függvény ugyanolyan marad, mint előtte (például nem
   felsorolható), és a következő teszt nem egy módosított globálist lát. */
function withFallback<T>(run: () => T): T {
    delete Uint8Array.fromBase64;
    try {
        return run();
    } finally {
        if (nativeDescriptor !== undefined)
            Object.defineProperty(Uint8Array, "fromBase64", nativeDescriptor);
    }
}

afterEach(() => {
    vi.restoreAllMocks();
});

/* Egy dekódolás KIMENETELE: vagy elfogadta a bemenetet (és ezt adta), vagy dobott. A hiba
   TÍPUSÁT szándékosan nem hasonlítjuk: a natív út `SyntaxError`-t, a tartalék
   `InvalidCharacterError`-t dob, és erre a hívók nem építenek (base64.ts). */
type Outcome = {accepted: true; bytes: Uint8Array} | {accepted: false};

function attempt(decode: () => Uint8Array): Outcome {
    try {
        return {accepted: true, bytes: decode()};
    } catch {
        return {accepted: false};
    }
}

/* A natív dekódoló hiánya NEM számíthat „elutasításnak": akkor a lenti összevetés csendben
   átmenne minden érvénytelen bemeneten (mindkét oldal „elutasít"). Ezért a hiány itt, a
   próbálkozáson KÍVÜL dob, és a teszt hangosan bukik. */
function decodeNatively(text: string): Outcome {
    const decode = Uint8Array.fromBase64;
    if (decode === undefined) throw new Error("A böngésző nem ismeri a Uint8Array.fromBase64-et.");
    return attempt(() => decode(text));
}

const decodeWithFallback = (text: string): Outcome =>
    withFallback(() => attempt(() => base64ToBytes(text)));

/* A natív KÓDOLÓ (`toBase64`) típusát a projekt nem írja le, mert az éles kód nem használja
   (a kódolás a régi úton marad, l. base64.ts). Ezért itt `unknown`-ként vesszük elő, és
   futásidőben szűkítjük. */
function encodeNatively(bytes: Uint8Array): string {
    const method: unknown = Reflect.get(Uint8Array.prototype, "toBase64");
    if (typeof method !== "function")
        throw new Error("A böngésző nem ismeri a Uint8Array.prototype.toBase64-et.");
    const text: unknown = Reflect.apply(method, bytes, []);
    if (typeof text !== "string") throw new Error("A natív toBase64 nem szöveget adott.");
    return text;
}

/* Determinisztikus álvéletlen bájtok (xorshift32, rögzített maggal): egy bukás így UGYANAZZAL
   a bemenettel ismételhető meg, nem egy elszállt véletlen mintával. */
function pseudoRandomBytes(length: number, seed: number): Uint8Array {
    const bytes = new Uint8Array(length);
    let state = seed;
    for (let index = 0; index < length; index++) {
        state = (state ^ (state << 13)) >>> 0;
        state = (state ^ (state >>> 17)) >>> 0;
        state = (state ^ (state << 5)) >>> 0;
        bytes[index] = state & 0xff;
    }
    return bytes;
}

/* A hosszak: minden 0 és 64 között (a 3 bájtos csoportok és a kitöltés minden esete), a
   kódoló 8192 bájtos darabolásának határai (base64.ts), és egy több darabos tömb (három
   teljes darab + maradék). Egy ennél nagyobb tömb új esetet nem fed le, csak lassít: a
   100 000 bájtos változat egymagában ~2 s volt a Pi-n (mérve, 2026-10-23). */
const LENGTHS = [
    ...Array.from({length: 65}, (_, index) => index),
    255, 256, 257, 8191, 8192, 8193, 3 * 8192 + 5,
];

/* A szélső esetek: nem kanonikus vagy hibás alakok. Itt nem azt rögzítjük, hogy MIT kell
   tenni velük, hanem hogy a két út UGYANAZT tegye. */
const EDGE_CASES: readonly (readonly [string, string])[] = [
    ["üres szöveg", ""],
    ["kitöltés nélkül, 2 karakter", "AQ"],
    ["kitöltés nélkül, 3 karakter", "AQI"],
    ["egy kitöltőjel, ahol kettő kellene", "AQ="],
    ["fölös kitöltőjel", "AQ==="],
    ["négy kitöltőjel egy teljes csoport után", "AQID===="],
    ["kitöltőjel az elején", "=AQI"],
    ["kitöltőjel középen", "AQ=I"],
    ["nem nulla kitöltő-bitek", "QR=="],
    ["szóköz a közepén", "AQ ID"],
    ["sortörés a közepén", "AQ\nID"],
    ["tabulátor és lapdobás", "\tAQ\fID"],
    ["szóköz a végén", "AQID "],
    ["nem törhető szóköz (nem ASCII)", " AQID"],
    ["base64url-karakterek", "AQ-_"],
    ["idegen karakter", "AQ!D"],
    ["nem ASCII betű", "AQIé"],
    ["egyetlen karakter", "A"],
    ["öt karakter", "AQIDB"],
];

describe("base64 - natív és tartalék út egy valódi böngészőben", () => {
    it("a Chromium ismeri a natív dekódolót és kódolót (enélkül a lenti összevetés üres volna)", () => {
        expect(Uint8Array.fromBase64).toBeTypeOf("function");
        expect(Reflect.get(Uint8Array.prototype, "toBase64")).toBeTypeOf("function");
    });

    it("a modul natív dekódolóval NEM hívja az atob-ot, a tartalék-kényszerítés alatt igen", () => {
        // A kém igazolja, hogy a withFallback tényleg a tartalék utat futtatja - különben az
        // összevetés a natívat a natívval hasonlítaná, és mindig átmenne.
        const atob = vi.spyOn(globalThis, "atob");

        expect(base64ToBytes("AQID")).toEqual(new Uint8Array([1, 2, 3]));
        expect(atob).not.toHaveBeenCalled();

        expect(withFallback(() => base64ToBytes("AQID"))).toEqual(new Uint8Array([1, 2, 3]));
        expect(atob).toHaveBeenCalledOnce();
    });

    it.each(LENGTHS)("%i bájt: a kódolónk a natívval azonos szöveget ad, és mindkét dekódoló visszaadja a bájtokat", (length) => {
        const bytes = pseudoRandomBytes(length, 0x9e3779b9 ^ length);
        const text = bytesToBase64(bytes);

        expect(text).toBe(encodeNatively(bytes));
        expect(decodeNatively(text)).toEqual({accepted: true, bytes});
        expect(decodeWithFallback(text)).toEqual({accepted: true, bytes});
    });

    it.each(EDGE_CASES)("%s: a két dekódoló ugyanazt fogadja el, és ugyanazt adja", (_, text) => {
        expect(decodeWithFallback(text)).toEqual(decodeNatively(text));
    });
});
