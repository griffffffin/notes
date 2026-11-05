import {describe, expect, it} from "vitest";
import {ItemMap} from "../sync/itemMap";
import {StoreVersion} from "../sync/store";

/* A KÖZÖS EGYENLŐSÉG-VIZSGÁLÓ (test/equality.ts) - a setup tölti be, itt csak a hatását mérjük. */

class Opaque {
    readonly #value: number;

    constructor(value: number) {
        this.#value = value;
    }

    get value(): number {
        return this.#value;
    }
}

describe("a közös egyenlőség-vizsgáló", () => {
    it("a StoreVersion-t a matches-szel veti össze: különböző verzió NEM egyenlő, azonos igen", () => {
        expect(new StoreVersion("a")).not.toStrictEqual(new StoreVersion("b"));
        expect(new StoreVersion("a")).toStrictEqual(new StoreVersion("a"));
        expect({kind: "committed", version: new StoreVersion("a")})
            .not.toStrictEqual({kind: "committed", version: new StoreVersion("b")});
    });

    it("a matches nélküli, csak privát állapotú osztály szerkezeti összevetése HANGOSAN megáll", () => {
        expect(() => expect(new Opaque(1)).toStrictEqual(new Opaque(2))).toThrow(/szerkezeti összevetése üres/);
        expect(() => expect(new Opaque(1)).toEqual(new Opaque(1))).toThrow(/szerkezeti összevetése üres/);
    });

    it("ugyanazt az objektumot egyenlőnek hagyja (az azonosság a vitest dolga), egy MÁSIK jelet nem", () => {
        const {signal} = new AbortController();
        expect({signal}).toStrictEqual({signal});
        expect(() => expect({signal}).toStrictEqual({signal: new AbortController().signal}))
            .toThrow(/AZONOSSÁGA számít/);
    });

    it("a bájt-puffert MINDEN összevetésben bájtra hasonlítja (a vitest a toEqual-ban nem)", () => {
        expect(new Uint8Array([1, 2]).buffer).not.toEqual(new Uint8Array([9, 9]).buffer);
        expect(new Uint8Array([1, 2]).buffer).toEqual(new Uint8Array([1, 2]).buffer);
        expect(new DataView(new Uint8Array([0, 1, 2]).buffer, 1)).toEqual(new DataView(new Uint8Array([1, 2]).buffer));
        expect(new DataView(new Uint8Array([3]).buffer)).not.toEqual(new DataView(new Uint8Array([4]).buffer));
    });

    it("a tartalom nélküli natív objektumot (Promise) sem engedi zölden át", () => {
        expect(() => expect(Promise.resolve(1)).toEqual(Promise.resolve(2))).toThrow(/szerkezeti összevetése üres/);
    });

    it("beépített típusokba, hibákba és nyilvános mezős osztályokba nem szól bele", () => {
        expect(new Date(1)).not.toStrictEqual(new Date(2));
        expect(new Map([[1, "a"]])).toStrictEqual(new Map([[1, "a"]]));
        expect(new Uint8Array([1])).not.toStrictEqual(new Uint8Array([2]));
        expect(new Error("x")).toStrictEqual(new Error("x"));
        expect(ItemMap.of([{_id: "a"}])).not.toStrictEqual(ItemMap.of([{_id: "b"}]));
        expect(ItemMap.of([{_id: "a"}])).toStrictEqual(ItemMap.of([{_id: "a"}]));
    });
});
