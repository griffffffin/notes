import {afterEach, describe, expect, it, vi} from "vitest";
import {BROWSER_SALT_BYTES} from "../e2ee/localKeys";
import {loadBrowserSalt} from "./browserSalt";
import {deleteDatabase, openDatabase} from "./idb";

/* A BÖNGÉSZŐ-SÓ tesztjei - valódi böngészőkben (vitest.config.js, `browser` projekt): IndexedDB és
   Web Locks kell hozzájuk, és mindkettő motorfüggő. Minden teszt egyedi adatbázis- és zárnevet kap,
   és utána törli az adatbázisát. */

type Place = {database: string; lock: string};

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (let step = cleanup.pop(); step !== undefined; step = cleanup.pop()) await step();
});

function freshPlace(): Place {
    const id = crypto.randomUUID();
    const place = {database: `salt-test-${id}`, lock: `salt-test-${id}`};
    cleanup.push(() => deleteDatabase(place.database));
    return place;
}

async function saltAt(place: Place): Promise<Uint8Array<ArrayBuffer>> {
    const outcome = await loadBrowserSalt(place);
    if (outcome.kind !== "salt") throw new Error(`Nincs só: ${outcome.reason}`);
    return outcome.salt;
}

/* A só-adatbázis NYERS elérése a modul megkerülésével: egy tárolt érték elhelyezése vagy
   kiolvasása, ahogy egy sérülés vagy a lemezre író valaki hagyná. */
async function onDisk(place: Place, value?: unknown): Promise<unknown> {
    const opened = await openDatabase(place.database, {version: 1, stores: ["salt"]}, () => {});
    if (opened.kind !== "open") throw new Error(`A megnyitás nem sikerült: ${opened.reason}`);
    try {
        if (value !== undefined) await opened.connection.write([], [{op: "put", store: "salt", key: "browser", value}]);
        const read = await opened.connection.read([{op: "get", store: "salt", key: "browser"}]);
        if (read.kind !== "read") throw new Error(`Az olvasás nem sikerült: ${read.reason}`);
        return read.results[0];
    } finally {
        opened.connection.close();
    }
}

describe("a böngésző-só", () => {
    it("az első hívás 32 véletlen bájtot szül és eltárol, a következő ugyanazt adja vissza", async () => {
        const place = freshPlace();
        const first = await saltAt(place);
        expect(first).toHaveLength(BROWSER_SALT_BYTES);
        expect(first.some((byte) => byte !== 0)).toBe(true);
        expect(await saltAt(place)).toStrictEqual(first);
        expect(await onDisk(place)).toStrictEqual(first);
    });

    it("két böngésző (két külön só-adatbázis) két különböző sót kap", async () => {
        expect(await saltAt(freshPlace())).not.toStrictEqual(await saltAt(freshPlace()));
    });

    it("egyszerre nyíló lapok: mind UGYANAZT a sót kapják - a születés a zár alatt történik", async () => {
        const place = freshPlace();
        const salts = await Promise.all(Array.from({length: 5}, () => saltAt(place)));
        for (const salt of salts) expect(salt).toStrictEqual(salts[0]);
        expect(await onDisk(place)).toStrictEqual(salts[0]);
    });

    it("rossz alakú tárolt érték helyére új, érvényes só kerül, és onnantól az marad", async () => {
        for (const malformed of [new Uint8Array(BROWSER_SALT_BYTES - 1), new Uint8Array(BROWSER_SALT_BYTES + 1),
            new Uint8Array(BROWSER_SALT_BYTES).buffer, "a só", Array.from({length: BROWSER_SALT_BYTES}, () => 1)]) {
            const place = freshPlace();
            await onDisk(place, malformed);
            const replaced = await saltAt(place);
            expect(replaced).toHaveLength(BROWSER_SALT_BYTES);
            // A lemezen is a CSERE áll, valódi Uint8Array-ként - nem a rossz érték átalakítva.
            expect(await onDisk(place)).toStrictEqual(replaced);
            expect(await saltAt(place)).toStrictEqual(replaced);
        }
    });

    it("a születés strict tartósságot kér (az elvesztése nem pótolható), a meglévő só olvasása nem ír", async () => {
        const place = freshPlace();
        const spy = vi.spyOn(IDBDatabase.prototype, "transaction");
        try {
            await saltAt(place);
            const writes = () => spy.mock.calls.filter(([, mode]) => mode === "readwrite")
                .map(([, , options]) => options?.durability);
            expect(writes()).toStrictEqual(["strict"]);
            await saltAt(place);
            expect(writes()).toStrictEqual(["strict"]);
        } finally {
            spy.mockRestore();
        }
    });
});

describe("ha a környezet nem engedi", () => {
    it("a zár nem jön meg időben (egy másik lap tartja): unavailable, és nem ír", async () => {
        const place = freshPlace();
        let release = (): void => {};
        const held = new Promise<void>((resolve) => {
            release = resolve;
        });
        const granted = new Promise<void>((resolve) => {
            void navigator.locks.request(place.lock, () => {
                resolve();
                return held;
            });
        });
        await granted;
        try {
            expect(await loadBrowserSalt(place, 50)).toStrictEqual({kind: "unavailable", reason: "lock-timeout"});
        } finally {
            release();
        }
        expect(await onDisk(place)).toBeUndefined();
    });

    it("ha a só nem írható ki (tele a kvóta): unavailable - nem egy ki nem írt só, amit a következő betöltés már nem találna", async () => {
        const place = freshPlace();
        // A kiadáskor dobott kvóta-hiba utánzata (az idb.ts ezt is unavailable-nek adja, l. a tesztjét).
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await loadBrowserSalt(place)).toStrictEqual({kind: "unavailable", reason: "QuotaExceededError"});
        } finally {
            spy.mockRestore();
        }
        expect(await onDisk(place)).toBeUndefined();
    });

    it("az adatbázis újabb verziójú, mint amit a kód ismer: unavailable", async () => {
        const place = freshPlace();
        const newer = await openDatabase(place.database, {version: 2, stores: ["salt"]}, () => {});
        if (newer.kind !== "open") throw new Error("A megnyitás nem sikerült.");
        newer.connection.close();
        expect(await loadBrowserSalt(place)).toStrictEqual({kind: "unavailable", reason: "VersionError"});
    });
});
