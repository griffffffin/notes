import * as v from "valibot";
import {afterEach, describe, expect, it, vi} from "vitest";
import {deriveLocalKeys, importDerivationKey} from "../e2ee/localKeys";
import {itemId, quoteCase, testCase} from "../test/sectionFixtures";
import type {QuoteContent} from "../types/api";
import {deleteDatabase, openDatabase, type Connection} from "./idb";
import {createIndexedDbStore, LOCAL_SCHEMA, META_KEY, META_STORE, newToken, prepareDatabase, RECORD_STORE} from "./indexedDbStore";
import {chunkOf} from "./itemMap";
import {applyChange, emptyMirror, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {IntegrityFailure, LoadResult, LocalStore, SectionStore, StoreVersion} from "./store";
import {describeStoreContract} from "./storeContract";

/* AZ INDEXEDDB-TÁR tesztjei - valódi böngészőkben (vitest.config.js, `browser` projekt). Előbb a közös
   szerződés (storeContract.ts, ugyanaz, mint a memória-táré), aztán ami csak a lemezes tárra jellemző:
   mi látszik a lemezen, mit kezd a sérült rekordokkal, és hogyan ír (E2EE.md 6.6 F3b-2, „C+").

   A lemezt a tár megkerülésével, egy külön kapcsolaton NYERSEN is olvassuk és írjuk: így látszik, mi
   áll ott valójában, és így állítható elő az, amit egy sérülés, egy áramszünet vagy a lemezre író
   valaki hagyna. A kulcsok rögzítettek (a localKeys.ts arany vektorainak bemenetei). */

const sequence = (from: number): Uint8Array<ArrayBuffer> => Uint8Array.from({length: 32}, (_, index) => from + index);
const keys = importDerivationKey(sequence(0)).then((ikm) => deriveLocalKeys(ikm, sequence(64)));
/* Egy cserélt eszköz-titok kulcsai (ugyanaz a mesterkulcs, másik titok). */
const replacedKeys = importDerivationKey(sequence(0)).then((ikm) => deriveLocalKeys(ikm, sequence(128)));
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

/* Az idézet-szekció kezelője egy új tár-példányon (egy újratöltött lap). */
async function quotesOn(name: string): Promise<SectionStore<QuoteContent>> {
    return (await storeOn(name)).section(quoteCase.section);
}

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

const committed = (result: Awaited<ReturnType<SectionStore<unknown>["commit"]>>): StoreVersion => {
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
    const store = await quotesOn(name);
    const change = changeOf("c1", Array.from({length: count}, (_, index) => item(index + 1, index + 1)));
    committed(await store.commit(loaded(await store.load()).version, change));
    return {name, mirror: applyChange(emptyMirror(), change)};
}

/* Egy új példány (egy újratöltött lap) betöltése - mindig a lemezről. */
async function loadFresh(name: string): Promise<LoadResult<QuoteContent>> {
    return (await quotesOn(name)).load();
}

/* ------------------------------------------------------------------------------------------------ */

describe("mi látszik a lemezen", () => {
    it("sem a szekció neve, sem a tartalom, sem az elemek azonosítója nem olvasható; nyíltan csak token, verzió, IV", async () => {
        const name = await freshDatabase();
        const store = await storeOn(name);
        const quotes = store.section(section);
        committed(await quotes.commit(loaded(await quotes.load()).version,
            changeOf("c1", [item(1, 1), item(2, 2, {content: quoteCase.big(2)})])));
        const other = testCase.section;
        const others = store.section(other);
        committed(await others.commit(loaded(await others.load()).version,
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
        const store = await quotesOn(name);
        const {version} = loaded(await store.load());
        const before = await recordsOf(name, "chunk");
        const target = item(1, 500, {content: quoteCase.content(501)});
        committed(await store.commit(version, changeOf("c2", [target])));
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
        const store = await quotesOn(name);
        committed(await store.commit(loaded(await store.load()).version,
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
        const store = await quotesOn(name);
        committed(await store.commit(loaded(await store.load()).version,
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
        const store = await quotesOn(name);
        let version = loaded(await store.load()).version;
        version = committed(await store.commit(version, changeOf("p1", [item(1, 1), item(2, 2)], [], false)));
        committed(await store.commit(version, changeOf("p2", [item(3, 3)], [], false)));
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
        // Ugyanaz a szekció (név), de a tartalmat egy korábbi, más sémájú verzió írta.
        const older = (await storeOn(name)).section({name: section.name, content: v.unknown()});
        const change = changeOf<unknown>("c1", [{...item(1, 1), content: {quote: 5}}, item(2, 2), item(3, 3)]);
        committed(await older.commit(loaded(await older.load()).version, change));

        const result = await loadFresh(name);
        expect(failuresOf(result)).toStrictEqual([{record: "chunk", problem: "schema"}]);
        expect(ids(loaded(result).mirror)).toStrictEqual([itemId(2), itemId(3)]);
    });

    it("egy előző kör gyűjtő-rekordja visszacsempészve: kiesik - a fej másik verziót vár", async () => {
        const name = await freshDatabase();
        const store = await quotesOn(name);
        let version = committed(await store.commit(loaded(await store.load()).version,
            changeOf("p1", [item(1, 1)], [], false)));
        const [oldStage] = await recordsOf(name, "stage");
        if (oldStage === undefined) throw new Error("Nincs gyűjtő-rekord.");
        version = committed(await store.commit(version, changeOf("done", [item(2, 2)])));
        committed(await store.commit(version, changeOf("r1", [item(3, 3)], [], false)));
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(oldStage.key), value: oldStage.value}]);

        expect(failuresOf(await loadFresh(name))).toStrictEqual([{record: "stage", problem: "version"}]);
    });

    it("egy gyűjtő-rekord nagy-elem HIVATKOZÁST hordoz (a mi kódunk ott mindig a tartalmat írja): kiesik", async () => {
        const name = await freshDatabase();
        const store = await quotesOn(name);
        let version = committed(await store.commit(loaded(await store.load()).version,
            changeOf("c1", [item(1, 1, {content: quoteCase.big(1)})])));
        version = committed(await store.commit(version, changeOf("r1", [item(2, 2)], [], false)));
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
        const store = await quotesOn(name);
        committed(await store.commit(loaded(await store.load()).version, changeOf("p1", [item(1, 1)], [], false)));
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
        const oldStore = await storeOn(name);
        const old = oldStore.section(section);
        const {version} = loaded(await old.load());

        const connection = await connect(name);
        expect(await prepareDatabase(connection, "other")).toStrictEqual({kind: "ready", reset: "replaced"});
        const {headKey, itemKey, sectionTagKey} = await replacedKeys;
        const current = createIndexedDbStore(connection, {headKey, itemKey, sectionTagKey}, "other").section(section);
        committed(await current.commit(loaded(await current.load()).version, changeOf("n1", [item(9, 9)])));

        /* A régi kulcsokkal az új rekordok sérültnek látszanának, és a „javításuk" törölné őket - ehelyett
           a régi tár félreáll. */
        expect(await old.load()).toStrictEqual({kind: "unavailable", reason: "meta-replaced"});
        expect(await old.commit(version, changeOf("o1", [item(1, 99)]))).toStrictEqual({kind: "conflict"});
        expect(await oldStore.clearAll()).toStrictEqual({kind: "unavailable", reason: "meta-replaced"});
        expect(ids(loaded(await current.load()).mirror)).toStrictEqual([itemId(9)]);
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
        const store = await quotesOn(name);
        committed(await store.commit(loaded(await store.load()).version, changeOf("c2", [item(1, 99)], [itemId(2)])));
        await restore(name, snapshot);

        const result = await loadFresh(name);
        expect(loaded(result).integrity).toStrictEqual({kind: "intact"});
        expect(loaded(result).mirror).toStrictEqual(mirror);
    });

    it("félbeszakadt kör közben: a korábbi gyűjtő-állapot ép, a régi kurzorral", async () => {
        const name = await freshDatabase();
        const store = await quotesOn(name);
        const first = changeOf("p1", [item(1, 1), item(2, 2)], [], false);
        const version = committed(await store.commit(loaded(await store.load()).version, first));
        const snapshot = await snapshotOf(name);
        committed(await store.commit(version, changeOf("p2", [item(3, 3)], [], false)));
        await restore(name, snapshot);

        const result = await loadFresh(name);
        expect(loaded(result).integrity).toStrictEqual({kind: "intact"});
        expect(loaded(result).mirror).toStrictEqual(applyChange(emptyMirror(), first));
    });

    it("egy több lapos delta közben (teljes tükrön): a korábbi állapot ép, a régi kurzorral és teljesként", async () => {
        const {name, mirror} = await filled(40);
        const store = await quotesOn(name);
        const first = changeOf("d1", [item(1, 101), item(2, 102)], [itemId(3)], true, false);
        const version = committed(await store.commit(loaded(await store.load()).version, first));
        const snapshot = await snapshotOf(name);
        committed(await store.commit(version, changeOf("d2", [item(4, 104)], [], true, false)));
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
        const store = await quotesOn(name);
        let version = loaded(await store.load()).version;
        const pages = [changeOf("p1", Array.from({length: 30}, (_, index) => item(index + 1, index + 1)), [], false),
            changeOf("p2", [item(31, 31)], [itemId(5)], false)];
        let expected = emptyMirror<unknown>();
        for (const page of pages) {
            version = committed(await store.commit(version, page));
            expected = applyChange(expected, page);
        }
        expect(await recordsOf(name, "chunk")).toStrictEqual([]);
        expect(await recordsOf(name, "stage")).toHaveLength(2);

        // Újratöltés (új példány): a kör a gyűjtő-rekordokból folytatható.
        const reloaded = await quotesOn(name);
        const resumed = loaded(await reloaded.load());
        expect(resumed.mirror).toStrictEqual(expected);
        const closing = changeOf("done", [item(32, 32)]);
        committed(await reloaded.commit(resumed.version, closing));
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
        expect((await recordsOf(name, "chunk")).length).toBeGreaterThan(0);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(applyChange(expected, closing));
    });

    it("teljes tükrön a több lapos delta nem záró lapjai csak gyűjtő-rekordot írnak; a záró lap egyszer építi a részeket", async () => {
        const {name, mirror} = await filled(600);
        const store = await quotesOn(name);
        let version = loaded(await store.load()).version;
        const chunksBefore = await recordsOf(name, "chunk");
        // Két nem záró lap, ami SOK részt érint (mindegyik 300 elemet módosít) - ma ez laponként szinte minden részt újraírna.
        const pages = [0, 1].map((page) => changeOf(`d${page + 1}`,
            Array.from({length: 300}, (_, index) => item(page * 300 + index + 1, 1000 + page * 300 + index, {content: quoteCase.content(5000 + index)})),
            [], true, false));
        let expected = mirror;
        const puts: unknown[] = [];
        for (const page of pages) {
            puts.push(...await putsDuring(async () => {
                version = committed(await store.commit(version, page));
            }));
            expected = applyChange(expected, page);
        }
        expect(puts.map(kindOf)).toStrictEqual(["head", "head"]);
        expect((await recordsOf(name, "stage")).map(({key}) => key)).toHaveLength(2);
        expect(await recordsOf(name, "chunk")).toStrictEqual(chunksBefore);

        // Újratöltés a futás közepén: a teljes tükörre a gyűjtő-rekordok visszajátszódnak.
        const reloaded = await quotesOn(name);
        const resumed = loaded(await reloaded.load());
        expect(resumed.integrity).toStrictEqual({kind: "intact"});
        expect(resumed.mirror).toStrictEqual(expected);

        /* A záró lap (egy új elemmel) a futás által érintett összes részt egyszer építi fel. (Törlés nincs
           benne: egy rész, amelyből az utolsó eleme is kikerül, nem íródik, hanem törlődik.) */
        const closing = changeOf("d3", [item(601, 2000)]);
        const closingPuts = await putsDuring(() => reloaded.commit(resumed.version, closing));
        const touched = new Set([...pages.flatMap((page) => page.put.map(({_id}) => chunkOf(_id))), chunkOf(itemId(601))]);
        expect(closingPuts.map(kindOf).filter((kind) => kind === "chunk")).toHaveLength(touched.size);
        expect(closingPuts.map(kindOf).at(-1)).toBe("head");
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(applyChange(expected, closing));
    });

    it("üres záró lap függő gyűjtő-rekordokkal: a részek felépülnek, és nem marad gyűjtő-rekord", async () => {
        const {name, mirror} = await filled(50);
        const store = await quotesOn(name);
        const open = changeOf("d1", [item(1, 101, {content: quoteCase.content(77)})], [], true, false);
        const version = committed(await store.commit(loaded(await store.load()).version, open));
        expect(await recordsOf(name, "stage")).toHaveLength(1);

        const closed = committed(await store.commit(version, changeOf("d1", [], [], true, true)));
        expect(closed.matches(version)).toBe(false);
        expect(await recordsOf(name, "stage")).toStrictEqual([]);
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(applyChange(mirror, open));
    });

    it("teljes tükrön egy egyelemes változás pontosan egy részt és a fejet írja", async () => {
        const {name} = await filled(200);
        const store = await quotesOn(name);
        const {version} = loaded(await store.load());
        const puts = await putsDuring(() => store.commit(version, changeOf("c2", [item(7, 700)])));
        // A sorrend is rögzített: előbb az elem-adat, a fej az utolsó.
        expect(puts.map(kindOf)).toStrictEqual(["chunk", "head"]);
    });

    it("a nagy elem rekordja nem íródik újra, ha egy szomszédja változik; törlésével a rekordja is törlődik", async () => {
        // Két elem UGYANABBAN a részben: a nagy és a szomszéd.
        const neighbour = Array.from({length: 5000}, (_, index) => index + 2).find((n) => chunkOf(itemId(n)) === chunkOf(itemId(1)));
        if (neighbour === undefined) throw new Error("Nincs szomszéd.");
        const name = await freshDatabase();
        const store = await quotesOn(name);
        let version = committed(await store.commit(loaded(await store.load()).version,
            changeOf("c1", [item(1, 1, {content: quoteCase.big(1)}), item(neighbour, 2)])));
        const [large] = await recordsOf(name, "large");

        const puts = await putsDuring(async () => {
            version = committed(await store.commit(version, changeOf("c2", [item(neighbour, 3, {content: quoteCase.content(77)})])));
        });
        expect(puts.map(kindOf)).toStrictEqual(["chunk", "head"]);
        expect(await recordsOf(name, "large")).toStrictEqual([large]);

        committed(await store.commit(version, changeOf("c3", [], [itemId(1)])));
        expect(await recordsOf(name, "large")).toStrictEqual([]);
    });
});

describe("több lap, egy adatbázis", () => {
    it("két példány: az egyik írása után a másik régi verziója conflict, újraolvasás után ír", async () => {
        const name = await freshDatabase();
        const one = await quotesOn(name);
        const two = await quotesOn(name);
        const fromOne = loaded(await one.load()).version;
        const fromTwo = loaded(await two.load()).version;
        committed(await one.commit(fromOne, changeOf("a", [item(1, 1)])));
        expect(await two.commit(fromTwo, changeOf("b", [item(2, 2)]))).toStrictEqual({kind: "conflict"});
        const fresh = loaded(await two.load());
        expect(ids(fresh.mirror)).toStrictEqual([itemId(1)]);
        committed(await two.commit(fresh.version, changeOf("b", [item(2, 2)])));
        expect(ids(loaded(await one.load()).mirror)).toStrictEqual([itemId(1), itemId(2)]);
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
        const two = await quotesOn(name);
        const stale = loaded(await two.load()).version;
        expect(await one.clearAll()).toStrictEqual({kind: "cleared"});
        expect(await two.commit(stale, changeOf("c1", [item(1, 1)]))).toStrictEqual({kind: "conflict"});
        expect(loaded(await loadFresh(name)).mirror).toStrictEqual(emptyMirror());
    });
});

describe("ha a tár nem írható", () => {
    it("tele a kvóta íráskor: unavailable, és a lemezen a korábbi állapot marad", async () => {
        const {name, mirror} = await filled(20);
        const store = await quotesOn(name);
        const {version} = loaded(await store.load());
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await store.commit(version, changeOf("c2", [item(1, 99)])))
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
        const quotes = store.section(section);
        const {version} = loaded(await quotes.load());
        const newer = await openDatabase(name, {version: 2, stores: [META_STORE, RECORD_STORE]}, () => {});
        if (newer.kind === "open") newer.connection.close();
        expect((await quotes.load()).kind).toBe("unavailable");
        expect((await quotes.commit(version, changeOf("c2", [item(1, 99)]))).kind).toBe("unavailable");
        expect((await store.clearAll()).kind).toBe("unavailable");
    });
});

/* ------------------------------------------------------------------------------------------------
   RÉSZLEGES BETÖLTÉS (indexedDbStore.ts fejkommentje): egy már betöltött kezelő csak a változást olvassa. A
   mérce mindenütt egy friss példány TELJES betöltése - a részleges út csak gyorsabb lehet, más nem. */

type Reads = {readonly ranges: number; readonly keys: readonly unknown[]; readonly decrypts: number};

/* Mit olvasott a munka: a tartomány-olvasások (`getAll`) száma, a kulcs szerinti olvasások kulcsai és a
   visszafejtések száma - a böngésző saját IndexedDB- és WebCrypto-hívásain mérve. */
async function readsDuring<R>(work: () => Promise<R>): Promise<{readonly result: R; readonly reads: Reads}> {
    const getAll = vi.spyOn(IDBObjectStore.prototype, "getAll");
    const get = vi.spyOn(IDBObjectStore.prototype, "get");
    const decrypt = vi.spyOn(SubtleCrypto.prototype, "decrypt");
    try {
        const result = await work();
        return {result, reads: {ranges: getAll.mock.calls.length, keys: get.mock.calls.map(([key]) => key), decrypts: decrypt.mock.calls.length}};
    } finally {
        getAll.mockRestore();
        get.mockRestore();
        decrypt.mockRestore();
    }
}

const indexOf = (key: unknown): unknown => (Array.isArray(key) ? key[2] : undefined);
/* Egy rekordfajta kulcs szerinti olvasásai, a sorszámukkal (a nagy rekordnál az azonosítójával). */
const readOf = (reads: Reads, kind: string): unknown[] => reads.keys.filter((key) => kindOf(key) === kind).map(indexOf);

/* Két lap ugyanazon az adatbázison, mindkettő betöltve: A ír, B újratölt. */
async function twoTabs(name: string): Promise<{a: SectionStore<QuoteContent>; b: SectionStore<QuoteContent>}> {
    const a = await quotesOn(name);
    const b = await quotesOn(name);
    loaded(await a.load());
    loaded(await b.load());
    return {a, b};
}

/* Egy írás a kezelő friss verziójára (előtte betölt: egy másik lap közben írhatott). */
async function write(store: SectionStore<QuoteContent>, change: Change<QuoteContent>): Promise<StoreVersion> {
    return committed(await store.commit(loaded(await store.load()).version, change));
}

/* B RÉSZLEGES betöltése: ép, és tartomány-olvasás nélkül - különben a teljes út futott, és egy egyezés semmit
   nem bizonyítana. */
async function partialLoad(b: SectionStore<QuoteContent>): Promise<{mirror: Mirror<QuoteContent>; version: StoreVersion; reads: Reads}> {
    const {result, reads} = await readsDuring(() => b.load());
    const {mirror, version, integrity} = loaded(result);
    expect(integrity).toStrictEqual({kind: "intact"});
    expect(reads.ranges).toBe(0);
    return {mirror, version, reads};
}

/* AZ EGYENÉRTÉKŰSÉG: B részleges betöltése = egy friss példány teljes betöltése. És B állapota (a részek, a nagy
   rekordok és a gyűjtő-rekordok verziói) a további írásra is jó: B egy saját írása után a lemez épen = B tükre +
   a változás. */
async function expectEquivalent(name: string, b: SectionStore<QuoteContent>, followUp: Change<QuoteContent>): Promise<Mirror<QuoteContent>> {
    const {mirror, version} = await partialLoad(b);
    const full = loaded(await loadFresh(name));
    expect(full.integrity).toStrictEqual({kind: "intact"});
    expect(mirror).toStrictEqual(full.mirror);
    committed(await b.commit(version, followUp));
    const after = loaded(await loadFresh(name));
    expect(after.integrity).toStrictEqual({kind: "intact"});
    expect(after.mirror).toStrictEqual(applyChange(mirror, followUp));
    return mirror;
}

/* Egy elem, ami a megadottak egyikével sem esik egy részbe (vagy - `same` - ami az elsővel egy részbe esik). */
function otherThan(numbers: readonly number[], same = false): number {
    const taken = new Set(numbers.map((n) => chunkOf(itemId(n))));
    const found = Array.from({length: 5000}, (_, index) => index + 1000)
        .find((m) => (same ? chunkOf(itemId(m)) === chunkOf(itemId(numbers[0] ?? 0)) : !taken.has(chunkOf(itemId(m)))));
    if (found === undefined) throw new Error("Nincs ilyen elem.");
    return found;
}

describe("részleges betöltés: egy már betöltött kezelő csak a változást olvassa", () => {
    it("az első betöltés teljes (tartomány-olvasás); utána, ha semmi nem változott: ugyanaz az objektum, visszafejtés nélkül", async () => {
        const {name} = await filled(300);
        const b = await quotesOn(name);
        const first = await readsDuring(() => b.load());
        expect(first.reads.ranges).toBe(1);
        const {mirror, reads} = await partialLoad(b);
        expect(mirror).toBe(loaded(first.result).mirror);
        expect(reads.decrypts).toBe(0);
        // Csak a meta-rekord és a fej (a kulcsok érték nélkül, `getAllKeys`-szel jönnek).
        expect(reads.keys.map(kindOf)).toStrictEqual([undefined, "head"]);
        // A saját írás után is: a kiírt fej bájtjait a kezelő megtartja, nincs mit visszafejteni.
        const version = committed(await b.commit(loaded(first.result).version, changeOf("c2", [item(7, 700)])));
        const own = await partialLoad(b);
        expect(own.version.matches(version)).toBe(true);
        expect(own.reads.decrypts).toBe(0);
    });

    it("egy másik lap egyelemes írása után: B csak azt az egy részt olvassa, két visszafejtéssel, és csak az az elem új", async () => {
        const {name} = await filled(600);
        const {a, b} = await twoTabs(name);
        const before = loaded(await b.load()).mirror;
        const changed = item(7, 700, {content: quoteCase.content(707)});
        await write(a, changeOf("c2", [changed]));

        const {mirror, reads} = await partialLoad(b);
        expect(readOf(reads, "chunk")).toStrictEqual([chunkOf(itemId(7))]);
        expect(readOf(reads, "head")).toHaveLength(2);
        expect(reads.decrypts).toBe(2);
        expect(mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);
        expect(mirror.items.get(itemId(7))).toStrictEqual(changed);
        for (const [index, part] of mirror.items.chunks.entries())
            if (index !== chunkOf(itemId(7))) expect(part).toBe(before.items.chunks[index]);
        // Az újraolvasott részben is: a változatlan elem a régi objektum.
        for (const one of before.items.chunks[chunkOf(itemId(7))]?.values() ?? [])
            if (one._id !== itemId(7)) expect(mirror.items.get(one._id)).toBe(one);
    });

    it("törlés, és egy rész utolsó elemének törlése (a rész rekordja megszűnik): egyenértékű", async () => {
        const name = await freshDatabase();
        const {a, b} = await twoTabs(name);
        const lonely = otherThan([1, 2, 4, 5]);
        await write(a, changeOf("c1", [item(1, 1), item(2, 2), item(lonely, 3)]));
        await expectEquivalent(name, b, changeOf("b1", [item(4, 4)]));
        await write(a, changeOf("c2", [], [itemId(lonely)]));
        const mirror = await expectEquivalent(name, b, changeOf("b2", [item(5, 5)], [itemId(1)]));
        expect(mirror.items.has(itemId(lonely))).toBe(false);
    });

    it("nagy elem: a szomszéd változásakor B a nagy rekordot nem olvassa újra; a cseréjekor az újat olvassa; a törlése után is egyenértékű", async () => {
        const neighbour = otherThan([1], true);
        const name = await freshDatabase();
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("c1", [item(1, 1, {content: quoteCase.big(1)}), item(neighbour, 2)]));
        const first = await partialLoad(b);
        expect(readOf(first.reads, "large")).toHaveLength(1);

        await write(a, changeOf("c2", [item(neighbour, 3, {content: quoteCase.content(33)})]));
        const second = await partialLoad(b);
        expect(readOf(second.reads, "large")).toStrictEqual([]);
        expect(second.mirror.items.get(itemId(1))).toBe(first.mirror.items.get(itemId(1)));
        expect(second.mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);

        await write(a, changeOf("c3", [item(1, 4, {content: quoteCase.big(10)})]));
        const third = await partialLoad(b);
        expect(readOf(third.reads, "large")).toHaveLength(1);
        expect(third.mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);

        await write(a, changeOf("c4", [], [itemId(1)]));
        await expectEquivalent(name, b, changeOf("b1", [item(neighbour, 5, {content: quoteCase.big(11)})]));
    });

    it("gyűjtő-rekordok: B a futás folytatásából csak az új gyűjtő-rekordot olvassa (részt nem); a lezárás után egyenértékű", async () => {
        const {name} = await filled(200);
        const {a, b} = await twoTabs(name);
        const before = loaded(await b.load()).mirror;
        /* A lap egy VÁLTOZATLAN elemet is hoz (3), és egy itt nem is létező törlését (a szerver egy sírkövet akkor is
           küld, ha az elemet ez az eszköz soha nem látta): egyik sem új objektum, és az utóbbi része sem másolódik. */
        const touched = new Set([1, 2, 3].map((n) => chunkOf(itemId(n))));
        // Egy NEM ÜRES, a lap által különben nem érintett részbe essen (egy üres rész „másolata" is üres maradna).
        const absent = Array.from({length: 5000}, (_, index) => index + 1000)
            .find((m) => !touched.has(chunkOf(itemId(m))) && before.items.chunks[chunkOf(itemId(m))] !== undefined);
        if (absent === undefined) throw new Error("Nincs ilyen elem.");
        await write(a, changeOf("d1", [item(1, 101, {content: quoteCase.content(501)}), item(3, 3)], [itemId(2), itemId(absent)], true, false));
        const opened = await partialLoad(b);
        expect(readOf(opened.reads, "stage")).toStrictEqual([0]);
        expect(readOf(opened.reads, "chunk")).toStrictEqual([]);
        expect(opened.mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);
        expect(opened.mirror.items.get(itemId(3))).toBe(before.items.get(itemId(3)));
        expect(opened.mirror.items.chunks[chunkOf(itemId(absent))]).toBe(before.items.chunks[chunkOf(itemId(absent))]);

        // B is ír a futásba (ő is gyűjtő-rekordot), aztán A folytatja: B a folytatásból csak az újat olvassa.
        committed(await b.commit(opened.version, changeOf("d2", [item(3, 103)], [], true, false)));
        await write(a, changeOf("d3", [item(4, 104)], [], true, false));
        const continued = await partialLoad(b);
        expect(readOf(continued.reads, "stage")).toStrictEqual([2]);
        expect(readOf(continued.reads, "chunk")).toStrictEqual([]);
        expect(continued.mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);

        // A lezárja a futást: a részek felépülnek, a gyűjtő-rekordok törlődnek.
        await write(a, changeOf("d4", [item(5, 105)], [], true, true));
        await expectEquivalent(name, b, changeOf("b1", [item(6, 106)]));
    });

    it("ÉLES ESET: a futás egy részbe csak gyűjtött elemet hozott, és a záró lap törölte - a résznek előtte-utána sincs rekordja, B mégsem tartja meg", async () => {
        /* A rész verziója ilyenkor „nem változott" (előtte és utána sincs rekordja), B tükrében viszont ott állt
           az elem: a lezárult futás után B-nek a SAJÁT gyűjtő-rekordjai által érintett részeket is újra kell
           építenie (indexedDbStore.ts `reload`). */
        const name = await freshDatabase();
        const {a, b} = await twoTabs(name);
        const other = otherThan([1]);
        await write(a, changeOf("p1", [item(1, 1), item(other, 2)], [], false, false));
        const during = await partialLoad(b);
        expect(during.mirror.items.has(itemId(1))).toBe(true);
        await write(a, changeOf("done", [], [itemId(1)], true, true));
        expect(await recordsOf(name, "chunk")).toHaveLength(1);
        const mirror = await expectEquivalent(name, b, changeOf("b1", [item(3, 3)]));
        expect(mirror.items.has(itemId(1))).toBe(false);
        expect(mirror.items.has(itemId(other))).toBe(true);
    });

    it("üres záró lap függő gyűjtő-rekordokkal: egyenértékű, és a részbe átkerült elem a régi objektum marad", async () => {
        const {name} = await filled(50);
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("d1", [item(1, 101, {content: quoteCase.content(77)})], [], true, false));
        const during = await partialLoad(b);
        await write(a, changeOf("d1", [], [], true, true));
        const {mirror} = await partialLoad(b);
        expect(mirror.items.get(itemId(1))).toBe(during.mirror.items.get(itemId(1)));
        await expectEquivalent(name, b, changeOf("b1", [item(60, 60)]));
    });

    it("újrakezdési kör (mark-and-sweep) egy másik lapon: B minden ponton egyenértékű", async () => {
        const {name} = await filled(100);
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("r1", Array.from({length: 100}, (_, index) => item(index + 1, index + 1, {confirmed: false})), [], false, false));
        await expectEquivalent(name, b, changeOf("r1b", [item(150, 150)], [], false, false));
        await write(a, changeOf("r2", [item(1, 201), item(2, 202)], Array.from({length: 98}, (_, index) => itemId(index + 3)), true, true));
        await expectEquivalent(name, b, changeOf("b1", [item(300, 300)]));
    });

    it("egy másik lap clearAll-ja után: B a más korszakot látja, és teljes betöltéssel üres szekciót kap", async () => {
        const {name} = await filled(30);
        const b = await quotesOn(name);
        loaded(await b.load());
        expect(await (await storeOn(name)).clearAll()).toStrictEqual({kind: "cleared"});
        const {result, reads} = await readsDuring(() => b.load());
        expect(reads.ranges).toBe(1);
        expect(loaded(result).mirror).toStrictEqual(emptyMirror());
    });

    it("egy másik lap clearAll-ja, és egy írás már az új korszakban: B teljes betöltéssel azt kapja, és utána írni is tud", async () => {
        /* A fej itt létezik (az új korszakban íródott): ha B a korszakot nem nézné, a régi korszakkal építene
           állapotot, és minden írása conflictot kapna. */
        const {name} = await filled(30);
        const b = await quotesOn(name);
        loaded(await b.load());
        expect(await (await storeOn(name)).clearAll()).toStrictEqual({kind: "cleared"});
        await write(await quotesOn(name), changeOf("n1", [item(9, 9)]));
        const {result, reads} = await readsDuring(() => b.load());
        expect(reads.ranges).toBe(1);
        const after = loaded(result);
        expect(after.mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);
        committed(await b.commit(after.version, changeOf("b1", [item(10, 10)])));
    });

    it("a korszak megváltozott, de a szekció rekordjai bájtra a régiek (egy törlés után visszaírva): B teljes betöltést végez, és utána írni is tud", async () => {
        /* Ha B csak a fej bájtjait nézné, a régi korszakkal maradna: minden írása conflictot kapna (a feltétel a
           korszak is), az újratöltés pedig megint „változatlant" látna - B soha többé nem írhatna. */
        const {name} = await filled(30);
        const b = await quotesOn(name);
        loaded(await b.load());
        const records = await rawRecords(name);
        expect(await (await storeOn(name)).clearAll()).toStrictEqual({kind: "cleared"});
        await rawWrite(name, records.map(({key, value}) => ({op: "put" as const, store: RECORD_STORE, key: validKey(key), value})));
        const {result, reads} = await readsDuring(() => b.load());
        expect(reads.ranges).toBe(1);
        committed(await b.commit(loaded(result).version, changeOf("b1", [item(40, 40)])));
    });

    it("lépésenként csak egy mező változik (a tartalom, a sorrend, a sérülés-jelölő, a megerősítettség, a sorszám): B egyenértékű", async () => {
        /* A tár nem építhet arra, hogy egy változásnál a sorszám is lép (az a szerver szabálya, nem a táré): minden
           mezőt magának kell összevetnie. */
        const {name} = await filled(100);
        const {a, b} = await twoTabs(name);
        const changed = quoteCase.content(707);
        const steps = [
            item(7, 7, {content: changed}),
            item(7, 7, {content: changed, order: 7000}),
            item(7, 7, {content: changed, order: 7000, damage: "gcm"}),
            item(7, 7, {content: changed, order: 7000, damage: "gcm", confirmed: false}),
            item(7, 8, {content: changed, order: 7000, damage: "gcm", confirmed: false}),
        ];
        for (const [index, step] of steps.entries()) {
            await write(a, changeOf(`c${index + 2}`, [step]));
            await expectEquivalent(name, b, changeOf(`b${index}`, [item(50 + index, 50 + index)]));
        }
    });

    it("egy másik lap írt, de a tükör értékre ugyanaz lett: B ugyanazt az objektumot adja", async () => {
        const {name} = await filled(100);
        const {a, b} = await twoTabs(name);
        const before = loaded(await b.load()).mirror;
        await write(a, changeOf("c2", [item(7, 700)]));
        await write(a, changeOf("c1", [item(7, 7)]));
        const {mirror} = await partialLoad(b);
        expect(mirror).toBe(before);
    });

    it("egy másik lap javítása után (a sérült rész kiesett, minden újraíródott): B egyenértékű", async () => {
        const {name} = await filled(60);
        const b = await quotesOn(name);
        loaded(await b.load());
        const [victim] = await recordsOf(name, "chunk");
        if (victim === undefined) throw new Error("Nincs rész.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(victim.key), value: flipped(victim.value)}]);
        expect(failuresOf(await loadFresh(name))).toStrictEqual([{record: "chunk", problem: "gcm"}]);
        await expectEquivalent(name, b, changeOf("b1", [item(70, 70)]));
    });

    it("B saját írása conflictot kap (A közben írt): az állapota megmarad, és az újratöltés is részleges", async () => {
        const {name} = await filled(100);
        const {a, b} = await twoTabs(name);
        const stale = loaded(await b.load()).version;
        await write(a, changeOf("c2", [item(1, 501)]));
        expect(await b.commit(stale, changeOf("b1", [item(2, 502)]))).toStrictEqual({kind: "conflict"});
        await expectEquivalent(name, b, changeOf("b2", [item(2, 502)]));
    });
});

/* Egy fej-rekord részei, nyersen (a teszt a token cseréjéhez bontja szét). */
function headParts(value: unknown): {token: string; iv: Uint8Array; data: ArrayBuffer} {
    if (typeof value !== "object" || value === null || !("token" in value) || !("iv" in value) || !("data" in value)
        || typeof value.token !== "string" || !(value.iv instanceof Uint8Array) || !(value.data instanceof ArrayBuffer))
        throw new Error("Nem fej-rekord.");
    return {token: value.token, iv: value.iv, data: value.data};
}

/* Egy VÁLTOZATLAN rész (nem az `avoid` eleméé) egy bájtjának átírása a lemezen; a rész sorszáma. */
async function tamperUnchangedChunk(name: string, avoid: number): Promise<number> {
    const victim = (await recordsOf(name, "chunk")).find(({key}) => indexOf(key) !== chunkOf(itemId(avoid)));
    const index = indexOf(victim?.key);
    if (victim === undefined || typeof index !== "number") throw new Error("Nincs rész.");
    await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(victim.key), value: flipped(victim.value)}]);
    return index;
}

/* A fej visszafejtése, átírása és újra-titkosítása a teszt kulcsaival, új tokennel - azt utánozza, amit csak a mi
   kódunk írhatna (például egy jövőbeli hibája). */
async function forgeHead(name: string, edit: (payload: Record<string, unknown>) => Record<string, unknown>): Promise<void> {
    const [head] = await recordsOf(name, "head");
    if (head === undefined) throw new Error("Nincs fej.");
    const {token, iv, data} = headParts(head.value);
    const {headKey} = await keys;
    const aad = (value: string): Uint8Array<ArrayBuffer> => encoder.encode(`notes-local|v1|${section.name}|head|${value}`);
    const plain: unknown = JSON.parse(new TextDecoder().decode(
        await crypto.subtle.decrypt({name: "AES-GCM", iv: new Uint8Array(iv), additionalData: aad(token)}, headKey, data)));
    if (typeof plain !== "object" || plain === null) throw new Error("Rossz fej.");
    const next = edit(Object.fromEntries(Object.entries(plain)));
    const fresh = newToken();
    const freshIv = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt({name: "AES-GCM", iv: freshIv, additionalData: aad(fresh)}, headKey,
        encoder.encode(JSON.stringify(next)));
    await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(head.key), value: {token: fresh, iv: freshIv, data: sealed}}]);
}

describe("részleges betöltés és a lemezre író", () => {
    /* A MÉRLEG (indexedDbStore.ts fejkommentje, a user döntése 2026-12-03): kimondott viselkedés - ha bármelyik
       irányba változik, a következő két tesztnek kell bukni. */
    it("A MÉRLEG (1): egy VÁLTOZATLAN rész átírását a részleges betöltés nem veszi észre (az elemei a hiteles memóriából jönnek), a következő teljes betöltés igen", async () => {
        const {name, mirror: original} = await filled(600);
        const {a, b} = await twoTabs(name);
        const victim = await tamperUnchangedChunk(name, 7);
        await write(a, changeOf("c2", [item(7, 700)]));
        const {mirror} = await partialLoad(b);
        expect(mirror.items.get(itemId(7))?.seq).toBe(700);
        for (const one of original.items.chunks[victim]?.values() ?? []) expect(mirror.items.get(one._id)).toStrictEqual(one);
        expect(failuresOf(await loadFresh(name))).toStrictEqual([{record: "chunk", problem: "gcm"}]);
    });

    it("A MÉRLEG (2): B egy saját írása a rontott részt a hiteles tartalommal felülírja - jelentés nélkül, és utána a lemez ép", async () => {
        const {name} = await filled(600);
        const {a, b} = await twoTabs(name);
        const victim = await tamperUnchangedChunk(name, 7);
        await write(a, changeOf("c2", [item(7, 700)]));
        const {mirror, version} = await partialLoad(b);
        const [resident] = mirror.items.chunks[victim]?.values() ?? [];
        if (resident === undefined) throw new Error("Üres rész.");
        const change = changeOf("b1", [{...resident, seq: resident.seq + 1000}]);
        committed(await b.commit(version, change));
        const after = loaded(await loadFresh(name));
        expect(after.integrity).toStrictEqual({kind: "intact"});
        expect(after.mirror).toStrictEqual(applyChange(mirror, change));
    });

    it("a fej NYÍLT tokenje visszaírva a régire (a bájtjai az újak): B nem hiszi el, hogy semmi nem változott - a hamis fej bukik, és jelentés készül", async () => {
        /* Ha az „(a) semmi nem változott" ág a nyílt tokenen múlna, B a régi tükrét adná vissza épként, és A
           írását nem látná. A fej-rekord bájtra vett összevetése ezt kizárja: a hamis fej a visszafejtésen bukik. */
        const {name} = await filled(60);
        const {a, b} = await twoTabs(name);
        const [oldHead] = await recordsOf(name, "head");
        await write(a, changeOf("c2", [item(7, 700)]));
        const [newHead] = await recordsOf(name, "head");
        if (oldHead === undefined || newHead === undefined) throw new Error("Nincs fej.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(newHead.key),
            value: {...headParts(newHead.value), token: headParts(oldHead.value).token}}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "head", problem: "gcm"}]);
    });

    it("egy régi, VALÓDI fej visszatétele: B a régi, de valódi állapotán marad; A következő írása észreveszi, és a teljes betöltés javít", async () => {
        /* A korlát (indexedDbStore.ts fejkommentje): egy régi, valódi állapotot megbízható számláló nélkül egyetlen
           helyi tár sem különböztet meg a mostanitól - rontott tartalom így sem kerül be, és a következő írás
           feltétele (a fej tokenje) észreveszi. */
        const {name, mirror: original} = await filled(60);
        const {a, b} = await twoTabs(name);
        const [oldHead] = await recordsOf(name, "head");
        if (oldHead === undefined) throw new Error("Nincs fej.");
        const version = await write(a, changeOf("c2", [item(7, 700)]));
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(oldHead.key), value: oldHead.value}]);

        const {mirror, reads} = await partialLoad(b);
        expect(mirror).toStrictEqual(original);
        expect(reads.decrypts).toBe(0);
        expect(await a.commit(version, changeOf("c3", [item(8, 800)]))).toStrictEqual({kind: "conflict"});
        expect(failuresOf(await a.load())).toStrictEqual([{record: "chunk", problem: "version"}]);
    });

    it("egy fölös (árva) rekord a lemezen: B nem hiheti változatlannak - teljes betöltés, jelentés, javítás", async () => {
        const {name} = await filled(20);
        const {b} = await twoTabs(name);
        const [head] = await recordsOf(name, "head");
        if (head === undefined || !Array.isArray(head.key)) throw new Error("Nincs fej.");
        const tag: unknown = head.key[0];
        if (typeof tag !== "string") throw new Error("Rossz címke.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: [tag, "large", newToken()],
            value: {version: newToken(), iv: new Uint8Array(12), data: new ArrayBuffer(32)}}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "large", problem: "orphan"}]);
        expect(await recordsOf(name, "large")).toStrictEqual([]);
    });

    it("egy ismeretlen kulcsú rekord a szekció tartományában: B nem hiheti változatlannak - teljes betöltés, jelentés, javítás", async () => {
        const {name} = await filled(20);
        const {b} = await twoTabs(name);
        const [head] = await recordsOf(name, "head");
        if (head === undefined || !Array.isArray(head.key)) throw new Error("Nincs fej.");
        const tag: unknown = head.key[0];
        if (typeof tag !== "string") throw new Error("Rossz címke.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: [tag, "ismeretlen", 1], value: {}}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "unknown", problem: "malformed"}]);
        expect(await recordsOf(name, "ismeretlen")).toStrictEqual([]);
    });

    it("egy változással EGYÜTT megjelenő árva rekord: B a változást olvasva sem fogadja el - teljes betöltés, jelentés", async () => {
        const {name} = await filled(20);
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("c2", [item(7, 700)]));
        const [head] = await recordsOf(name, "head");
        if (head === undefined || !Array.isArray(head.key)) throw new Error("Nincs fej.");
        const tag: unknown = head.key[0];
        if (typeof tag !== "string") throw new Error("Rossz címke.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: [tag, "large", newToken()],
            value: {version: newToken(), iv: new Uint8Array(12), data: new ArrayBuffer(32)}}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "large", problem: "orphan"}]);
    });

    it("a fej hiányzik, a részek megvannak: B nem hiheti változatlannak - teljes betöltés, jelentés", async () => {
        const {name} = await filled(30);
        const {b} = await twoTabs(name);
        const [head] = await recordsOf(name, "head");
        if (head === undefined) throw new Error("Nincs fej.");
        await rawWrite(name, [{op: "delete", store: RECORD_STORE, key: validKey(head.key)}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "head", problem: "missing"}]);
    });

    it("a beolvasott rész a saját részén KÍVÜLI elemet hordoz (a mi kódunk hibája lenne): B nem fogadja el - teljes betöltés, jelentés", async () => {
        const {name} = await filled(60);
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("c2", [item(7, 700)]));
        const target = (await recordsOf(name, "chunk")).find(({key}) => indexOf(key) === chunkOf(itemId(7)));
        if (target === undefined) throw new Error("Nincs rész.");
        const stranger = otherThan([7]);
        const forged = await sealLike(`chunk-${chunkOf(itemId(7))}`, versionOfRecord(target.value),
            [{_id: itemId(stranger), order: 1, seq: 1, confirmed: true, content: quoteCase.content(1)}]);
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(target.key), value: forged}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "chunk", problem: "schema"}]);
    });

    it("a beolvasott gyűjtő-rekord nagy-elem HIVATKOZÁST hordoz (a mi kódunk ott mindig a tartalmat írja): B nem fogadja el", async () => {
        const name = await freshDatabase();
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("c1", [item(1, 1, {content: quoteCase.big(1)})]));
        await partialLoad(b);
        await write(a, changeOf("r1", [item(2, 2)], [], false));
        const [large] = await recordsOf(name, "large");
        const [stage] = await recordsOf(name, "stage");
        if (large === undefined || stage === undefined || !Array.isArray(large.key)) throw new Error("Hiányzó rekord.");
        const ref: unknown = large.key[2];
        if (typeof ref !== "string") throw new Error("Rossz hivatkozás.");
        const forged = await sealLike("stage-0", versionOfRecord(stage.value), {cursor: "r1", complete: false, remove: [],
            put: [{_id: itemId(2), order: 2, seq: 2, confirmed: true, large: [ref, versionOfRecord(large.value)]}]});
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(stage.key), value: forged}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "stage", problem: "schema"}]);
    });

    it("a futás folytatódik, de a fej szerint közben egy rész is változott (lehetetlen - a mi kódunk hibája lenne): teljes betöltés, jelentés", async () => {
        const {name} = await filled(60);
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("d1", [item(1, 101)], [], true, false));
        await partialLoad(b);
        await write(a, changeOf("d2", [item(2, 102)], [], true, false));
        // A fej a teszt kulcsaival újra titkosítva: a gyűjtő-lista folytatás, de az első rész verziója más.
        await forgeHead(name, (payload) => {
            const chunks: unknown = payload["chunks"];
            if (!Array.isArray(chunks)) throw new Error("Nincs rész-lista.");
            const list: unknown[] = chunks;
            const [first, ...rest] = list;
            if (!Array.isArray(first)) throw new Error("Rossz rész-bejegyzés.");
            const entry: unknown[] = first;
            return {...payload, chunks: [[entry[0], newToken()], ...rest]};
        });
        expect(failuresOf(await b.load())).toStrictEqual([{record: "chunk", problem: "version"}]);
    });

    it("egy hiányzó rész: B nem hiheti változatlannak - teljes betöltés, jelentés", async () => {
        const {name} = await filled(60);
        const {b} = await twoTabs(name);
        const [victim] = await recordsOf(name, "chunk");
        if (victim === undefined) throw new Error("Nincs rész.");
        await rawWrite(name, [{op: "delete", store: RECORD_STORE, key: validKey(victim.key)}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "chunk", problem: "missing"}]);
    });

    it("a beolvasott (változott) rész sérült: teljes betöltés, jelentés", async () => {
        const {name} = await filled(60);
        const {a, b} = await twoTabs(name);
        await write(a, changeOf("c2", [item(7, 700)]));
        const target = (await recordsOf(name, "chunk")).find(({key}) => indexOf(key) === chunkOf(itemId(7)));
        if (target === undefined) throw new Error("Nincs rész.");
        await rawWrite(name, [{op: "put", store: RECORD_STORE, key: validKey(target.key), value: flipped(target.value)}]);
        expect(failuresOf(await b.load())).toStrictEqual([{record: "chunk", problem: "gcm"}]);
    });
});

describe("részleges betöltés: írás a két olvasás között", () => {
    /* B kapcsolata: B minden RÖVID olvasása (meta, kulcsok, fej - a részleges betöltés első lépése) után a teszt
       közbeírhat. A teljes betöltés olvasása (`getAll`) nem ilyen, abba nem szúr közbe. */
    async function tabWithHook(name: string, after: () => Promise<void>): Promise<{b: SectionStore<QuoteContent>; shortReads: () => number}> {
        const base = await connect(name);
        let count = 0;
        const connection: Connection = {
            ...base,
            read: async (requests) => {
                const result = await base.read(requests);
                if (requests.length === 3 && requests[1]?.op === "getAllKeys" && requests[2]?.op === "get") {
                    count++;
                    await after();
                }
                return result;
            },
        };
        const {headKey, itemKey, sectionTagKey} = await keys;
        return {b: createIndexedDbStore(connection, {headKey, itemKey, sectionTagKey}, "test").section(section), shortReads: () => count};
    }

    it("A a két olvasás között ír: B újrakezdi, és a végén egyenértékű - A mindkét írását látja", async () => {
        const {name} = await filled(200);
        const a = await quotesOn(name);
        loaded(await a.load());
        let pending: (() => Promise<unknown>) | undefined;
        const {b, shortReads} = await tabWithHook(name, async () => {
            const step = pending;
            pending = undefined;
            await step?.();
        });
        loaded(await b.load());
        await write(a, changeOf("c2", [item(7, 700)]));
        pending = () => write(a, changeOf("c3", [item(8, 800)]));
        const {mirror} = await partialLoad(b);
        expect(shortReads()).toBe(2);
        expect(mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);
        expect(mirror.items.get(itemId(8))?.seq).toBe(800);
    });

    it("a két olvasás között törlés és bájtra azonos visszaírás (új korszak): B teljes betöltést végez, és utána írni is tud", async () => {
        const {name} = await filled(60);
        const a = await quotesOn(name);
        loaded(await a.load());
        let pending: (() => Promise<unknown>) | undefined;
        const {b} = await tabWithHook(name, async () => {
            const step = pending;
            pending = undefined;
            await step?.();
        });
        loaded(await b.load());
        // Egy változás előre, hogy B a második olvasásig jusson.
        await write(a, changeOf("c2", [item(7, 700)]));
        pending = async () => {
            const records = await rawRecords(name);
            expect(await (await storeOn(name)).clearAll()).toStrictEqual({kind: "cleared"});
            await rawWrite(name, records.map(({key, value}) => ({op: "put" as const, store: RECORD_STORE, key: validKey(key), value})));
        };
        const reloaded = loaded(await b.load());
        expect(reloaded.integrity).toStrictEqual({kind: "intact"});
        committed(await b.commit(reloaded.version, changeOf("b1", [item(70, 70)])));
    });

    it("A minden rövid olvasás után ír: háromszori újrakezdés után teljes betöltés - és az is pontos", async () => {
        const {name} = await filled(100);
        const a = await quotesOn(name);
        loaded(await a.load());
        let active = false;
        let next = 1000;
        const {b, shortReads} = await tabWithHook(name, async () => {
            if (active) await write(a, changeOf(`w${next}`, [item(1, next++)]));
        });
        loaded(await b.load());
        /* Egy írás előre, hogy B minden kísérlete a második olvasásig jusson (változatlan fejnél az első olvasás
           pillanatában semmi nem változott, és B joggal a meglévő tükrét adja). */
        await write(a, changeOf("c2", [item(7, 700)]));
        active = true;
        const {result, reads} = await readsDuring(() => b.load());
        active = false;
        expect(shortReads()).toBe(3);
        expect(reads.ranges).toBe(1);
        expect(loaded(result).mirror).toStrictEqual(loaded(await loadFresh(name)).mirror);
    });
});
