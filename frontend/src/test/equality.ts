/* KÖZÖS EGYENLŐSÉG-VIZSGÁLÓ A TESZTEKHEZ - az „üres" szerkezeti összevetés csapdája ellen.

   A CSAPDA. A vitest szerkezeti összevetése (`toEqual`, `toStrictEqual`, `toHaveBeenCalledWith` és
   társaik) egy objektumból csak a FELSOROLHATÓ SAJÁT mezőit látja. Ahol ilyen nincs, ott két
   tetszőleges példány „egyenlő" - a teszt semmit nem állít, mégis zöld. MÉRVE (2026-11-05, vitest
   4.1.12, e nélkül a vizsgáló nélkül):
     - a saját, csak `#privát` mezős osztály két különböző példánya egyenlő (nálunk: StoreVersion);
     - két különböző tartalmú ArrayBuffer a `toEqual` szerint egyenlő (a vitest csak a
       `toStrictEqual`-ban hasonlítja bájtra) - a `toHaveBeenCalledWith` is így néz;
     - két Promise egyenlő; Chromiumban két különböző CryptoKey, és egy lemondott meg egy nem
       lemondott AbortSignal is egyenlő.

   Egyéni egyenlőség-vizsgálóként a vitest saját szabályai ELŐTT fut (az `eq` függvénye előbb az
   egyéni vizsgálókat kérdezi, csak utána az azonosságot - MÉRVE a forrásból és futtatva):
     - AZONOS objektumba nem szól bele (az azonosság a vitest dolga);
     - az ArrayBuffert és a DataView-t bájtra hasonlítja, minden összevetésben;
     - ha a két érték ugyanannak az osztálynak a példánya, és van `matches` metódusa, azzal veti
       össze (StoreVersion);
     - két különböző ESEMÉNYCÉLT (AbortSignal, BroadcastChannel) mindig megállít: azoknál az azonosság
       számít, nem az állapot;
     - ha egyiknek sincs felsorolható saját mezője, HANGOSAN megáll: a szerkezeti összevetés ott üres,
       és ezt ki kell mondani, nem zölden átengedni. A teszt ilyenkor az AZONOSSÁGOT nézze (`toBe`),
       vagy egy kiolvasható tulajdonságot;
     - nem szól bele abba, amit a vitest maga ÉRTELMESEN hasonlít: sima objektum, tömb és minden
       bejárható érték (Map, Set, típusos tömb), URL, Date, RegExp, a burkoló típusok, a
       Temporal-típusok, a DOM-csomópont (isEqualNode), és a hiba-objektum.

   Ami így sem látszik: egy osztály, amelynek nyilvános ÉS privát mezője is van - a vitest a nyilvános
   részt veti össze, a privátot nem. Ilyen osztálynak `matches` kell.

   Mindkét vitest-projekt betölti (jsdom: setup.tsx, Chromium: vitest.config.js setupFiles). */

import {expect} from "vitest";

const VITEST_TAGS = new Set(["[object Date]", "[object RegExp]", "[object Number]", "[object String]", "[object Boolean]"]);

/* Amit a vitest `eq`-ja maga, értelmesen hasonlít össze (a bejárhatót az iterableEquality). */
function comparedByVitest(value: object): boolean {
    const tag = Object.prototype.toString.call(value);
    return VITEST_TAGS.has(tag) || tag.startsWith("[object Temporal.")
        || (typeof URL === "function" && value instanceof URL)
        || (typeof Node !== "undefined" && value instanceof Node)
        || Symbol.iterator in value;
}

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
    left.length === right.length && left.every((byte, index) => byte === right[index]);

const viewBytes = (view: DataView): Uint8Array => new Uint8Array(view.buffer, view.byteOffset, view.byteLength);

/* Eseménycél alakú-e - megvalósítástól függetlenül (l. lent, a Node és a jsdom keveredése miatt). */
const isEventTargetLike = (value: object): boolean =>
    "addEventListener" in value && typeof value.addEventListener === "function"
    && "removeEventListener" in value && typeof value.removeEventListener === "function"
    && "dispatchEvent" in value && typeof value.dispatchEvent === "function";

/* Felsorolható saját kulcs (szöveg VAGY szimbólum) - a vitest szerkezeti összevetése ezeket látja. */
const hasEnumerableOwnKeys = (value: object): boolean =>
    Reflect.ownKeys(value).some((key) => Object.prototype.propertyIsEnumerable.call(value, key));

function opaqueStateEquality(left: unknown, right: unknown): boolean | undefined {
    if (Object.is(left, right)) return undefined;
    if (typeof left !== "object" || left === null || typeof right !== "object" || right === null) return undefined;
    if (left instanceof Error || right instanceof Error) return undefined;
    const prototype: unknown = Object.getPrototypeOf(left);
    if (prototype === null || prototype === Object.prototype || prototype !== Object.getPrototypeOf(right)) return undefined;
    if (left instanceof ArrayBuffer && right instanceof ArrayBuffer) return sameBytes(new Uint8Array(left), new Uint8Array(right));
    if (left instanceof DataView && right instanceof DataView) return sameBytes(viewBytes(left), viewBytes(right));
    if (comparedByVitest(left)) return undefined;
    /* Az ESEMÉNYCÉL (AbortSignal, BroadcastChannel, Worker - a DOM-csomópont a fenti szabállyal kiesett)
       AZONOSSÁG szerint számít: egy kérés az ÉN jelemet kapta-e, nem azt, hogy egy ugyanolyan állapotú
       másikat. Nem az „üres" szabályon múlik: MÉRVE (2026-11-05), a vitest jsdom-környezetében az
       AbortSignal a NODE megvalósítása, a belső állapota felsorolható szimbólum-kulcsokon áll (kEvents,
       kAborted), tehát két friss jel „állapotra egyenlő"; a globális EventTarget viszont a jsdom-é, így
       az `instanceof EventTarget` HAMIS. Ezért az alakjáról ismerjük fel. */
    if (isEventTargetLike(left) && isEventTargetLike(right)) {
        throw new Error(`A(z) ${left.constructor.name} eseménycél: az AZONOSSÁGA számít, nem a szerkezete - ` +
            "két különböző példány szerkezeti összevetése félrevezető. Az azonosságot nézd (toBe).");
    }
    if ("matches" in left && typeof left.matches === "function") {
        const same: unknown = left.matches(right);
        return same === true;
    }
    if (!hasEnumerableOwnKeys(left) && !hasEnumerableOwnKeys(right)) {
        const constructor = typeof prototype === "object" && "constructor" in prototype ? prototype.constructor : undefined;
        const name = typeof constructor === "function" ? constructor.name : "?";
        throw new Error(`A(z) ${name} példányainak szerkezeti összevetése üres: nincs felsorolható ` +
            "saját mezőjük, így a vitest két különböző példányt is „egyenlőnek\" látna. Az azonosságot " +
            "nézd (toBe), egy kiolvasható tulajdonságát hasonlítsd, vagy adj az osztálynak matches-metódust.");
    }
    return undefined;
}

expect.addEqualityTesters([opaqueStateEquality]);
