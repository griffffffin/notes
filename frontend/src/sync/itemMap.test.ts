import {describe, expect, it} from "vitest";
import {CHUNKS, chunkOf, ItemMap} from "./itemMap";

/* AZ ELEM-TÉRKÉP (itemMap.ts) - a tükör alatti, szerkezetileg megosztott térkép. */

type Entry = {readonly _id: string; readonly value: number};
const entry = (id: string, value = 0): Entry => ({_id: id, value});
const hexId = (n: number): string => n.toString(16).padStart(24, "0");

describe("ItemMap", () => {
    it("üres: nincs elem, minden rész undefined", () => {
        const map = ItemMap.empty<Entry>();
        expect(map.size).toBe(0);
        expect(map.get("x")).toBeUndefined();
        expect(map.has("x")).toBe(false);
        expect([...map.values()]).toEqual([]);
        expect(map.chunks).toHaveLength(CHUNKS);
        expect(map.chunks.every((chunk) => chunk === undefined)).toBe(true);
    });

    it("a méret csak az új azonosítóra nő, csak a meglévő törlésére csökken", () => {
        const one = ItemMap.empty<Entry>().with([entry("a"), entry("b")], []);
        expect(one.size).toBe(2);
        const two = one.with([entry("a", 7)], ["nincs-ilyen"]);
        expect(two.size).toBe(2);
        expect(two.get("a")).toEqual(entry("a", 7));
        const three = two.with([], ["b"]);
        expect(three.size).toBe(1);
        expect(three.has("b")).toBe(false);
    });

    it("ugyanabban a hívásban a felírás nyer a törlés felett", () => {
        const map = ItemMap.of([entry("a")]).with([entry("a", 2)], ["a"]);
        expect(map.get("a")).toEqual(entry("a", 2));
        expect(map.size).toBe(1);
    });

    it("változás nélkül UGYANAZ az objektum", () => {
        const map = ItemMap.of([entry("a")]);
        expect(map.with([], [])).toBe(map);
    });

    it("megosztás: egy apró változás csak a saját részét másolja, a többi rész ugyanaz az objektum", () => {
        const big = ItemMap.of(Array.from({length: 5000}, (_, index) => entry(hexId(index))));
        const touched = chunkOf(hexId(42));
        const next = big.with([entry(hexId(42), 1)], []);
        for (let index = 0; index < CHUNKS; index++) {
            if (index === touched) expect(next.chunks[index]).not.toBe(big.chunks[index]);
            else expect(next.chunks[index]).toBe(big.chunks[index]);
        }
        expect(big.get(hexId(42))).toEqual(entry(hexId(42)));
    });

    it("a kiürült rész undefined lesz: egyező tartalomnak egyező a szerkezete", () => {
        const built = ItemMap.of([entry("a"), entry("b")]).with([], ["a"]);
        expect(built).toStrictEqual(ItemMap.of([entry("b")]));
    });

    it("a szerkezeti összevetés LÁTJA a tartalmat (különben a tükör-tesztek némán zöldek volnának)", () => {
        expect(ItemMap.of([entry("a", 1)])).not.toStrictEqual(ItemMap.of([entry("a", 2)]));
        expect(ItemMap.of([entry("a")])).not.toStrictEqual(ItemMap.of([entry("b")]));
    });

    it("az of() ugyanazt adja, mint a lépésenkénti építés; a bejárás minden elemet egyszer ad", () => {
        const entries = Array.from({length: 1000}, (_, index) => entry(hexId(index), index));
        const stepwise = entries.reduce((map, item) => map.with([item], []), ItemMap.empty<Entry>());
        expect(stepwise).toStrictEqual(ItemMap.of(entries));
        expect([...stepwise.keys()].toSorted()).toEqual(entries.map((item) => item._id).toSorted());
        expect([...stepwise.values()]).toHaveLength(1000);
    });

    it("chunkOf: tartományon belüli, determinisztikus, és véletlen azonosítókra egyenletes", () => {
        const randomHexId = (): string =>
            Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
        for (let index = 0; index < 100; index++) {
            const id = randomHexId();
            expect(chunkOf(id)).toBe(chunkOf(id));
        }
        // Az `expect` a ciklusban drága (50 000 hívás a Pi-n ~7 s) - a számlálás ezért egyszerű kód.
        const counts = new Array<number>(CHUNKS).fill(0);
        let outOfRange = 0;
        for (let index = 0; index < 50_000; index++) {
            const chunk = chunkOf(randomHexId());
            if (!Number.isInteger(chunk) || chunk < 0 || chunk >= CHUNKS) outOfRange++;
            else counts[chunk] = (counts[chunk] ?? 0) + 1;
        }
        expect(outOfRange).toBe(0);
        /* 50 000 / 256 ≈ 195 elem részenként. Egyenletes eloszlásnál a szórás ~14, tehát a 100 és a
           300 közti sáv messze a véletlen ingadozáson túl van - ha ezen kívül esik, a hash rossz. */
        expect(Math.min(...counts)).toBeGreaterThan(100);
        expect(Math.max(...counts)).toBeLessThan(300);
    });
});
