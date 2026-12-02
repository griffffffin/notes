/* AZ INDEXEDDB VÉKONY RÉTEGE - megnyitás, olvasás és mind-vagy-semmi írás (E2EE.md 6.6 F3b-2).

   MI AZ INDEXEDDB. A böngésző beépített, tartós adatbázisa. Originenként (séma + gép + port) külön
   névtér, benne nevesített adatbázisok, azokban „object store"-ok (táblaszerű tárolók), bennük
   kulcs szerint RENDEZETT rekordok. A kulcs lehet szám, szöveg vagy ezekből álló tömb; a tömböt
   elemenként hasonlítja össze, ezért egy közös előtagú kulcscsoport (pl. egy szekció összes
   rekordja) egyetlen kulcs-tartománnyal kiolvasható. Minden olvasás és írás TRANZAKCIÓBAN fut, és
   egy író (`readwrite`) tranzakció mind-vagy-semmi: vagy minden kérése beíródik, vagy egyik sem.

   A CSAPDA, AMIT EZ A RÉTEG SZERKEZETBŐL ZÁR KI. Egy tranzakció csak addig él, amíg a kérései
   egymás után érkeznek: ha a kód közben máshol várakozik (`await` egy titkosításra, egy
   időzítőre), a böngésző a tranzakciót lezárja, és a következő kérés `TransactionInactiveError`-ral
   bukik - az előtte kiadottak viszont beíródnak. Félbeírt állapot, hibaüzenet nélkül a hívónál.
   Hogy MIKOR zár, az időzítés kérdése, és a környezetek ellentétesen térnek el (MÉRVE 2026-10-23:
   a Chromium egy `setTimeout(0)` után zárt, egy 278 ms-os titkosítás után még nem; a
   fake-indexeddb épp fordítva), tehát teszttel nem fogható meg megbízhatóan. Ezért itt az írás
   KÉSZ MŰVELETLISTÁT kap - adatot, nem függvényt: a tranzakció közben nincs hova `await`-et írni,
   és minden titkosítás az írás ELŐTT történik. Az adatbázis-objektum sem jön ki ebből a modulból
   (csak a `Connection` felülete), így máshol sem nyitható callbackes tranzakció.

   A FELTÉTELES ÍRÁS (CAS - „összehasonlít és cserél"). Az írás feltételeket is kaphat: egy-egy
   rekordnak az írás pillanatában egy adott `token`-t kell hordoznia, vagy hiányoznia kell. A
   feltételt ugyanabban a tranzakcióban olvassuk, amelyik ír - közben más nem írhat oda (az
   IndexedDB az átfedő írókat sorba állítja). Így két lap nem írhatja felül vakon egymás
   változását: aki elavult állapotból számolt, `conflict`-ot kap, és újraolvas. A feltétel is adat.

   A KIMENETEK ÉRTÉKEK, ahol a hívó MÁSHOGY lép:
     - `committed`: minden művelet beíródott;
     - `conflict`: a lemezen már nem az áll, amire a hívó számított - egy feltétel nem teljesült,
       vagy egy `add` foglalt kulcsra esett. SEMMI nem íródott; a hívó újraolvas;
     - `unavailable`: a tár most nem írható (tele a kvóta, bezárult a kapcsolat, lemezhiba). A
       hívó memória-módba lép (E2EE.md 6.5 „Kiürítés kezelése" (3)) - a helyi tár gyorsítótár,
       nélküle csak lassabb az indulás.
   A PROGRAMOZÓI hiba (érvénytelen kulcs, nem klónozható vagy hiányzó érték, ismeretlen tároló)
   viszont HANGOS: a tranzakció visszagörgetve, az ígéret elutasítva. Egy ilyet nem nyelhet el
   csendben a memória-mód - különben egy kódhiba csak annyit látszana, hogy „lassú az app".

   AMIT A LEMEZRŐL OLVASUNK, AZ `unknown`. Az adat a felhasználó gépén él, és túléli a kódot (egy
   régebbi verzió, egy sérülés, valaki, aki a lemezre ír): az olvasás eredményét a hívó VALÓDI
   ellenőrzéssel szűkíti (CLAUDE.md: ami kívülről jön, az `unknown`). */

/* AZ ÍRÁS TARTÓSSÁGA - alapból `relaxed`. A Chrome 121 óta ez az alapértelmezés (a Firefoxé és a
   Safarié régóta), de kimondjuk, hogy a döntés ne egy böngésző-alapértéken múljon (a kérést teszt
   őrzi). A `relaxed` mellett a `complete` már akkor jön, amikor az adat az operációs rendszer
   pufferében van; a `strict` a lemezre írásig várna (telefonon minden lapnál egy lassú `fsync`). A
   mind-vagy-semmi mindkettőnél áll: a böngészők tárolói (a Chromiumé LevelDB-napló, a Firefoxé és a
   WebKité SQLite) a tranzakciókat sorban írják, tehát egy áramszünet a `relaxed` mellett legfeljebb
   az UTOLSÓ tranzakciókat viheti el, egészben - egy köztesét nem. Nekünk ez elég: a helyi tár
   gyorsítótár, a kurzor a lappal EGY tranzakcióban íródik, tehát áramszünet után egy régebbi, de
   önmagában ép állapot marad, és a következő szinkron onnan pótol. (Hogy a tár egy ilyen régebbi
   pillanatképet hibátlanul betölt, azt a tár tesztje méri.)

   A `strict` annak jár, aminek az elvesztése nem pótolható a szerverről - a böngésző-sója ilyen
   (browserSalt.ts): ha elveszne, új adatbázis-név és teljes újraszinkron lenne a vége. */
type Durability = "relaxed" | "strict";

/* MEDDIG VÁRUNK EGY BLOKKOLT MEGNYITÁSRA VAGY TÖRLÉSRE. Egy verzióváltó megnyitás vagy egy törlés
   addig vár, amíg a többi kapcsolat be nem zárul; a mi kódunk a `versionchange` jelzésre azonnal
   bezár, tehát a várakozás rendesen ezredmásodperces. Ha egy kapcsolat mégsem zár (egy
   lefagyasztott lap, egy régi kódot futtató lap), a hívó a türelmi idő után `unavailable`-t kap -
   különben a tár nyitása (és vele az app indulása) a végtelenségig állhatna. */
const BLOCKED_GRACE_MS = 3000;

export type WriteOp =
    | {readonly op: "put"; readonly store: string; readonly key: IDBValidKey; readonly value: unknown}
    /* Mint a `put`, de foglalt kulcsra nem ír: a tranzakció bukik (`conflict`). Arra, ami csak
       egyszer születhet meg. */
    | {readonly op: "add"; readonly store: string; readonly key: IDBValidKey; readonly value: unknown}
    | {readonly op: "delete"; readonly store: string; readonly key: IDBValidKey | IDBKeyRange}
    | {readonly op: "clear"; readonly store: string};

/* Egy rekord elvárt állapota az írás pillanatában: `token: undefined` = a kulcs alatt nincs
   rekord; különben a rekord egy objektum, aminek a `token` mezője pontosan ez a szöveg. Egy más
   alakú rekord (sérült, régi formátumú) egyik feltételt sem teljesíti. */
export type Expectation = {readonly store: string; readonly key: IDBValidKey; readonly token: string | undefined};

type WriteOutcome =
    | {readonly kind: "committed"}
    | {readonly kind: "conflict"}
    | {readonly kind: "unavailable"; readonly reason: string};

type ReadRequest =
    | {readonly op: "get"; readonly store: string; readonly key: IDBValidKey}
    | {readonly op: "getAll"; readonly store: string; readonly range: IDBKeyRange}
    | {readonly op: "getAllKeys"; readonly store: string; readonly range: IDBKeyRange};

/* Az eredmények a kérések sorrendjében. Egy tranzakcióban futnak, tehát egymással konzisztensek:
   egy `getAll` és egy `getAllKeys` ugyanarra a tartományra elemről elemre összetartozik. */
type ReadOutcome =
    | {readonly kind: "read"; readonly results: readonly unknown[]}
    | {readonly kind: "unavailable"; readonly reason: string};

export type Connection = {
    readonly read: (requests: readonly ReadRequest[]) => Promise<ReadOutcome>;
    readonly write: (expectations: readonly Expectation[], ops: readonly WriteOp[],
                     durability?: Durability) => Promise<WriteOutcome>;
    /* A saját lezárás: utána minden művelet `unavailable`. Az `onLost` erre NEM hívódik. */
    readonly close: () => void;
};

/* Az adatbázis sémája: a verziója és a tárolói. A tárolók kulcsa kívül áll (out-of-line): a
   rekordokat a hívó adott kulccsal írja. */
export type Schema = {readonly version: number; readonly stores: readonly string[]};

export type OpenOutcome =
    | {readonly kind: "open"; readonly connection: Connection}
    | {readonly kind: "unavailable"; readonly reason: string};

export type DeleteOutcome =
    | {readonly kind: "deleted"}
    | {readonly kind: "unavailable"; readonly reason: string};

const COMMITTED: WriteOutcome = {kind: "committed"};
const CONFLICT: WriteOutcome = {kind: "conflict"};

const isNamed = (error: unknown, name: string): boolean => error instanceof DOMException && error.name === name;

/* Az ok csak a hiba NEVE (pl. "QuotaExceededError"): a hívó naplójába ennyi kell, és a név nem
   hordozhat adatot. */
const unavailable = (error: unknown): {readonly kind: "unavailable"; readonly reason: string} =>
    ({kind: "unavailable", reason: error instanceof DOMException ? error.name : "unknown"});

function holds(expectation: Expectation, stored: unknown): boolean {
    if (expectation.token === undefined) return stored === undefined;
    return typeof stored === "object" && stored !== null && "token" in stored && stored.token === expectation.token;
}

/* Egy már lezárult (vagy épp bukó) tranzakció `abort()`-ja maga is dob: ilyenkor már nincs mit
   visszavonni. */
function abortQuietly(transaction: IDBTransaction): void {
    try {
        transaction.abort();
    } catch {
        // l. fent
    }
}

/* A `put` és az `add` értéke nem lehet `undefined`: a `get` a hiányzó kulcsra is `undefined`-ot ad,
   tehát egy ilyen rekord a „nincs rekord" feltételt is teljesítené. Programozói hiba - hangosan. */
function requireValue(value: unknown): void {
    if (value === undefined) throw new TypeError("Az IndexedDB-be írt érték nem lehet undefined.");
}

function issue(transaction: IDBTransaction, op: WriteOp): void {
    const store = transaction.objectStore(op.store);
    switch (op.op) {
        case "put":
            requireValue(op.value);
            store.put(op.value, op.key);
            return;
        case "add":
            requireValue(op.value);
            store.add(op.value, op.key);
            return;
        case "delete":
            store.delete(op.key);
            return;
        case "clear":
            store.clear();
            return;
    }
}

/* A tranzakció megnyitása. A bezárt vagy épp záródó kapcsolat `InvalidStateError`-t dob - az a tár
   elérhetetlensége; minden más (ismeretlen tároló, üres lista) programozói hiba. */
type Opened = {readonly transaction: IDBTransaction} | {readonly failure: unknown; readonly loud: boolean};

function openTransaction(db: IDBDatabase, stores: readonly string[], mode: IDBTransactionMode,
                         durability: Durability = "relaxed"): Opened {
    try {
        // A tartósság csak az író tranzakcióra vonatkozik, az olvasót nem érinti.
        return {transaction: db.transaction([...stores], mode, {durability})};
    } catch (error) {
        return {failure: error, loud: !isNamed(error, "InvalidStateError")};
    }
}

function write(db: IDBDatabase, expectations: readonly Expectation[], ops: readonly WriteOp[],
               durability: Durability): Promise<WriteOutcome> {
    return new Promise((resolve, reject) => {
        const stores = [...new Set([...expectations.map(({store}) => store), ...ops.map(({store}) => store)])];
        const opened = openTransaction(db, stores, "readwrite", durability);
        if ("failure" in opened) {
            if (opened.loud) reject(opened.failure);
            else resolve(unavailable(opened.failure));
            return;
        }
        const {transaction} = opened;
        let conflict = false;
        /* Egy kérés kiadása közben dobott hiba. A tranzakciót mi görgetjük vissza, és a kimenetet
           az `abort` eseménynél adjuk - addigra a visszagörgetés kész. */
        let thrown: {readonly error: unknown} | undefined;

        transaction.oncomplete = () => resolve(COMMITTED);
        transaction.onabort = () => {
            /* A KVÓTA-HIBA MINDKÉT ÚTON `unavailable`. A szabvány szerint a tele tár a tranzakció
               bukásaként jön (ez az `else` ág, MÉRVE Chromiumban); ha egy motor már a kérés
               kiadásakor dobná, az se számítson programozói hibának - a tele kvóta a felhasználó
               készülékének állapota, nem a kódé. */
            if (thrown !== undefined && !isNamed(thrown.error, "QuotaExceededError")) reject(thrown.error);
            else if (thrown !== undefined) resolve(unavailable(thrown.error));
            else if (conflict || isNamed(transaction.error, "ConstraintError")) resolve(CONFLICT);
            else resolve(unavailable(transaction.error));
        };

        const guarded = (work: () => void): void => {
            try {
                work();
            } catch (error) {
                thrown = {error};
                abortQuietly(transaction);
            }
        };
        const issueAll = (): void => guarded(() => {
            for (const op of ops) issue(transaction, op);
        });

        if (expectations.length === 0) {
            issueAll();
            return;
        }
        /* A feltételek kérései sorban teljesülnek (egy tranzakción belül a kiadás sorrendjében),
           tehát az utolsó sikere után már mind ismert. A műveleteket UGYANABBAN a visszahívásban
           adjuk ki, várakozás nélkül - a tranzakció így végig aktív marad. */
        let pending = expectations.length;
        guarded(() => {
            for (const expectation of expectations) {
                const request = transaction.objectStore(expectation.store).get(expectation.key);
                request.onsuccess = () => {
                    if (conflict || thrown !== undefined) return;
                    if (!holds(expectation, request.result)) {
                        conflict = true;
                        abortQuietly(transaction);
                        return;
                    }
                    pending--;
                    if (pending === 0) issueAll();
                };
            }
        });
    });
}

function read(db: IDBDatabase, requests: readonly ReadRequest[]): Promise<ReadOutcome> {
    return new Promise((resolve, reject) => {
        const opened = openTransaction(db, [...new Set(requests.map(({store}) => store))], "readonly");
        if ("failure" in opened) {
            if (opened.loud) reject(opened.failure);
            else resolve(unavailable(opened.failure));
            return;
        }
        const {transaction} = opened;
        const results: unknown[] = [];
        let thrown: {readonly error: unknown} | undefined;

        transaction.oncomplete = () => resolve({kind: "read", results});
        transaction.onabort = () => {
            if (thrown !== undefined) reject(thrown.error);
            else resolve(unavailable(transaction.error));
        };
        try {
            requests.forEach((request, index) => {
                const store = transaction.objectStore(request.store);
                const issued = request.op === "get" ? store.get(request.key)
                    : request.op === "getAll" ? store.getAll(request.range)
                        : store.getAllKeys(request.range);
                issued.onsuccess = () => {
                    results[index] = issued.result;
                };
            });
        } catch (error) {
            thrown = {error};
            abortQuietly(transaction);
        }
    });
}

function connectionOf(db: IDBDatabase): Connection {
    return {
        read: (requests) => read(db, requests),
        write: (expectations, ops, durability = "relaxed") => write(db, expectations, ops, durability),
        close: () => db.close(),
    };
}

/* Egy kérés (megnyitás vagy törlés) kimenetele, a blokkolás türelmi idejével: egyszer dől el.
   Ami a türelmi idő UTÁN érkezik, azt a hívó már nem kapja meg (a `late` kezeli). */
function settleOnce<T>(resolve: (outcome: T) => void) {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    return {
        settle: (outcome: T): boolean => {
            if (settled) return false;
            settled = true;
            clearTimeout(timer);
            resolve(outcome);
            return true;
        },
        startGrace: (onTimeout: () => void, graceMs: number): void => {
            timer ??= setTimeout(onTimeout, graceMs);
        },
    };
}

/* Az adatbázis megnyitása a sémával.

   SÉMAVÁLTÁS = MINDEN ELDOBVA. Ha a tárolt adatbázis régebbi verziójú, a régi tárolók törlődnek, és
   a séma szerint újak születnek: a helyi tár gyorsítótár, a tartalma a szerverről újraépül, egy
   régi formátum átalakító kódja pedig örökre karbantartandó volna. Ha a tárolt verzió ÚJABB (egy
   régi kódot futtató lap nyitna egy már frissített adatbázist), a böngésző `VersionError`-ral
   elutasítja: `unavailable`, és az a lap memória-módban dolgozik.

   A KAPCSOLAT ELVESZTÉSE (`onLost`): ha egy másik kapcsolat verzióváltást vagy törlést kér, a
   miénket azonnal bezárjuk - különben az övé blokkolva várna -, és szólunk a hívónak; ugyanígy, ha a
   böngésző maga zárja be (a felhasználó törli az oldal adatait, vagy a tároló meghibásodik). Utána
   minden művelet `unavailable`.

   @param graceMs  a blokkolás türelmi ideje (a tesztek rövidebbet adnak). */
export function openDatabase(name: string, schema: Schema, onLost: () => void,
                             graceMs: number = BLOCKED_GRACE_MS): Promise<OpenOutcome> {
    return new Promise((resolve) => {
        let request: IDBOpenDBRequest;
        try {
            request = indexedDB.open(name, schema.version);
        } catch (error) {
            resolve(unavailable(error));
            return;
        }
        const {settle, startGrace} = settleOnce<OpenOutcome>(resolve);

        request.onupgradeneeded = () => {
            const db = request.result;
            for (const store of Array.from(db.objectStoreNames)) db.deleteObjectStore(store);
            for (const store of schema.stores) db.createObjectStore(store);
        };
        request.onsuccess = () => {
            const db = request.result;
            // A türelmi idő után érkezett kapcsolatot senki nem használja: azonnal bezárjuk, hogy
            // ne blokkoljon másokat.
            if (!settle({kind: "open", connection: connectionOf(db)})) {
                db.close();
                return;
            }
            db.onversionchange = () => {
                db.close();
                onLost();
            };
            db.onclose = () => onLost();
        };
        request.onerror = () => {
            settle(unavailable(request.error));
        };
        request.onblocked = () => startGrace(() => settle({kind: "unavailable", reason: "blocked"}), graceMs);
    });
}

/* Az adatbázis törlése. A nyitott kapcsolatok `versionchange`-et kapnak (a mieink bezárnak); ha egy
   a türelmi időn belül sem zár, `unavailable` - a törlési kérés ettől még függőben marad, és a
   kapcsolat zárásakor végrehajtódik. */
export function deleteDatabase(name: string, graceMs: number = BLOCKED_GRACE_MS): Promise<DeleteOutcome> {
    return new Promise((resolve) => {
        let request: IDBOpenDBRequest;
        try {
            request = indexedDB.deleteDatabase(name);
        } catch (error) {
            resolve(unavailable(error));
            return;
        }
        const {settle, startGrace} = settleOnce<DeleteOutcome>(resolve);
        request.onsuccess = () => {
            settle({kind: "deleted"});
        };
        request.onerror = () => {
            settle(unavailable(request.error));
        };
        request.onblocked = () => startGrace(() => settle({kind: "unavailable", reason: "blocked"}), graceMs);
    });
}
