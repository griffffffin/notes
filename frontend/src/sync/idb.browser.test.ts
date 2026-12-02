import {afterEach, describe, expect, it, vi} from "vitest";
import {cdp, server} from "vitest/browser";
import {deleteDatabase, openDatabase, type Connection, type Schema, type WriteOp} from "./idb";

/* AZ INDEXEDDB-RÉTEG tesztjei - valódi böngészőkben (vitest.config.js, `browser` projekt), mert az
   IndexedDB viselkedése (a tranzakciók élettartama, a hibák, a kvóta) motoronként eltérhet, és a
   jsdom-ban nincs is IndexedDB. Minden teszt minden motorban fut, kivéve kettőt, ami a Chrome
   fejlesztői protokollját (CDP) használja: a kvóta szűkítését és az oldal adatainak törlését a
   böngésző kívülről csak így engedi, és CDP csak a Chromiumban van.

   Minden teszt saját, egyedi nevű adatbázist kap, és utána bezárja és törli - a tesztek nem
   látják egymás adatait. */

const SCHEMA: Schema = {version: 1, stores: ["records", "meta"]};
const EVERYTHING = IDBKeyRange.lowerBound(-Infinity); // minden kulcs: a szám a legkisebb kulcs-fajta
const SHORT_GRACE_MS = 50;
const ON_CHROMIUM = server.browser === "chromium";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    // Fordított sorrendben: előbb a kapcsolatok zárulnak, utána törlődnek az adatbázisok.
    for (let step = cleanup.pop(); step !== undefined; step = cleanup.pop()) await step();
});

const uniqueName = (): string => `idb-test-${crypto.randomUUID()}`;

async function open(name: string, schema: Schema = SCHEMA, onLost: () => void = () => {}): Promise<Connection> {
    const outcome = await openDatabase(name, schema, onLost);
    if (outcome.kind !== "open") throw new Error(`A megnyitás nem sikerült: ${outcome.reason}`);
    cleanup.push(() => outcome.connection.close());
    return outcome.connection;
}

async function fresh(onLost?: () => void): Promise<{name: string; connection: Connection}> {
    const name = uniqueName();
    cleanup.push(() => deleteDatabase(name));
    return {name, connection: await open(name, SCHEMA, onLost)};
}

/* Egy tároló teljes tartalma [kulcs, érték] párokban - egy tranzakcióból. */
async function contents(connection: Connection, store: string): Promise<unknown[]> {
    const outcome = await connection.read([
        {op: "getAllKeys", store, range: EVERYTHING},
        {op: "getAll", store, range: EVERYTHING},
    ]);
    if (outcome.kind !== "read") throw new Error(`Az olvasás nem sikerült: ${outcome.reason}`);
    const [keys, values] = outcome.results;
    if (!Array.isArray(keys) || !Array.isArray(values)) throw new Error("A getAll/getAllKeys nem tömböt adott.");
    return keys.map((key: unknown, index) => [key, values[index]]);
}

const put = (key: IDBValidKey, value: unknown, store = "records"): WriteOp => ({op: "put", store, key, value});

/* Egy nyers, versionchange-kezelő NÉLKÜLI kapcsolat - mint egy lefagyasztott vagy régi kódot futtató
   lap, ami nem enged a verzióváltásnak. Az `oldVersion` megmutatja, létezett-e már az adatbázis. */
function rawOpen(name: string, version: number): Promise<{db: IDBDatabase; oldVersion: number}> {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(name, version);
        let oldVersion = version;
        request.onupgradeneeded = (event) => {
            oldVersion = event.oldVersion;
            request.result.createObjectStore("records");
        };
        request.onsuccess = () => resolve({db: request.result, oldVersion});
        request.onerror = () => reject(request.error);
    });
}

describe("írás és olvasás", () => {
    it("a kész műveletlista beíródik, és egy tranzakcióban, kulcs-tartománnyal visszaolvasható", async () => {
        const {connection} = await fresh();
        expect(await connection.write([], [
            put(["a", 1], {n: 1}),
            put(["a", 2], {n: 2}),
            put(["b", 1], {n: 3}),
            put("meta", {token: "t1"}, "meta"),
        ])).toStrictEqual({kind: "committed"});
        expect(await connection.write([], [{op: "delete", store: "records", key: ["a", 2]}]))
            .toStrictEqual({kind: "committed"});

        // Egy szekció összes rekordja: az ["a"] előtag alatti tartomány (a tömb a szövegnél nagyobb kulcs).
        const section = IDBKeyRange.bound(["a"], ["a", []]);
        expect(await connection.read([
            {op: "get", store: "meta", key: "meta"},
            {op: "getAllKeys", store: "records", range: section},
            {op: "getAll", store: "records", range: section},
            {op: "get", store: "records", key: "nincs-ilyen"},
        ])).toStrictEqual({kind: "read", results: [{token: "t1"}, [["a", 1]], [{n: 1}], undefined]});
    });

    it("a clear egy tárolót ürít, a többit nem érinti", async () => {
        const {connection} = await fresh();
        await connection.write([], [put("x", {n: 1}), put("meta", {token: "t"}, "meta")]);
        expect(await connection.write([], [{op: "clear", store: "records"}])).toStrictEqual({kind: "committed"});
        expect(await contents(connection, "records")).toStrictEqual([]);
        expect(await contents(connection, "meta")).toStrictEqual([["meta", {token: "t"}]]);
    });
});

describe("mind-vagy-semmi", () => {
    it("ha a lista egy művelete bukik (add foglalt kulcsra), az előtte álló írások sem maradnak meg: conflict", async () => {
        const {connection} = await fresh();
        await connection.write([], [put("taken", {n: 0})]);
        expect(await connection.write([], [
            put("first", {n: 1}),
            put("meta", {token: "t"}, "meta"),
            {op: "add", store: "records", key: "taken", value: {n: 2}},
        ])).toStrictEqual({kind: "conflict"});
        expect(await contents(connection, "records")).toStrictEqual([["taken", {n: 0}]]);
        expect(await contents(connection, "meta")).toStrictEqual([]);
    });

    it("az add szabad kulcsra beír", async () => {
        const {connection} = await fresh();
        expect(await connection.write([], [{op: "add", store: "records", key: "new", value: {n: 1}}]))
            .toStrictEqual({kind: "committed"});
        expect(await contents(connection, "records")).toStrictEqual([["new", {n: 1}]]);
    });
});

describe("feltételes írás (CAS)", () => {
    it("egyező token mellett ír", async () => {
        const {connection} = await fresh();
        await connection.write([], [put("meta", {token: "v1"}, "meta")]);
        expect(await connection.write([{store: "meta", key: "meta", token: "v1"}],
            [put("meta", {token: "v2"}, "meta"), put("x", {n: 1})])).toStrictEqual({kind: "committed"});
        expect(await contents(connection, "meta")).toStrictEqual([["meta", {token: "v2"}]]);
        expect(await contents(connection, "records")).toStrictEqual([["x", {n: 1}]]);
    });

    it("eltérő token mellett conflict, és semmi nem íródik", async () => {
        const {connection} = await fresh();
        await connection.write([], [put("meta", {token: "v1"}, "meta")]);
        expect(await connection.write([{store: "meta", key: "meta", token: "régi"}],
            [put("meta", {token: "v2"}, "meta"), put("x", {n: 1})])).toStrictEqual({kind: "conflict"});
        expect(await contents(connection, "meta")).toStrictEqual([["meta", {token: "v1"}]]);
        expect(await contents(connection, "records")).toStrictEqual([]);
    });

    it("a „nincs rekord” feltétel: hiányzó kulcsra ír, meglévőre conflict", async () => {
        const {connection} = await fresh();
        const absent = {store: "meta", key: "meta", token: undefined};
        expect(await connection.write([absent], [put("meta", {token: "v1"}, "meta")])).toStrictEqual({kind: "committed"});
        expect(await connection.write([absent], [put("meta", {token: "v2"}, "meta")])).toStrictEqual({kind: "conflict"});
        expect(await contents(connection, "meta")).toStrictEqual([["meta", {token: "v1"}]]);
    });

    it("egy más alakú rekord (sérült, régi formátumú) egyik feltételt sem teljesíti", async () => {
        const {connection} = await fresh();
        for (const malformed of ["v1", {version: "v1"}, {token: 1}, null]) {
            await connection.write([], [put("meta", malformed, "meta")]);
            expect(await connection.write([{store: "meta", key: "meta", token: "v1"}], [put("x", {n: 1})]))
                .toStrictEqual({kind: "conflict"});
            expect(await connection.write([{store: "meta", key: "meta", token: undefined}], [put("x", {n: 1})]))
                .toStrictEqual({kind: "conflict"});
        }
        expect(await contents(connection, "records")).toStrictEqual([]);
    });

    it("több feltétel: ha bármelyik nem teljesül, semmi nem íródik", async () => {
        const {connection} = await fresh();
        await connection.write([], [put("meta", {token: "e1"}, "meta"), put("head", {token: "h1"})]);
        expect(await connection.write(
            [{store: "meta", key: "meta", token: "e1"}, {store: "records", key: "head", token: "más"}],
            [put("head", {token: "h2"}), put("x", {n: 1})])).toStrictEqual({kind: "conflict"});
        expect(await contents(connection, "records")).toStrictEqual([["head", {token: "h1"}]]);
        /* Mindkét feltétel teljesül: a műveletek pontosan EGYSZER futnak (egy `add` a második
           futáskor foglalt kulcsra esne, és az egész írás conflict lenne). */
        expect(await connection.write(
            [{store: "meta", key: "meta", token: "e1"}, {store: "records", key: "head", token: "h1"}],
            [put("head", {token: "h2"}), {op: "add", store: "records", key: "once", value: {n: 1}}]))
            .toStrictEqual({kind: "committed"});
    });

    it("a feltételt az ÍRÓ tranzakció olvassa: két kapcsolat egyszerre ugyanarra a tokenre - pontosan egy megy át", async () => {
        const {name, connection} = await fresh();
        const other = await open(name);
        await connection.write([], [put("head", {token: "v1"})]);
        const expect1 = [{store: "records", key: "head", token: "v1"}];
        const outcomes = await Promise.all([
            connection.write(expect1, [put("head", {token: "a"})]),
            other.write(expect1, [put("head", {token: "b"})]),
        ]);
        expect(outcomes.map(({kind}) => kind).sort()).toStrictEqual(["committed", "conflict"]);
    });
});

describe("a programozói hiba hangos - és akkor sem marad félbeírt állapot", () => {
    it("érvénytelen kulcs (NaN) a lista közepén: az ígéret elutasítva (DataError), az előző put sem marad meg", async () => {
        const {connection} = await fresh();
        await expect(connection.write([], [put("first", {n: 1}), put(Number.NaN, {n: 2})]))
            .rejects.toMatchObject({name: "DataError"});
        expect(await contents(connection, "records")).toStrictEqual([]);
    });

    it("undefined érték: elutasítva (TypeError), semmi nem íródik - a „nincs rekord” feltételt is teljesítené", async () => {
        const {connection} = await fresh();
        await expect(connection.write([], [put("first", {n: 1}), put("second", undefined)]))
            .rejects.toThrow(TypeError);
        expect(await contents(connection, "records")).toStrictEqual([]);
    });

    it("érvénytelen kulcs egy FELTÉTELBEN is elutasítás, nem conflict", async () => {
        const {connection} = await fresh();
        await expect(connection.write([{store: "meta", key: Number.NaN, token: "t"}], [put("x", {n: 1})]))
            .rejects.toMatchObject({name: "DataError"});
        expect(await contents(connection, "records")).toStrictEqual([]);
    });

    it("ismeretlen tároló: írásnál és olvasásnál is elutasítás (NotFoundError), nem unavailable", async () => {
        const {connection} = await fresh();
        await expect(connection.write([], [put("x", {n: 1}, "nincs-ilyen")])).rejects.toMatchObject({name: "NotFoundError"});
        await expect(connection.read([{op: "get", store: "nincs-ilyen", key: "x"}])).rejects.toMatchObject({name: "NotFoundError"});
    });

    it("érvénytelen kulcs olvasásnál: elutasítás", async () => {
        const {connection} = await fresh();
        await expect(connection.read([{op: "get", store: "records", key: Number.NaN}])).rejects.toMatchObject({name: "DataError"});
    });
});

describe("a kapcsolat élettartama", () => {
    it("a saját zárás után minden művelet unavailable, és az onLost nem hívódik", async () => {
        let lost = 0;
        const {connection} = await fresh(() => {
            lost++;
        });
        connection.close();
        expect(await connection.write([], [put("x", {n: 1})])).toStrictEqual({kind: "unavailable", reason: "InvalidStateError"});
        expect(await connection.read([{op: "get", store: "records", key: "x"}]))
            .toStrictEqual({kind: "unavailable", reason: "InvalidStateError"});
        expect(lost).toBe(0);
    });

    it("egy másik kapcsolat verzióváltása: a miénk azonnal zár (a másik nem blokkolódik), szól, és a régi adat eldobva", async () => {
        let lost = 0;
        const {name, connection} = await fresh(() => {
            lost++;
        });
        await connection.write([], [put("x", {n: 1})]);
        const newer = await open(name, {version: 2, stores: ["records"]});
        expect(lost).toBe(1);
        expect(await connection.write([], [put("y", {n: 2})])).toStrictEqual({kind: "unavailable", reason: "InvalidStateError"});
        // A sémaváltás mindent eldobott: a gyorsítótár a szerverről újraépül, nem alakítjuk át.
        expect(await contents(newer, "records")).toStrictEqual([]);
    });

    it("egy régi kódot futtató lap egy újabb verziójú adatbázist nem nyithat meg: unavailable (VersionError)", async () => {
        const {name} = await fresh();
        await open(name, {version: 2, stores: ["records"]});
        expect(await openDatabase(name, SCHEMA, () => {})).toStrictEqual({kind: "unavailable", reason: "VersionError"});
    });

    // CDP-t igényel (l. fent): csak Chromiumban.
    it.runIf(ON_CHROMIUM)("ha a böngésző zárja be a kapcsolatot (az oldal adatainak törlése), az onLost szól", async () => {
        let lost = 0;
        await fresh(() => {
            lost++;
        });
        await cdp().send("Storage.clearDataForOrigin", {origin: location.origin, storageTypes: "indexeddb"});
        await expect.poll(() => lost).toBe(1);
    });
});

describe("blokkolás: egy kapcsolat, ami nem enged a verzióváltásnak", () => {
    it("blokkolt megnyitás: a türelmi idő után unavailable, és a később megnyílt kapcsolatot azonnal bezárja", async () => {
        const name = uniqueName();
        cleanup.push(() => deleteDatabase(name));
        const {db: blocker} = await rawOpen(name, 1);
        cleanup.push(() => blocker.close());

        expect(await openDatabase(name, {version: 2, stores: ["records"]}, () => {}, SHORT_GRACE_MS))
            .toStrictEqual({kind: "unavailable", reason: "blocked"});
        blocker.close();
        // A függő megnyitás most végigmegy - ha a késve jött kapcsolat nyitva maradna, ez a törlés
        // blokkolódna, és unavailable lenne.
        expect(await deleteDatabase(name, SHORT_GRACE_MS)).toStrictEqual({kind: "deleted"});
    });

    it("blokkolt törlés: a türelmi idő után unavailable, és a blokkoló zárásakor végbemegy", async () => {
        const name = uniqueName();
        cleanup.push(() => deleteDatabase(name));
        const {db: blocker} = await rawOpen(name, 1);
        cleanup.push(() => blocker.close());

        expect(await deleteDatabase(name, SHORT_GRACE_MS)).toStrictEqual({kind: "unavailable", reason: "blocked"});
        blocker.close();
        // Egy új megnyitás a függő törlés UTÁN sorakozik: ha a törlés végbement, az adatbázis új.
        const {db: reopened, oldVersion} = await rawOpen(name, 1);
        reopened.close();
        expect(oldVersion).toBe(0);
    });

    it("a törlés a mi kapcsolatunkat lezárja (versionchange), és nem blokkolódik", async () => {
        let lost = 0;
        const {name, connection} = await fresh(() => {
            lost++;
        });
        await connection.write([], [put("x", {n: 1})]);
        expect(await deleteDatabase(name, SHORT_GRACE_MS)).toStrictEqual({kind: "deleted"});
        expect(lost).toBe(1);
    });
});

describe("tartósság", () => {
    it("az írás kimondottan relaxed-et kér (nem a böngésző alapértékén múlik), kérésre strict-et", async () => {
        const {connection} = await fresh();
        const spy = vi.spyOn(IDBDatabase.prototype, "transaction");
        try {
            await connection.write([], [put("a", {n: 1})]);
            await connection.write([], [put("b", {n: 2})], "strict");
            expect(spy.mock.calls.map(([, mode, options]) => [mode, options?.durability]))
                .toStrictEqual([["readwrite", "relaxed"], ["readwrite", "strict"]]);
            /* Ahol a motor a kérést vissza is mutatja, ott azt is nézzük: nem csak megkapta, el is
               fogadta. (Egy motor, amelyik nem ismeri, a saját alapértékét használja.) */
            if ("durability" in IDBTransaction.prototype)
                expect(spy.mock.results.map(({value}) => value.durability)).toStrictEqual(["relaxed", "strict"]);
        } finally {
            spy.mockRestore();
        }
    });
});

describe("kvóta", () => {
    it("ha egy motor a kvóta-hibát már a kérés kiadásakor dobja, az is unavailable, és semmi nem íródik", async () => {
        const {connection} = await fresh();
        // A kiadáskor dobott kvóta-hiba utánzata: a második művelet put-ját egyszer egy DOMException váltja.
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await connection.write([], [{op: "add", store: "records", key: "first", value: {n: 1}}, put("second", {n: 2})]))
                .toStrictEqual({kind: "unavailable", reason: "QuotaExceededError"});
            expect(spy).toHaveBeenCalledTimes(1);
        } finally {
            spy.mockRestore();
        }
        expect(await contents(connection, "records")).toStrictEqual([]);
    });

    // CDP-t igényel (l. fent): csak Chromiumban.
    it.runIf(ON_CHROMIUM)("tele a kvóta: unavailable (QuotaExceededError), és a lista semmi része nem íródik be", async () => {
        const session = cdp();
        /* TISZTA INDULÁS. MÉRVE (2026-11-26, Chromium 156): a kvóta-szűkítés hatástalan volt, ha
           előtte ugyanebben a futásban más tesztek írtak - magában, vagy az origin IndexedDB-jének
           törlése után viszont hatott. A böngésző a még szabad helyet láthatóan egy ideig maga
           tartja számon, és egy korábbi lekérdezés eredményéből enged. A törlés ezt is eldobja. (A
           fájlok egymás után futnak, l. vitest.config.js; a többi teszt a saját adatbázisát már
           törölte, tehát itt csak üres helyet takarítunk.) */
        await session.send("Storage.clearDataForOrigin", {origin: location.origin, storageTypes: "indexeddb"});
        const {connection} = await fresh();
        // A használatot a CDP-től kérdezzük, nem a laptól: a `navigator.storage.estimate()` kvótája
        // adatvédelmi okból nem a valódi (MÉRVE: a lap 10 GiB-ot lát, a CDP ~0,5 GB-ot).
        const {usage} = await session.send("Storage.getUsageAndQuota", {origin: location.origin});
        // A kvótát a mostani használat fölé 1 MB-tal szűkítjük, és 4 MB-ot írunk. Véletlen bájtokkal,
        // mert a tömöríthető adatot a böngésző kisebben tárolhatja.
        await session.send("Storage.overrideQuotaForOrigin", {origin: location.origin, quotaSize: usage + 1024 * 1024});
        try {
            const big = new Uint8Array(4 * 1024 * 1024);
            for (let offset = 0; offset < big.length; offset += 65536) crypto.getRandomValues(big.subarray(offset, offset + 65536));
            expect(await connection.write([], [put("small", {n: 1}), put("big", big)]))
                .toStrictEqual({kind: "unavailable", reason: "QuotaExceededError"});
            expect(await contents(connection, "records")).toStrictEqual([]);
        } finally {
            // Paraméter nélkül a böngésző a saját kvótájára áll vissza.
            await session.send("Storage.overrideQuotaForOrigin", {origin: location.origin});
        }
    });
});
