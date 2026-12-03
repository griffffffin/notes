import {describe, expect, it} from "vitest";
import {quoteSection} from "../components/Quotes/quoteSection";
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
        const first = createMemoryStore().section(quoteSection);
        const second = createMemoryStore().section(quoteSection);
        const foreign = versionOf(await first.load());
        const change = {cursor: "c1", complete: false, put: [], remove: [], contentChanged: [], done: false};
        expect(await second.commit(foreign, change)).toStrictEqual({kind: "conflict"});
    });
});
