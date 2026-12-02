import * as v from "valibot";
import {describe, expect, it} from "vitest";
import {quoteSection} from "../components/Quotes/quoteSection";
import {itemId, testCase} from "../test/sectionFixtures";
import {createMemoryStore} from "./memoryStore";
import type {LoadResult, StoreVersion} from "./store";
import {describeStoreContract} from "./storeContract";

const versionOf = <T>(result: LoadResult<T>): StoreVersion => {
    if (result.kind !== "loaded") throw new Error("A memória-tár betöltésének sikerülnie kell.");
    return result.version;
};

/* A MEMÓRIA-TÁR: a közös szerződés (storeContract.ts), és ami csak rá jellemző. */
describeStoreContract("memória", () => Promise.resolve(createMemoryStore()));

describe("a memória-tár sajátjai", () => {
    it("két külön tár verziói nem keverednek (a korszak modul-szinten egyedi)", async () => {
        const first = createMemoryStore();
        const second = createMemoryStore();
        const foreign = versionOf(await first.load(quoteSection));
        const change = {cursor: "c1", complete: false, put: [], remove: [], contentChanged: [], done: false};
        expect(await second.commit(quoteSection, foreign, change)).toStrictEqual({kind: "conflict"});
    });

    it("olvasáskor a szekció sémája szűr: egy azonos nevű, más sémájú leíró hangosan bukik", async () => {
        /* A tár egyetlen közös térképben tartja a szekciókat, tehát a típust a fordító itt nem
           láthatja - a séma a valódi ellenőrzés (l. memoryStore.ts). Egy névütközés így nem NÉMÁN
           ad rossz alakú tartalmat, hanem az olvasás elhasal. */
        const store = createMemoryStore();
        const version = versionOf(await store.load(testCase.section));
        await store.commit(testCase.section, version, {cursor: "c1", complete: false, contentChanged: [], remove: [], done: false,
            put: [{_id: itemId(1), order: 1, seq: 1, content: testCase.content(1), damage: undefined, confirmed: true}]});
        const impostor = {name: testCase.section.name, content: quoteSection.content};
        await expect(store.load(impostor)).rejects.toThrow(v.ValiError);
    });
});
