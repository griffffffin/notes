import * as v from "valibot";
import {afterEach, describe, expect, it, vi} from "vitest";
import {deriveLocalKeys} from "../e2ee/localKeys";
import {itemId, quoteCase, testCase} from "../test/sectionFixtures";
import type {QuoteContent} from "../types/api";
import {deleteDatabase, openDatabase, type Connection} from "./idb";
import {createIndexedDbStore, LOCAL_SCHEMA, META_KEY, META_STORE, newToken, prepareDatabase, RECORD_STORE} from "./indexedDbStore";
import {chunkOf} from "./itemMap";
import {applyChange, emptyMirror, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {IntegrityFailure, LoadResult, LocalStore, StoreVersion} from "./store";
import {describeStoreContract} from "./storeContract";

/* AZ INDEXEDDB-TÁR tesztjei - valódi böngészőkben (vitest.config.js, `browser` projekt). Előbb a közös
   szerződés (storeContract.ts, ugyanaz, mint a memória-táré), aztán ami csak a lemezes tárra jellemző:
   mi látszik a lemezen, mit kezd a sérült rekordokkal, és hogyan ír (E2EE.md 6.6 F3b-2, „C+").

   A lemezt a tár megkerülésével, egy külön kapcsolaton NYERSEN is olvassuk és írjuk: így látszik, mi
   áll ott valójában, és így állítható elő az, amit egy sérülés, egy áramszünet vagy a lemezre író
   valaki hagyna. A kulcsok rögzítettek (a localKeys.ts arany vektorainak bemenetei). */

const sequence = (from: number): Uint8Array<ArrayBuffer> => Uint8Array.from({length: 32}, (_, index) => from + index);
const keys = deriveLocalKeys(sequence(0), sequence(64));
/* Egy cserélt eszköz-titok kulcsai (ugyanaz a mesterkulcs, másik titok). */
const replacedKeys = deriveLocalKeys(sequence(0), sequence(128));
const EVERYTHING = IDBKeyRange.lowerBound(-Infinity);

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (let step = cleanup.pop(); step !== undefined; step = cleanup.pop()) await step();
});

async function connect(name: string): Promise<Connection> {
    const outcome = await openDatabase(name, LOCAL_SCHEMA, () => {});
    if (outcome.kind !== "open") throw new Error(`A megnyitás nem sikerült: ${outcome.reason}`);
    cleanup.push(() => outcome.connection.close());
    return outcome.connection;
}

/* Egy még nem létező adatbázis neve; a teszt végén törlődik. */
function newDatabaseName(): string {
    const name = `store-test-${crypto.randomUUID()}`;
    cleanup.push(() => deleteDatabase(name));
    return name;
}

/* Egy friss helyi adatbázis a meta-rekorddal - ahogy a nyitó hagyja (openLocalStore.ts). */
async function freshDatabase(): Promise<string> {
    const name = newDatabaseName();
    const connection = await connect(name);
    const prepared = await prepareDatabase(connection, "test");
    if (prepared.kind !== "ready") throw new Error(`Az előkészítés nem sikerült: ${prepared.reason}`);
    connection.close();
    return name;
}

/* Egy tár-példány az adatbázison. Két példány ugyanazon = két lap (vagy egy újratöltés). */
async function storeOn(name: string): Promise<LocalStore> {
    const {headKey, itemKey, sectionTagKey} = await keys;
    return createIndexedDbStore(await connect(name), {headKey, itemKey, sectionTagKey}, "test");
}

describeStoreContract("IndexedDB", async () => storeOn(await freshDatabase()));

/* ------------------------------------------------------------------------------------------------ */

type Raw = {readonly key: unknown; readonly value: unknown};

/* Az adatbázis egy tárolójának minden rekordja, nyersen. */
async function rawRecords(name: string, store = RECORD_STORE): Promise<Raw[]> {
    const connection = await connect(name);
    const outcome = await connection.read([
        {op: "getAllKeys", store, range: EVERYTHING},
        {op: "getAll", store, range: EVERYTHING},
    ]);
    connection.close();
    if (outcome.kind !== "read") throw new Error("Az olvasás nem sikerült.");
    const [keyList, valueList] = outcome.results;
    if (!Array.isArray(keyList) || !Array.isArray(valueList)) throw new Error("Nem tömb jött.");
    return keyList.map((key: unknown, index) => ({key, value: valueList[index]}));
}

const kindOf = (key: unknown): unknown => (Array.isArray(key) ? key[1] : undefined);
const recordsOf = async (name: string, kind: string): Promise<Raw[]> =>
    (await rawRecords(name)).filter(({key}) => kindOf(key) === kind);

async function rawWrite(name: string, ops: Parameters<Connection["write"]>[1]): Promise<void> {
    const connection = await connect(name);
    const outcome = await connection.write([], ops);
    connection.close();
    if (outcome.kind !== "committed") throw new Error("A nyers írás nem sikerült.");
}

const validKey = (key: unknown): IDBValidKey => {
    if (!Array.isArray(key)) throw new Error("A rekord kulcsa nem tömb.");
    const parts: unknown[] = key;
    return parts.map((part) => {
        if (typeof part !== "string" && typeof part !== "number") throw new Error("Váratlan kulcs-elem.");
        return part;
    });
};

/* Egy titkosított rekord egy bájtjának átírása - ahogy egy lemezhiba vagy egy beavatkozás hagyná. */
function flipped(value: unknown): unknown {
    if (typeof value !== "object" || value === null || !("data" in value) || !(value.data instanceof ArrayBuffer))
        throw new Error("Nem titkosított rekord.");
    const bytes = new Uint8Array(value.data.slice(0));
    bytes[0] = (bytes[0] ?? 0) ^ 0xff;
    return {...value, data: bytes.buffer};
}

/* Egy rekord titkosítása a tár formátuma szerint (indexedDbStore.ts fejkommentje), a teszt rögzített
   kulcsaival: azt utánozza, amit csak a mi kódunk írhatna - például egy jövőbeli hibája. */
const encoder = new TextEncoder();
async function sealLike(label: string, version: string, payload: unknown): Promise<{version: string; iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer}> {
    const {itemKey} = await keys;
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({name: "AES-GCM", iv,
        additionalData: encoder.encode(`notes-local|v1|${quoteCase.section.name}|${label}|${version}`)}, itemKey,
    encoder.encode(JSON.stringify(payload)));
    return {version, iv, data};
}

const versionOfRecord = (value: unknown): string => {
    if (typeof value !== "object" || value === null || !("version" in value) || typeof value.version !== "string")
        throw new Error("Nincs verzió.");
    return value.version;
};

/* ------------------------------------------------------------------------------------------------ */

const committed = (result: Awaited<ReturnType<LocalStore["commit"]>>): StoreVersion => {
    if (result.kind !== "committed") throw new Error(`A commitnak sikerülnie kellett volna: ${result.kind}`);
    return result.version;
};
function loaded<T>(result: LoadResult<T>): Extract<LoadResult<T>, {kind: "loaded"}> {
    if (result.kind !== "loaded") throw new Error(`A betöltésnek sikerülnie kellett volna: ${result.reason}`);
    return result;
}
const failuresOf = <T>(result: LoadResult<T>): readonly IntegrityFailure[] => {
    const {integrity} = loaded(result);
    return integrity.kind === "repaired" ? integrity.failures : [];
};

const section = quoteCase.section;
const item = (n: number, seq: number, overrides: Partial<MirrorItem<QuoteContent>> = {}): MirrorItem<QuoteContent> =>
    ({_id: itemId(n), order: n, seq, content: quoteCase.content(n), damage: undefined, confirmed: true, ...overrides});
/* Alapból teljes tükörre írt, záró lap (`done` = `complete`); a több lapos futás lapjai `done: false`-t kapnak. */
const changeOf = <T>(cursor: string, put: MirrorItem<T>[], remove: string[] = [], complete = true, done = complete): Change<T> =>
    ({cursor, complete, put, remove, contentChanged: put.map(({_id}) => _id), done});
const ids = (mirror: Mirror<unknown>): string[] => [...mirror.items.keys()].sort();

/* Egy adatbázis, benne egy teljes, `count` elemes idézet-szekció. */
async function filled(count: number): Promise<{name: string; mirror: Mirror<unknown>}> {
    const name = await freshDatabase();
    const store = await storeOn(name);
    const change = changeOf("c1", Array.from({length: count}, (_, index) => item(index + 1, index + 1)));
    committed(await store.commit(section, loaded(await store.load(section)).version, change));
    return {name, mirror: applyChange(emptyMirror(), change)};
}

/* Egy új példány (egy újratöltött lap) betöltése - mindig a lemezről. */
async function loadFresh(name: string): Promise<LoadResult<QuoteContent>> {
    return (await storeOn(name)).load(section);
}

/* ------------------------------------------------------------------------------------------------ */

describe("mi látszik a lemezen", () => {
    it("sem a szekció neve, sem a tartalom, sem az elemek azonosítója nem olvasható; nyíltan csak token, verzió, IV", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        committed(await store.commit(section, loaded(await store.load(section)).version,
            changeOf("c1", [item(1, 1), item(2, 2, {content: quoteCase.big(2)})])));
        const other = testCase.section;
        committed(await store.commit(other, loaded(await store.load(other)).version,
            changeOf("t1", [{_id: itemId(3), order: 3, seq: 3, content: testCase.content(3), damage: undefined, confirmed: true}])));

        const records = await rawRecords(name);
        const visible = JSON.stringify(records.map(({key}) => key));
        for (const secret of [section.name, other.name, itemId(1), itemId(3)]) expect(visible).not.toContain(secret);
        const text = new TextDecoder();
        for (const {key, value} of records) {
            if (typeof value !== "object" || value === null || !("data" in value) || !(value.data instanceof ArrayBuffer))
                throw new Error("Minden rekord titkosított kell legyen.");
            expect(Object.keys(value).sort()).toStrictEqual(kindOf(key) === "head" ? ["data", "iv", "token"] : ["data", "iv", "version"]);
            const bytes = text.decode(value.data);
            for (const secret of ["idézet", "Szerző", "Bejegyzés", "árvíztűrő", itemId(1)]) expect(bytes).not.toContain(secret);
        }
        // A két szekció két külön címke alatt áll.
        expect(new Set(records.map(({key}) => (Array.isArray(key) ? key[0] : undefined))).size).toBe(2);
    });
});

describe("sérült rekord: csak az esik ki, a többi megmarad, és a lemez rendbe jön", () => {
    it("egy rész egy bájtja megváltozik: annak az elemei kiesnek, a többi megmarad; kurzor nélkül, nem teljesként", async () => {
        const {name, mirror} = await filled(60);
        const [victim] = await recordsOf(name, "chunk");
        if (victim === undefined) throw new Error("Nincs rész.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(victim.key), value: flipped(victim.value)}]);
        const lostChunk = validKey(victim.key);
        const survivors = ids(mirror).filter((id) => Array.isArray(lostChunk) && chunkOf(id) !== lostChunk[2]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "chunk", problem: "gcm"}]);
        const {mirror: repaired} = loaded(result);
        expect(repaired.cursor).toBeNull();
        expect(repaired.complete).toBe(false);
        expect(ids(repaired)).toStrictEqual(survivors);
        // A megmaradt elemek változatlanok.
        for (const id of survivors) expect(repaired.items.get(id)).toStrictEqual(mirror.items.get(id));

        // A lemez rendbe jött: egy következő betöltés már ép, és ugyanezt adja.
        const again = await loadFresh(name);
        expect(loaded(again).integrity).toStrictEqual({kind: "intact"});
        expect(loaded(again).mirror).toStrictEqual(repaired);
    });

    it("két rész felcserélése: mindkettő kiesik - a fej más verziót vár az adott helyen", async () => {
        const {name} = await filled(60);
        const [first, second] = await recordsOf(name, "chunk");
        if (first === undefined || second === undefined) throw new Error("Kevés rész.");
        await rawWrite(name, [
            {op: "put", store: RECORD_STORE, key: validKey(first.key), value: second.value},
            {op: "put", store: RECORD_STORE, key: validKey(second.key), value: first.value},
        ]);
        expect(failuresOf(await loadFresh(name))).toStrictEqual([{record: "chunk", problem: "version"}, {record: "chunk", problem: "version"}]);
    });

    it("két rész felcserélése a FEJ nélkül is kiderül: az AAD a rekordot a helyéhez köti (GCM)", async () => {
        const {name} = await filled(60);
        const [first, second] = await recordsOf(name, "chunk");
        const [head] = await recordsOf(name, "head");
        if (first === undefined || second === undefined || head === undefined) throw new Error("Kevés rekord.");
        await rawWrite(name, [
            {op: "put", store: RECORD_STORE, key: validKey(first.key), value: second.value},
            {op: "put", store: RECORD_STORE, key: validKey(second.key), value: first.value},
            {op: "delete", store: RECORD_STORE, key: validKey(head.key)},
        ]);
        expect(failuresOf(await loadFresh(name))).toStrictEqual([
            {record: "head", problem: "missing"}, {record: "chunk", problem: "gcm"}, {record: "chunk", problem: "gcm"}]);
    });

    it("egy rész hiányzik, pedig a fej szerint ott kellene lennie: jelentve, a többi megmarad, és teljes újraszinkron jön", async () => {
        const {name, mirror} = await filled(60);
        const [victim] = await recordsOf(name, "chunk");
        if (victim === undefined || !Array.isArray(victim.key)) throw new Error("Nincs rész.");
        const lost: unknown = victim.key[2];
        await rawWrite(name, [{op: "delete", store: RECORD_STORE, key: validKey(victim.key)}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "chunk", problem: "missing"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual(ids(mirror).filter((id) => chunkOf(id) !== lost));
        // Csendes hiány helyett: kurzor nélkül, nem teljes - a szinkron mindent újra hoz.
        expect(loaded(result).mirror.cursor).toBeNull();
    });

    it("egy rész régi változata (visszagörgetés): kiesik", async () => {
        const {name} = await filled(60);
        const store = await storeOn(name);
        const {version} = loaded(await store.load(section));
        const before = await recordsOf(name, "chunk");
        const target = item(1, 500, {content: quoteCase.content(501)});
        committed(await store.commit(section, version, changeOf("c2", [target])));
        const old = before.find(({key}) => Array.isArray(key) && key[2] === chunkOf(itemId(1)));
        if (old === undefined) throw new Error("Nincs régi rész.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(old.key), value: old.value}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "chunk", problem: "version"}]);
        expect(loaded(result).mirror.items.has(itemId(1))).toBe(false);
    });

    it("a fej sérült: minden hitelesen visszafejthető rész megmarad, kurzor nélkül", async () => {
        const {name, mirror} = await filled(60);
        const [head] = await recordsOf(name, "head");
        if (head === undefined) throw new Error("Nincs fej.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(head.key), value: flipped(head.value)}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "head", problem: "gcm"}]);
        expect(loaded(result).mirror).toStrictEqual({...mirror, cursor: null, complete: false});
        expect(loaded(await loadFresh(name)).integrity).toStrictEqual({kind: "intact"});
    });

    it("a fej alakja rossz (nincs tokenje): a javítás akkor is lefut", async () => {
        const {name, mirror} = await filled(20);
        const [head] = await recordsOf(name, "head");
        if (head === undefined) throw new Error("Nincs fej.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(head.key), value: {token: 1}}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "head", problem: "malformed"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual(ids(mirror));
        expect(loaded(await loadFresh(name)).integrity).toStrictEqual({kind: "intact"});
    });

    it("egy nagy elem rekordja sérült: csak az az elem esik ki", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        committed(await store.commit(section, loaded(await store.load(section)).version,
            changeOf("c1", [item(1, 1, {content: quoteCase.big(1)}), item(2, 2), item(3, 3)])));
        const [large] = await recordsOf(name, "large");
        if (large === undefined) throw new Error("Nincs nagy rekord.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(large.key), value: flipped(large.value)}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "large", problem: "gcm"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(2), itemId(3)]);
    });

    it("egy nagy elem tartalma hitelesen visszafejthető, de nem illik a sémára: a nagy rekord hibája, csak az az elem esik ki", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        committed(await store.commit(section, loaded(await store.load(section)).version,
            changeOf("c1", [item(1, 1, {content: quoteCase.big(1)}), item(2, 2)])));
        const [large] = await recordsOf(name, "large");
        if (large === undefined) throw new Error("Nincs nagy rekord.");
        if (!Array.isArray(large.key)) throw new Error("A rekord kulcsa nem tömb.");
        const parts: unknown[] = large.key;
        const ref = String(parts[2]);
        // A mi kódunk írhatta volna (a teszt kulcsaival, a rekord helyéhez és verziójához kötve), de rossz alakban.
        const forged = await sealLike(`large-${ref}`, versionOfRecord(large.value), {quote: 5, fontSize: "nagy"});
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(large.key), value: forged}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "large", problem: "schema"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(2)]);
    });

    it("árva nagy rekord és ismeretlen kulcsú rekord: jelentve és kitakarítva", async () => {
        const {name} = await filled(10);
        const [head] = await recordsOf(name, "head");
        if (head === undefined || !Array.isArray(head.key)) throw new Error("Nincs fej.");
        const tag: unknown = head.key[0];
        if (typeof tag !== "string") throw new Error("Rossz címke.");
        await rawWrite(name, [
            {op: "put", store: RECORD_STORE, key: [tag, "large", newToken()], value: {version: newToken(), iv: new Uint8Array(12), data: new ArrayBuffer(32)}},
            {op: "put", store: RECORD_STORE, key: [tag, "ismeretlen", 1], value: {}},
        ]);

        expect(failuresOf(await loadFresh(name))).toStrictEqual([{record: "unknown", problem: "malformed"}, {record: "large", problem: "orphan"}]);
        expect(await recordsOf(name, "large")).toStrictEqual([]);
        expect(await recordsOf(name, "ismeretlen")).toStrictEqual([]);
    });

    it("egy gyűjtő-rekord sérült egy félbeszakadt körben: a többi lap megmarad", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        let version = loaded(await store.load(section)).version;
        version = committed(await store.commit(section, version, changeOf("p1", [item(1, 1), item(2, 2)], [], false)));
        committed(await store.commit(section, version, changeOf("p2", [item(3, 3)], [], false)));
        const [first] = await recordsOf(name, "stage");
        if (first === undefined) throw new Error("Nincs gyűjtő-rekord.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(first.key), value: flipped(first.value)}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "stage", problem: "gcm"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(3)]);
    });

    it("egy rész a saját részén KÍVÜLI elemet hordoz (a mi kódunk hibája lenne): a rész kiesik", async () => {
        const {name} = await filled(60);
        const [target] = await recordsOf(name, "chunk");
        if (target === undefined || !Array.isArray(target.key)) throw new Error("Nincs rész.");
        const index: unknown = target.key[2];
        const stranger = Array.from({length: 5000}, (_, n) => n + 1000).find((n) => chunkOf(itemId(n)) !== index);
        if (stranger === undefined || typeof index !== "number") throw new Error("Nincs idegen elem.");
        const forged = await sealLike(`chunk-${index}`, versionOfRecord(target.value),
            [{_id: itemId(stranger), order: 1, seq: 1, confirmed: true, content: quoteCase.content(1)}]);
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(target.key), value: forged}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "chunk", problem: "schema"}]);
        expect(loaded(result).mirror.items.has(itemId(stranger))).toBe(false);
    });

    it("egy korábbi app-verzió más alakú tartalmat írt: csak az az elem esik ki (séma), a többi megmarad", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        // Ugyanaz a szekció (név), de a tartalmat egy korábbi, más sémájú verzió írta.
        const older = {name: section.name, content: v.unknown()};
        const change = changeOf<unknown>("c1", [{...item(1, 1), content: {quote: 5}}, item(2, 2), item(3, 3)]);
        committed(await store.commit(older, loaded(await store.load(older)).version, change));

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "chunk", problem: "schema"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(2), itemId(3)]);
    });

    it("egy előző kör gyűjtő-rekordja visszacsempészve: kiesik - a fej másik verziót vár", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        let version = committed(await store.commit(section, loaded(await store.load(section)).version,
            changeOf("p1", [item(1, 1)], [], false)));
        const [oldStage] = await recordsOf(name, "stage");
        if (oldStage === undefined) throw new Error("Nincs gyűjtő-rekord.");
        version = committed(await store.commit(section, version, changeOf("done", [item(2, 2)])));
        committed(await store.commit(section, version, changeOf("r1", [item(3, 3)], [], false)));
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(oldStage.key), value: oldStage.value}]);

        expect(failuresOf(await loadFresh(name))).toStrictEqual([{record: "stage", problem: "version"}]);
    });

    it("egy gyűjtő-rekord nagy-elem HIVATKOZÁST hordoz (a mi kódunk ott mindig a tartalmat írja): kiesik", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        let version = committed(await store.commit(section, loaded(await store.load(section)).version,
            changeOf("c1", [item(1, 1, {content: quoteCase.big(1)})])));
        version = committed(await store.commit(section, version, changeOf("r1", [item(2, 2)], [], false)));
        const [large] = await recordsOf(name, "large");
        const [stage] = await recordsOf(name, "stage");
        if (large === undefined || stage === undefined || !Array.isArray(large.key)) throw new Error("Hiányzó rekord.");
        const ref: unknown = large.key[2];
        if (typeof ref !== "string") throw new Error("Rossz hivatkozás.");
        // Egy LÉTEZŐ nagy rekordra mutat: ha a tár elfogadná, a tartalom onnan jönne, hiba nélkül.
        const forged = await sealLike("stage-0", versionOfRecord(stage.value), {cursor: "r1", complete: false, remove: [],
            put: [{_id: itemId(2), order: 2, seq: 2, confirmed: true, large: [ref, versionOfRecord(large.value)]}]});
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(stage.key), value: forged}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "stage", problem: "schema"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(1)]);
    });

    it("árva gyűjtő-rekord (a fej listáján túl): jelentve és kitakarítva", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        committed(await store.commit(section, loaded(await store.load(section)).version, changeOf("p1", [item(1, 1)], [], false)));
        const [stage] = await recordsOf(name, "stage");
        if (stage === undefined || !Array.isArray(stage.key)) throw new Error("Nincs gyűjtő-rekord.");
        const tag: unknown = stage.key[0];
        if (typeof tag !== "string") throw new Error("Rossz címke.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: [tag, "stage", 1], value: stage.value}]);

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "stage", problem: "orphan"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(1)]);
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
    });

    it("két lap egyszerre tölti be ugyanazt a sérült szekciót: mindkettő betölt, ugyanazzal a tükörrel", async () => {
        const {name} = await filled(60);
        const [victim] = await recordsOf(name, "chunk");
        if (victim === undefined) throw new Error("Nincs rész.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(victim.key), value: flipped(victim.value)}]);

        const [one, two] = await Promise.all([loadFresh(name), loadFresh(name)]);
        expect(ids(loaded(one).mirror)).toStrictEqual(ids(loaded(two).mirror));
        expect(loaded(await loadFresh(name)).integrity).toStrictEqual({kind: "intact"});
    });

    it("hiányzó meta-rekord: unavailable - a tár nem ismeri a korszakát", async () => {
        const {name} = await filled(5);
        await rawWrite(name, [{op: "delete", store: META_STORE, key: META_KEY}]);
        expect(await loadFresh(name)).toStrictEqual({kind: "unavailable", reason: "meta-missing"});
    });

    it("rossz alakú meta-rekord: unavailable, és a rekordokhoz sem nyúl", async () => {
        const {name} = await filled(5);
        const before = await rawRecords(name);
        await rawWrite(name, [{op: "put", store: META_STORE, key: META_KEY, value: {token: 7}}]);
        expect(await loadFresh(name)).toStrictEqual({kind: "unavailable", reason: "meta-malformed"});
        expect(await rawRecords(name)).toStrictEqual(before);
    });
});

/* A meta-rekord egy mezője, nyersen. */
const metaOf = async (name: string): Promise<unknown> => (await rawRecords(name, META_STORE))[0]?.value;
const epochOf = (meta: unknown): unknown => (typeof meta === "object" && meta !== null && "token" in meta ? meta.token : undefined);

describe("a nyitáskori előkészítés (prepareDatabase)", () => {
    const EPOCH = expect.stringMatching(/^[0-9a-f]{32}$/);

    it("új adatbázis: meta-rekord születik a mi ujjlenyomatunkkal (reset: missing)", async () => {
        const name = newDatabaseName();
        expect(await prepareDatabase(await connect(name), "test")).toStrictEqual({kind: "ready", reset: "missing"});
        expect(await metaOf(name)).toStrictEqual({token: EPOCH, fingerprint: "test"});
    });

    it("a saját meta-rekordunk: semmi nem törlődik, a korszak marad (reset: undefined)", async () => {
        const {name, mirror} = await filled(5);
        const before = await metaOf(name);
        expect(await prepareDatabase(await connect(name), "test")).toStrictEqual({kind: "ready", reset: undefined});
        expect(await metaOf(name)).toStrictEqual(before);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(mirror);
    });

    it("más kulcsok meta-rekordja (cserélt eszköz-titok): minden rekord törlődik, új korszak indul (reset: replaced)", async () => {
        const {name} = await filled(5);
        const before = epochOf(await metaOf(name));
        expect(await prepareDatabase(await connect(name), "other")).toStrictEqual({kind: "ready", reset: "replaced"});
        expect(await rawRecords(name)).toStrictEqual([]);
        expect(await metaOf(name)).toStrictEqual({token: EPOCH, fingerprint: "other"});
        expect(epochOf(await metaOf(name))).not.toBe(before);
    });

    it("hiányzó meta-rekord, de ott álló rekordok: azok is törlődnek (reset: missing)", async () => {
        const {name} = await filled(5);
        await rawWrite(name, [{op: "delete", store: META_STORE, key: META_KEY}]);
        expect(await prepareDatabase(await connect(name), "test")).toStrictEqual({kind: "ready", reset: "missing"});
        expect(await rawRecords(name)).toStrictEqual([]);
    });

    it("rossz alakú meta-rekord: minden törlődik, és ép meta-rekord születik (reset: malformed)", async () => {
        const {name} = await filled(5);
        await rawWrite(name, [{op: "put", store: META_STORE, key: META_KEY, value: {token: 7}}]);
        expect(await prepareDatabase(await connect(name), "test")).toStrictEqual({kind: "ready", reset: "malformed"});
        expect(await rawRecords(name)).toStrictEqual([]);
        expect(await metaOf(name)).toStrictEqual({token: EPOCH, fingerprint: "test"});
    });

    it("két lap egyszerre nyit egy új adatbázist: csak az egyik töröl, a másik a kész meta-rekordot találja", async () => {
        const name = newDatabaseName();
        const one = await connect(name);
        const two = await connect(name);
        const outcomes = await Promise.all([prepareDatabase(one, "test"), prepareDatabase(two, "test")]);
        expect(outcomes).toHaveLength(2);
        expect(outcomes).toContainEqual({kind: "ready", reset: "missing"});
        expect(outcomes).toContainEqual({kind: "ready", reset: undefined});
    });

    it("két lap egyszerre nyit új kulcsokkal egy régi adatbázist: egyszer törlődik, és a második a kész tárat kapja", async () => {
        const {name} = await filled(5);
        const one = await connect(name);
        const two = await connect(name);
        const outcomes = await Promise.all([prepareDatabase(one, "other"), prepareDatabase(two, "other")]);
        expect(outcomes).toContainEqual({kind: "ready", reset: "replaced"});
        expect(outcomes).toContainEqual({kind: "ready", reset: undefined});
    });

    it("ha a törlés nem írható (tele a kvóta): unavailable, és a régi tartalom marad", async () => {
        const {name} = await filled(5);
        const before = await rawRecords(name);
        const connection = await connect(name);
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await prepareDatabase(connection, "other")).toStrictEqual({kind: "unavailable", reason: "QuotaExceededError"});
        } finally {
            spy.mockRestore();
        }
        expect(await rawRecords(name)).toStrictEqual(before);
        expect(await metaOf(name)).toStrictEqual({token: EPOCH, fingerprint: "test"});
    });

    it("bezárt kapcsolaton: unavailable", async () => {
        const connection = await connect(newDatabaseName());
        connection.close();
        expect(await prepareDatabase(connection, "test")).toStrictEqual({kind: "unavailable", reason: "InvalidStateError"});
    });
});

describe("cserélt kulcsok: egy másik lap már az új eszköz-titokkal nyitott", () => {
    it("a régi kulcsú tár nem olvas, nem ír és nem töröl; az új kulcsú tár tartalma ép marad", async () => {
        const {name} = await filled(5);
        const old = await storeOn(name);
        const {version} = loaded(await old.load(section));

        const connection = await connect(name);
        expect(await prepareDatabase(connection, "other")).toStrictEqual({kind: "ready", reset: "replaced"});
        const {headKey, itemKey, sectionTagKey} = await replacedKeys;
        const current = createIndexedDbStore(connection, {headKey, itemKey, sectionTagKey}, "other");
        committed(await current.commit(section, loaded(await current.load(section)).version, changeOf("n1", [item(9, 9)])));

        /* A régi kulcsokkal az új rekordok sérültnek látszanának, és a „javításuk" törölné őket - ehelyett
           a régi tár félreáll. */
        expect(await old.load(section)).toStrictEqual({kind: "unavailable", reason: "meta-replaced"});
        expect(await old.commit(section, version, changeOf("o1", [item(1, 99)]))).toStrictEqual({kind: "conflict"});
        expect(await old.clearAll()).toStrictEqual({kind: "unavailable", reason: "meta-replaced"});
        expect(ids(loaded(await current.load(section)).mirror)).toStrictEqual([itemId(9)]);
        expect(await metaOf(name)).toMatchObject({fingerprint: "other"});
    });

    it("a régi kulcsú tár törlése közben nyit egy új kulcsú lap: a törlés nem írja vissza a régi ujjlenyomatot", async () => {
        const {name} = await filled(5);
        /* A tár kapcsolata, amelyen a teszt a meta-rekord olvasása UTÁN, a törlő írás ELŐTT egyszer
           közbeszúr: egy másik lap épp ekkor nyitja meg az adatbázist az új kulcsokkal. */
        const base = await connect(name);
        let interleave: (() => Promise<void>) | undefined = async () => {
            expect(await prepareDatabase(await connect(name), "other")).toStrictEqual({kind: "ready", reset: "replaced"});
        };
        const connection: Connection = {
            ...base,
            read: async (requests) => {
                const result = await base.read(requests);
                const step = interleave;
                interleave = undefined;
                await step?.();
                return result;
            },
        };
        const {headKey, itemKey, sectionTagKey} = await keys;
        const old = createIndexedDbStore(connection, {headKey, itemKey, sectionTagKey}, "test");

        /* A régi tár a saját korszakát látta, de az írása feltételes: a korszak közben megváltozott,
           újraolvas, és már a más kulcsok meta-rekordját találja. */
        expect(await old.clearAll()).toStrictEqual({kind: "unavailable", reason: "meta-replaced"});
        expect(await metaOf(name)).toMatchObject({fingerprint: "other"});
    });
});

describe("áramszünet: egy teljes, régebbi pillanatkép", () => {
    /* A `relaxed` tartósság (idb.ts) mellett egy áramszünet a legutóbbi tranzakciókat egészben viheti
       el. Ami marad, az egy korábbi, teljes állapot - ennek hibátlanul kell betöltődnie, a SAJÁT
       kurzorával, hogy a következő szinkron onnan pótoljon. */
    const snapshotOf = async (name: string): Promise<Raw[]> => rawRecords(name);
    const restore = async (name: string, snapshot: Raw[]): Promise<void> =>
        rawWrite(name, [{op: "clear", store: RECORD_STORE},
            ...snapshot.map(({key, value}) => ({op: "put" as const, store: RECORD_STORE, key: validKey(key), value}))]);

    it("teljes tükör: az utolsó írás előtti állapot ép, a régi kurzorral", async () => {
        const {name, mirror} = await filled(40);
        const snapshot = await snapshotOf(name);
        const store = await storeOn(name);
        committed(await store.commit(section, loaded(await store.load(section)).version, changeOf("c2", [item(1, 99)], [itemId(2)])));
        await restore(name, snapshot);

        const result = await loadFresh(name);
        expect(loaded(result).integrity).toStrictEqual({kind: "intact"});
        expect(loaded(result).mirror).toStrictEqual(mirror);
    });

    it("félbeszakadt kör közben: a korábbi gyűjtő-állapot ép, a régi kurzorral", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        const first = changeOf("p1", [item(1, 1), item(2, 2)], [], false);
        const version = committed(await store.commit(section, loaded(await store.load(section)).version, first));
        const snapshot = await snapshotOf(name);
        committed(await store.commit(section, version, changeOf("p2", [item(3, 3)], [], false)));
        await restore(name, snapshot);

        const result = await loadFresh(name);
        expect(loaded(result).integrity).toStrictEqual({kind: "intact"});
        expect(loaded(result).mirror).toStrictEqual(applyChange(emptyMirror(), first));
    });

    it("egy több lapos delta közben (teljes tükrön): a korábbi állapot ép, a régi kurzorral és teljesként", async () => {
        const {name, mirror} = await filled(40);
        const store = await storeOn(name);
        const first = changeOf("d1", [item(1, 101), item(2, 102)], [itemId(3)], true, false);
        const version = committed(await store.commit(section, loaded(await store.load(section)).version, first));
        const snapshot = await snapshotOf(name);
        committed(await store.commit(section, version, changeOf("d2", [item(4, 104)], [], true, false)));
        await restore(name, snapshot);

        const result = await loadFresh(name);
        expect(loaded(result).integrity).toStrictEqual({kind: "intact"});
        expect(loaded(result).mirror).toStrictEqual(applyChange(mirror, first));
    });
});

describe("hogyan ír", () => {
    const putsDuring = async (work: () => Promise<unknown>): Promise<unknown[]> => {
        const spy = vi.spyOn(IDBObjectStore.prototype, "put");
        try {
            await work();
            return spy.mock.calls.map(([, key]) => key);
        } finally {
            spy.mockRestore();
        }
    };

    it("nem teljes tükörbe a lapok gyűjtő-rekordba kerülnek (rész nem íródik), a záró lap után nem marad gyűjtő-rekord", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        let version = loaded(await store.load(section)).version;
        const pages = [changeOf("p1", Array.from({length: 30}, (_, index) => item(index + 1, index + 1)), [], false),
            changeOf("p2", [item(31, 31)], [itemId(5)], false)];
        let expected = emptyMirror<unknown>();
        for (const page of pages) {
            version = committed(await store.commit(section, version, page));
            expected = applyChange(expected, page);
        }
        expect(await recordsOf(name, "chunk")).toStrictEqual([]);
        expect(await recordsOf(name, "stage")).toHaveLength(2);

        // Újratöltés (új példány): a kör a gyűjtő-rekordokból folytatható.
        const reloaded = await storeOn(name);
        const resumed = loaded(await reloaded.load(section));
        expect(resumed.mirror).toStrictEqual(expected);
        const closing = changeOf("done", [item(32, 32)]);
        committed(await reloaded.commit(section, resumed.version, closing));
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
        expect((await recordsOf(name, "chunk")).length).toBeGreaterThan(0);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(applyChange(expected, closing));
    });

    it("teljes tükrön a több lapos delta nem záró lapjai csak gyűjtő-rekordot írnak; a záró lap egyszer építi a részeket", async () => {
        const {name, mirror} = await filled(600);
        const store = await storeOn(name);
        let version = loaded(await store.load(section)).version;
        const chunksBefore = await recordsOf(name, "chunk");
        // Két nem záró lap, ami SOK részt érint (mindegyik 300 elemet módosít) - ma ez laponként szinte minden részt újraírna.
        const pages = [0, 1].map((page) => changeOf(`d${page + 1}`,
            Array.from({length: 300}, (_, index) => item(page * 300 + index + 1, 1000 + page * 300 + index, {content: quoteCase.content(5000 + index)})),
            [], true, false));
        let expected = mirror;
        const puts: unknown[] = [];
        for (const page of pages) {
            puts.push(...await putsDuring(async () => {
                version = committed(await store.commit(section, version, page));
            }));
            expected = applyChange(expected, page);
        }
        expect(puts.map(kindOf)).toStrictEqual(["head", "head"]);
        expect((await recordsOf(name, "stage")).map(({key}) => key)).toHaveLength(2);
        expect(await recordsOf(name, "chunk")).toStrictEqual(chunksBefore);

        // Újratöltés a futás közepén: a teljes tükörre a gyűjtő-rekordok visszajátszódnak.
        const reloaded = await storeOn(name);
        const resumed = loaded(await reloaded.load(section));
        expect(resumed.integrity).toStrictEqual({kind: "intact"});
        expect(resumed.mirror).toStrictEqual(expected);

        /* A záró lap (egy új elemmel) a futás által érintett összes részt egyszer építi fel. (Törlés nincs
           benne: egy rész, amelyből az utolsó eleme is kikerül, nem íródik, hanem törlődik.) */
        const closing = changeOf("d3", [item(601, 2000)]);
        const closingPuts = await putsDuring(() => reloaded.commit(section, resumed.version, closing));
        const touched = new Set([...pages.flatMap((page) => page.put.map(({_id}) => chunkOf(_id))), chunkOf(itemId(601))]);
        expect(closingPuts.map(kindOf).filter((kind) => kind === "chunk")).toHaveLength(touched.size);
        expect(closingPuts.map(kindOf).at(-1)).toBe("head");
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(applyChange(expected, closing));
    });

    it("üres záró lap függő gyűjtő-rekordokkal: a részek felépülnek, és nem marad gyűjtő-rekord", async () => {
        const {name, mirror} = await filled(50);
        const store = await storeOn(name);
        const open = changeOf("d1", [item(1, 101, {content: quoteCase.content(77)})], [], true, false);
        const version = committed(await store.commit(section, loaded(await store.load(section)).version, open));
        expect(await recordsOf(name, "stage")).toHaveLength(1);

        const closed = committed(await store.commit(section, version, changeOf("d1", [], [], true, true)));
        expect(closed.matches(version)).toBe(false);
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(applyChange(mirror, open));
    });

    it("teljes tükrön egy egyelemes változás pontosan egy részt és a fejet írja", async () => {
        const {name} = await filled(200);
        const store = await storeOn(name);
        const {version} = loaded(await store.load(section));
        const puts = await putsDuring(() => store.commit(section, version, changeOf("c2", [item(7, 700)])));
        // A sorrend is rögzített: előbb az elem-adat, a fej az utolsó.
        expect(puts.map(kindOf)).toStrictEqual(["chunk", "head"]);
    });

    it("a nagy elem rekordja nem íródik újra, ha egy szomszédja változik; törlésével a rekordja is törlődik", async () => {
        // Két elem UGYANABBAN a részben: a nagy és a szomszéd.
        const neighbour = Array.from({length: 5000}, (_, index) => index + 2).find((n) => chunkOf(itemId(n)) === chunkOf(itemId(1)));
        if (neighbour === undefined) throw new Error("Nincs szomszéd.");
        const name = await freshDatabase();
        const store = await storeOn(name);
        let version = committed(await store.commit(section, loaded(await store.load(section)).version,
            changeOf("c1", [item(1, 1, {content: quoteCase.big(1)}), item(neighbour, 2)])));
        const [large] = await recordsOf(name, "large");

        const puts = await putsDuring(async () => {
            version = committed(await store.commit(section, version, changeOf("c2", [item(neighbour, 3, {content: quoteCase.content(77)})])));
        });
        expect(puts.map(kindOf)).toStrictEqual(["chunk", "head"]);
        expect(await recordsOf(name, "large")).toStrictEqual([large]);

        committed(await store.commit(section, version, changeOf("c3", [], [itemId(1)])));
        expect(await recordsOf(name, "large")).toStrictEqual([]);
    });
});

describe("több lap, egy adatbázis", () => {
    it("két példány: az egyik írása után a másik régi verziója conflict, újraolvasás után ír", async () => {
        const name = await freshDatabase();
        const one = await storeOn(name);
        const two = await storeOn(name);
        const fromOne = loaded(await one.load(section)).version;
        const fromTwo = loaded(await two.load(section)).version;
        committed(await one.commit(section, fromOne, changeOf("a", [item(1, 1)])));
        expect(await two.commit(section, fromTwo, changeOf("b", [item(2, 2)]))).toStrictEqual({kind: "conflict"});
        const fresh = loaded(await two.load(section));
        expect(ids(fresh.mirror)).toStrictEqual([itemId(1)]);
        committed(await two.commit(section, fresh.version, changeOf("b", [item(2, 2)])));
        expect(ids(loaded(await one.load(section)).mirror)).toStrictEqual([itemId(1), itemId(2)]);
    });
});

describe("két lap egyszerre töröl", () => {
    it("mindkettőnek sikerül, és a végén egy ép, üres tár marad", async () => {
        const {name} = await filled(5);
        const one = await storeOn(name);
        const two = await storeOn(name);
        expect(await Promise.all([one.clearAll(), two.clearAll()])).toStrictEqual([{kind: "cleared"}, {kind: "cleared"}]);
        expect(await rawRecords(name)).toStrictEqual([]);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(emptyMirror());
    });
});

describe("ABA két lap között", () => {
    it("a másik lap clearAll-ja után a régi verzió sem ír - az üres szekcióé sem, aminek nincs feje", async () => {
        const name = await freshDatabase();
        const one = await storeOn(name);
        const two = await storeOn(name);
        const stale = loaded(await two.load(section)).version;
        expect(await one.clearAll()).toStrictEqual({kind: "cleared"});
        expect(await two.commit(section, stale, changeOf("c1", [item(1, 1)]))).toStrictEqual({kind: "conflict"});
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(emptyMirror());
    });
});

describe("ha a tár nem írható", () => {
    it("tele a kvóta íráskor: unavailable, és a lemezen a korábbi állapot marad", async () => {
        const {name, mirror} = await filled(20);
        const store = await storeOn(name);
        const {version} = loaded(await store.load(section));
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await store.commit(section, version, changeOf("c2", [item(1, 99)])))
                .toStrictEqual({kind: "unavailable", reason: "QuotaExceededError"});
        } finally {
            spy.mockRestore();
        }
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(mirror);
    });

    it("tele a kvóta törléskor: unavailable, és a lemezen a korábbi állapot marad", async () => {
        const {name, mirror} = await filled(20);
        const store = await storeOn(name);
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await store.clearAll()).toStrictEqual({kind: "unavailable", reason: "QuotaExceededError"});
        } finally {
            spy.mockRestore();
        }
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(mirror);
    });

    it("a kapcsolat elveszett (egy másik lap verzióváltása): minden művelet unavailable", async () => {
        const {name} = await filled(5);
        const store = await storeOn(name);
        const {version} = loaded(await store.load(section));
        const newer = await openDatabase(name, {version: 2, stores: [META_STORE, RECORD_STORE]}, () => {});
        if (newer.kind === "open") newer.connection.close();
        expect((await store.load(section)).kind).toBe("unavailable");
        expect((await store.commit(section, version, changeOf("c2", [item(1, 99)]))).kind).toBe("unavailable");
        expect((await store.clearAll()).kind).toBe("unavailable");
    });
});
