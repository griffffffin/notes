import {afterEach, describe, expect, it, vi} from "vitest";
import {fetchDeviceSecret} from "../deviceSecret";
import {deriveBrowserIdentity, deriveLocalKeys, importDerivationKey, type MasterKeyDerivation} from "../e2ee/localKeys";
import {itemId, quoteCase} from "../test/sectionFixtures";
import type {QuoteContent} from "../types/api";
import {loadBrowserSalt} from "./browserSalt";
import {deleteDatabase, openDatabase, type Connection} from "./idb";
import {LOCAL_SCHEMA, META_KEY, META_STORE} from "./indexedDbStore";
import {emptyMirror, type Change, type MirrorItem} from "./mirror";
import {openLocalStore, type LocalStoreOutcome} from "./openLocalStore";
import type {LoadResult, LocalStore, SectionStore, StoreVersion} from "./store";

/* A HELYI TÁR NYITÓJA - valódi böngészőkben (vitest.config.js, `browser` projekt). A szerver válaszát (az
   eszköz-titkot) a teszt adja; minden más valódi: a böngésző-só, a kulcsok levezetése és az IndexedDB.
   A böngésző-só modulja (browserSalt.ts) és az adatbázis-nyitás (idb.ts) a valódi kódot futtatja; az
   előbbi egy-egy tesztben más kimenetet ad, az utóbbin a teszt látja, milyen kapcsolatot kapott a nyitó. */

vi.mock(import("../deviceSecret"), () => ({fetchDeviceSecret: vi.fn()}));
vi.mock(import("./browserSalt"), async (importOriginal) => {
    const original = await importOriginal();
    return {...original, loadBrowserSalt: vi.fn(original.loadBrowserSalt)};
});
vi.mock(import("./idb"), async (importOriginal) => {
    const original = await importOriginal();
    return {...original, openDatabase: vi.fn(original.openDatabase)};
});

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
    for (let step = cleanup.pop(); step !== undefined; step = cleanup.pop()) await step();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
});

const secretBytes = (from: number): Uint8Array<ArrayBuffer> => Uint8Array.from({length: 32}, (_, index) => from + index);

/* A szerver: minden lekérés a titok egy friss másolatát adja (a nyitó a kapott bájtokat nullázza). */
function serverGives(secret: Uint8Array<ArrayBuffer>): void {
    vi.mocked(fetchDeviceSecret).mockImplementation(() => Promise.resolve({kind: "secret", secret: new Uint8Array(secret)}));
}

/* Egy fiók ebben a böngészőben: a mesterkulcsa, az eszköz-azonosítója és a helyi adatbázisa (a teszt
   végén törlődik). */
async function account(): Promise<{masterKey: Uint8Array<ArrayBuffer>; deviceId: string; databaseName: string}> {
    const masterKey = crypto.getRandomValues(new Uint8Array(32));
    const salt = await loadBrowserSalt();
    if (salt.kind !== "salt") throw new Error("Nincs böngésző-só.");
    const {deviceId, databaseName} = await deriveBrowserIdentity(await importDerivationKey(masterKey), salt.salt);
    cleanup.push(() => deleteDatabase(databaseName));
    return {masterKey, deviceId, databaseName};
}

/* A levezetés, ahogy a masterKeySession adja (`deriveFromMasterKey`) - itt a teszt saját kulcsából. A
   `lockedFrom`-adik hívástól `locked`-ot ad: a mesterkulcs a nyitás közben eltűnt (zárolás, kijelentkezés). */
function derivationOf(masterKey: Uint8Array<ArrayBuffer>, lockedFrom = Infinity): MasterKeyDerivation {
    let calls = 0;
    return async (derive) => (++calls >= lockedFrom
        ? {kind: "locked"}
        : {kind: "derived", value: await derive(await importDerivationKey(masterKey))});
}

async function open(masterKey: Uint8Array<ArrayBuffer>, signal = new AbortController().signal,
                    onLost: () => void = () => {}, lockedFrom = Infinity): Promise<LocalStoreOutcome> {
    const outcome = await openLocalStore(derivationOf(masterKey, lockedFrom), signal, onLost);
    if (outcome.kind === "disk" || outcome.kind === "memory") cleanup.push(() => outcome.store.close());
    return outcome;
}

function disk(outcome: LocalStoreOutcome): Extract<LocalStoreOutcome, {kind: "disk"}> {
    if (outcome.kind !== "disk") throw new Error(`Lemezes tár kellett volna: ${outcome.kind}`);
    return outcome;
}

/* Az adatbázis meta-rekordja, egy külön kapcsolaton, nyersen. */
async function rawMeta(databaseName: string): Promise<unknown> {
    const opened = await openDatabase(databaseName, LOCAL_SCHEMA, () => {});
    if (opened.kind !== "open") throw new Error(`A megnyitás nem sikerült: ${opened.reason}`);
    const read = await opened.connection.read([{op: "get", store: META_STORE, key: META_KEY}]);
    opened.connection.close();
    if (read.kind !== "read") throw new Error("Az olvasás nem sikerült.");
    return read.results[0];
}

/* A kapcsolat, amit a nyitó az adatbázishoz kapott (a megnyitások közül a nevével). */
function connectionOf(databaseName: string): Connection {
    const {calls, settledResults} = vi.mocked(openDatabase).mock;
    const index = calls.findIndex(([name]) => name === databaseName);
    const settled = settledResults[index];
    if (settled?.type !== "fulfilled" || settled.value.kind !== "open") throw new Error("A nyitó nem kapott kapcsolatot.");
    return settled.value.connection;
}

/* Egy bezárt kapcsolat minden művelete `InvalidStateError` (idb.ts): így látszik, hogy a nyitó elengedte. */
const isClosed = async (connection: Connection): Promise<boolean> => {
    const read = await connection.read([{op: "get", store: META_STORE, key: META_KEY}]);
    return read.kind === "unavailable" && read.reason === "InvalidStateError";
};

const databaseExists = async (databaseName: string): Promise<boolean> =>
    (await indexedDB.databases()).some(({name}) => name === databaseName);

/* Egy újabb kódot futtató lap: magasabb verzióval nyitja az adatbázist. Ha nálunk még nyitva van egy
   kapcsolat, az ettől bezárul (idb.ts), és a nyitó - ha a tárat már átadta - szól (`onLost`). */
async function newerTabOpens(databaseName: string): Promise<void> {
    const newer = await openDatabase(databaseName, {version: LOCAL_SCHEMA.version + 1, stores: LOCAL_SCHEMA.stores}, () => {});
    if (newer.kind !== "open") throw new Error(`A megnyitás nem sikerült: ${newer.reason}`);
    newer.connection.close();
}

/* Egy böngésző-képesség eltüntetése a teszt idejére: a tulajdonságot a gazdájáról (az objektumról vagy a
   prototípusáról) töröljük, és utána visszatesszük. */
function hide(target: object, key: string): void {
    let owner: object | null = target;
    while (owner !== null && !Object.hasOwn(owner, key)) owner = Reflect.getPrototypeOf(owner);
    if (owner === null) throw new Error(`Nincs ilyen tulajdonság: ${key}`);
    const holder = owner;
    const descriptor = Object.getOwnPropertyDescriptor(holder, key);
    if (descriptor === undefined || !Reflect.deleteProperty(holder, key)) throw new Error(`Nem törölhető: ${key}`);
    cleanup.push(() => Object.defineProperty(holder, key, descriptor));
}

const section = quoteCase.section;
const item = (n: number): MirrorItem<QuoteContent> =>
    ({_id: itemId(n), order: n, seq: n, content: quoteCase.content(n), damage: undefined, confirmed: true});
const changeOf = (put: MirrorItem<QuoteContent>[]): Change<QuoteContent> =>
    ({cursor: "c1", complete: true, put, remove: [], contentChanged: put.map(({_id}) => _id), done: true});

function loaded<T>(result: LoadResult<T>): Extract<LoadResult<T>, {kind: "loaded"}> {
    if (result.kind !== "loaded") throw new Error(`A betöltésnek sikerülnie kellett volna: ${result.reason}`);
    return result;
}

/* Egy tár idézet-kezelője. Tárolónként egy kezelő lehet (store.ts `SectionStore`), ezért a tesztek a tárhoz
   tartozót innen kérik, nem újat minden hívásnál. */
const handles = new WeakMap<LocalStore, SectionStore<QuoteContent>>();
function quotesOf(store: LocalStore): SectionStore<QuoteContent> {
    let handle = handles.get(store);
    if (handle === undefined) {
        handle = store.section(section);
        handles.set(store, handle);
    }
    return handle;
}

async function write(store: LocalStore, put: MirrorItem<QuoteContent>[]): Promise<StoreVersion> {
    const quotes = quotesOf(store);
    const result = await quotes.commit(loaded(await quotes.load()).version, changeOf(put));
    if (result.kind !== "committed") throw new Error(`A commitnak sikerülnie kellett volna: ${result.kind}`);
    return result.version;
}

const ids = async (store: LocalStore): Promise<string[]> => [...loaded(await quotesOf(store).load()).mirror.items.keys()];

describe("a lánc: só, azonosító, eszköz-titok, kulcsok, adatbázis", () => {
    it("első nyitás: lemezes tár egy új adatbázisban; a titkot a sóból és a mesterkulcsból számolt azonosítóval kéri", async () => {
        const {masterKey, deviceId, databaseName} = await account();
        serverGives(secretBytes(1));
        const controller = new AbortController();
        expect(disk(await open(masterKey, controller.signal)).reset).toBe("missing");
        expect(vi.mocked(fetchDeviceSecret)).toHaveBeenCalledExactlyOnceWith(deviceId, controller.signal);
        /* Az adatbázis neve a sóból jön, az ujjlenyomat a titokból: ugyanaz, amit a levezetés ad. */
        const {fingerprint} = await deriveLocalKeys(await importDerivationKey(masterKey), secretBytes(1));
        expect(await rawMeta(databaseName)).toMatchObject({fingerprint});
    });

    it("a tartalom megmarad a következő nyitásig, ha a titok ugyanaz (nincs törlés)", async () => {
        const {masterKey} = await account();
        serverGives(secretBytes(1));
        const first = disk(await open(masterKey));
        await write(first.store, [item(1)]);
        first.store.close();

        const second = disk(await open(masterKey));
        expect(second.reset).toBeUndefined();
        expect(await ids(second.store)).toStrictEqual([itemId(1)]);
    });

    it("cserélt eszköz-titok: a régi tartalom törlődik (replaced), és a régi kulcsokkal nyitott tár félreáll", async () => {
        const {masterKey} = await account();
        serverGives(secretBytes(1));
        const old = disk(await open(masterKey));
        await write(old.store, [item(1)]);

        serverGives(secretBytes(2));
        const renewed = disk(await open(masterKey));
        expect(renewed.reset).toBe("replaced");
        expect(loaded(await quotesOf(renewed.store).load()).mirror).toStrictEqual(emptyMirror());
        expect(await quotesOf(old.store).load()).toStrictEqual({kind: "unavailable", reason: "meta-replaced"});
    });

    /* A kiadott titkok listája: a teszt a nyitó után megnézi, mi maradt a bájtjaikban. */
    function serverGivesTracked(): Uint8Array[] {
        const given: Uint8Array[] = [];
        vi.mocked(fetchDeviceSecret).mockImplementation(() => {
            const secret = secretBytes(1);
            given.push(secret);
            return Promise.resolve({kind: "secret", secret});
        });
        return given;
    }

    it("a titok bájtjai a kulcsok levezetése után nullák", async () => {
        const {masterKey} = await account();
        const given = serverGivesTracked();
        disk(await open(masterKey));
        expect(given).toStrictEqual([new Uint8Array(32)]);
    });

    it("a titok bájtjai akkor is nullák, ha a kulcsok levezetése hibával áll meg", async () => {
        const {masterKey} = await account();
        const given = serverGivesTracked();
        const spy = vi.spyOn(crypto.subtle, "deriveKey").mockRejectedValueOnce(new DOMException("Utánzott hiba.", "OperationError"));
        try {
            await expect(open(masterKey)).rejects.toThrow("Utánzott hiba.");
        } finally {
            spy.mockRestore();
        }
        expect(given).toStrictEqual([new Uint8Array(32)]);
    });

    it("két fiók egy böngészőben: külön adatbázis, egymás tartalmát nem látják", async () => {
        const first = await account();
        const second = await account();
        expect(first.databaseName).not.toBe(second.databaseName);
        serverGives(secretBytes(1));
        await write(disk(await open(first.masterKey)).store, [item(1)]);

        const other = disk(await open(second.masterKey));
        expect(other.reset).toBe("missing");
        expect(await ids(other.store)).toStrictEqual([]);
    });
});

describe("memória-mód: ha nincs lemezes tár, a munka akkor is folyik", () => {
    const capabilities: [string, () => void, string][] = [
        ["nem biztonságos kontextus (nincs WebCrypto, nincs Web Locks)", () => vi.stubGlobal("isSecureContext", false), "insecure-context"],
        ["nincs IndexedDB", () => hide(globalThis, "indexedDB"), "no-indexeddb"],
        ["nincs Web Locks", () => hide(navigator, "locks"), "no-web-locks"],
    ];
    it.each(capabilities)("%s: memória-mód, és sem só, sem titok-kérés nem indul", async (_, remove, reason) => {
        remove();
        const outcome = await open(crypto.getRandomValues(new Uint8Array(32)));
        expect(outcome).toMatchObject({kind: "memory", reason});
        expect(vi.mocked(loadBrowserSalt)).not.toHaveBeenCalled();
        expect(vi.mocked(fetchDeviceSecret)).not.toHaveBeenCalled();
    });

    it("a memória-tár használható", async () => {
        vi.stubGlobal("isSecureContext", false);
        const outcome = await open(crypto.getRandomValues(new Uint8Array(32)));
        if (outcome.kind !== "memory") throw new Error("Memória-mód kellett volna.");
        await write(outcome.store, [item(1)]);
        expect(await ids(outcome.store)).toStrictEqual([itemId(1)]);
    });

    it("a böngésző-só nem érhető el: memória-mód, titok-kérés nélkül", async () => {
        vi.mocked(loadBrowserSalt).mockResolvedValueOnce({kind: "unavailable", reason: "lock-timeout"});
        expect(await open(crypto.getRandomValues(new Uint8Array(32)))).toMatchObject({kind: "memory", reason: "salt:lock-timeout"});
        expect(vi.mocked(fetchDeviceSecret)).not.toHaveBeenCalled();
    });

    it("az eszköz-titok nem érhető el: memória-mód, és adatbázis sem jön létre", async () => {
        const {masterKey, databaseName} = await account();
        vi.mocked(fetchDeviceSecret).mockResolvedValue({kind: "unavailable"});
        expect(await open(masterKey)).toMatchObject({kind: "memory", reason: "device-secret"});
        expect(await databaseExists(databaseName)).toBe(false);
    });

    it("az adatbázist egy újabb kód már magasabb verzióra vitte: memória-mód (VersionError)", async () => {
        const {masterKey, databaseName} = await account();
        await newerTabOpens(databaseName);
        serverGives(secretBytes(1));
        expect(await open(masterKey)).toMatchObject({kind: "memory", reason: "database:VersionError"});
    });

    it("az előkészítés nem írható (tele a kvóta): memória-mód, és a megnyitott kapcsolat bezárul", async () => {
        const {masterKey, databaseName} = await account();
        serverGives(secretBytes(1));
        const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementationOnce(() => {
            throw new DOMException("A kvóta betelt (utánzat).", "QuotaExceededError");
        });
        try {
            expect(await open(masterKey)).toMatchObject({kind: "memory", reason: "database:QuotaExceededError"});
        } finally {
            spy.mockRestore();
        }
        expect(await isClosed(connectionOf(databaseName))).toBe(true);
    });

    it("a kapcsolat még a nyitás közben elveszik: memória-mód, a kapcsolat bezárul, és az onLost nem szól", async () => {
        const {masterKey, databaseName} = await account();
        serverGives(secretBytes(1));
        /* A böngésző a megnyitás után rögtön jelzi az elvesztést (egy újabb kódú lap épp akkor vált verziót). */
        const realOpen = vi.mocked(openDatabase).getMockImplementation();
        if (realOpen === undefined) throw new Error("Nincs valódi openDatabase.");
        vi.mocked(openDatabase).mockImplementation(async (name, schema, lost, graceMs) => {
            const outcome = await realOpen(name, schema, lost, graceMs);
            if (name === databaseName) lost();
            return outcome;
        });
        cleanup.push(() => vi.mocked(openDatabase).mockImplementation(realOpen));

        const onLost = vi.fn();
        expect(await open(masterKey, undefined, onLost)).toMatchObject({kind: "memory", reason: "database:lost"});
        expect(await isClosed(connectionOf(databaseName))).toBe(true);
        expect(onLost).not.toHaveBeenCalled();
    });
});

describe("munkamenet-vég és lemondás", () => {
    it("a munkamenet véget ért (401): sessionEnded, és adatbázis nem jön létre", async () => {
        const {masterKey, databaseName} = await account();
        vi.mocked(fetchDeviceSecret).mockResolvedValue({kind: "sessionEnded"});
        expect(await open(masterKey)).toStrictEqual({kind: "sessionEnded"});
        expect(await databaseExists(databaseName)).toBe(false);
    });

    it("lemondás a titok lekérése közben: aborted, és adatbázis nem jön létre", async () => {
        const {masterKey, databaseName} = await account();
        vi.mocked(fetchDeviceSecret).mockResolvedValue({kind: "aborted"});
        expect(await open(masterKey)).toStrictEqual({kind: "aborted"});
        expect(await databaseExists(databaseName)).toBe(false);
    });

    it("a mesterkulcs az azonosító levezetése közben eltűnik: aborted, titkot sem kér, adatbázis sem jön létre", async () => {
        const {masterKey, databaseName} = await account();
        serverGives(secretBytes(1));
        expect(await open(masterKey, undefined, undefined, 1)).toStrictEqual({kind: "aborted"});
        expect(vi.mocked(fetchDeviceSecret)).not.toHaveBeenCalled();
        expect(await databaseExists(databaseName)).toBe(false);
    });

    it("a mesterkulcs a tár kulcsainak levezetése közben eltűnik: aborted, a titok nullázva, adatbázis nem jön létre", async () => {
        const {masterKey, databaseName} = await account();
        const secret = secretBytes(1);
        vi.mocked(fetchDeviceSecret).mockResolvedValue({kind: "secret", secret});
        expect(await open(masterKey, undefined, undefined, 2)).toStrictEqual({kind: "aborted"});
        expect(secret.every((byte) => byte === 0)).toBe(true);
        expect(await databaseExists(databaseName)).toBe(false);
    });

    it("lemondás a titok megérkezése után: aborted, és a megnyitott kapcsolat bezárul", async () => {
        const {masterKey, databaseName} = await account();
        const controller = new AbortController();
        vi.mocked(fetchDeviceSecret).mockImplementation(() => {
            controller.abort();
            return Promise.resolve({kind: "secret", secret: secretBytes(1)});
        });
        expect(await open(masterKey, controller.signal)).toStrictEqual({kind: "aborted"});
        expect(await isClosed(connectionOf(databaseName))).toBe(true);
    });
});

describe("a kapcsolat elvesztése", () => {
    it("egy újabb kódú lap verzióváltása: az onLost szól, és a tár utána unavailable", async () => {
        const {masterKey, databaseName} = await account();
        serverGives(secretBytes(1));
        const onLost = vi.fn();
        const {store} = disk(await open(masterKey, undefined, onLost));
        await newerTabOpens(databaseName);
        expect(onLost).toHaveBeenCalledOnce();
        expect((await quotesOf(store).load()).kind).toBe("unavailable");
    });
});
