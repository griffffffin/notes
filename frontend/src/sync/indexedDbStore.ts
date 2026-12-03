/* A HELYI TÁR AZ INDEXEDDB-BEN - titkosítva, a „C+" elrendezésben (store.ts felülete; E2EE.md 6.5,
   6.6 F3b-2).

   MIT TÁROL. Szekciónként a tükröt (sync/mirror.ts): az elemek szerkezeti mezőit és a visszafejtett
   tartalmukat, a szerver kurzorát és a teljesség jelzőjét. Mindent titkosítva: a lemezen rekordonként
   csak véletlennek látszó bájtok állnak, mellettük a hitelesítéshez szükséges nyílt verzió-token, a
   kulcsban pedig egy kulcsos címke a szekció neve helyett (e2ee/localKeys.ts `sectionTag`).

   AZ ELRENDEZÉS („C+", a user döntése 2026-11-05). Szekciónként:
     - 256 RÉSZ (`chunk`): ugyanaz a felosztás, mint a memóriabeli tükör részei (itemMap.ts, az
       azonosító hash-e szerint); egy rész az elemei metaadatát ÉS tartalmát együtt hordozza. Egy
       változás pontosan azokat a részeket írja újra, amelyekben elem változott - 50 000 elemnél egy
       egyelemes változás egyetlen, ~150 KB-os rész, nem az egész szekció;
     - egy kis FEJ (`head`): a kurzor, a teljesség, és minden rész és gyűjtő-rekord verziója. Ez a
       szekció bizalmi gyökere: egy rekord régebbi változata, vagy egy másik rekord helyére tett
       példánya azért bukik el, mert a hitelesített adatában (AAD) a fej által elvárt verzió áll;
     - GYŰJTŐ-REKORDOK (`stage`) a több lapos futásokhoz: minden lap, ami nem zárja a futást (a szerver
       szerint jön még lap - mirror.ts `Change.done`), egy hozzáfűzött rekordba kerül, és a részek a futás
       záró lapján épülnek fel, egyszer. Ilyen futás az első szinkron, az újrakezdési kör, és egy teljes
       tükrön a több lapos delta is (pl. egy másik eszközön végzett tömeges szerkesztés után). Enélkül egy
       50 lapos első szinkron minden lapja szinte minden részt újraírna (a lap elemei a véletlen
       azonosítóik miatt minden részbe esnek) - lapról lapra növő, összesen négyzetes írás. Egy félbeszakadt
       futás a gyűjtő-rekordokból folytatható;
     - NAGY ELEMEK (`large`): a 64 000 karakternél hosszabb tartalom saját rekordot kap, és a rész
       csak hivatkozik rá (a hivatkozás a verzióját is hordozza) - különben a szomszédok minden apró
       változása a nagy tartalmat is újraírná.

   A KULCSOK (localKeys.ts): a fejet a fej-kulcs, minden elem-adatot (részt, gyűjtő- és nagy
   rekordot) az elem-kulcs titkosítja; AES-256-GCM, rekordonként friss 96 bites IV, és
   AAD = `notes-local|v1|<szekció>|<rekord>|<verzió>`. Minden verzió véletlen token, nem számláló:
   egy számláló egy törlés után újraindulna, és egy régi, ugyanazzal a sorszámmal írt rekord
   visszacsempészve érvényesnek látszana.

   EGY LAP = EGY TRANZAKCIÓ (idb.ts): minden titkosítás ELŐTTE történik, a tranzakció kész
   műveletlistát kap, és a feltétele (CAS, store.ts) a fej tokenje és a meta-rekord korszaka. Egy
   összeomlás vagy áramszünet így mindig egy korábbi, önmagában ép állapotot hagy; annak a
   kurzorával a szerver a hiányzót újra küldi.

   A META-REKORD (adatbázisonként egy): a korszak és a kulcsok ujjlenyomata. A tár csak olyan adatbázison
   dolgozik, amelynek a meta-rekordja a SAJÁT kulcsaié (`MetaState`): ha az eszköz-titok közben cserélődött,
   és egy másik lap már az új kulcsokkal nyitott, ez a tár félreáll, és nem nézi a másik rekordjait
   sérülésnek. A meta-rekordot a nyitáskor a `prepareDatabase` teszi rendbe (openLocalStore.ts).

   A KEZELŐ SAJÁT TÜKRE. A szekció kezelője (store.ts `SectionStore`) a memóriában tartja a szekció tükrét,
   típusosan, a lemez verzióival együtt - a következő írás számolásához és a következő betöltéshez. UGYANAZT az
   objektumot tartja, amit a hívónak adott, nem másolatot: 50 000 elemnél egy másolat tíz megabájtokkal növelné a
   memória-igényt. Ez azért biztonságos, mert a tükör változtathatatlan, és ezt nem a jóhiszeműség tartja: minden
   elem és tartalom fagyasztott, egy írható hívói objektumot pedig a tár lemásol (mirror.ts, „A tükör
   változtathatatlan").

   A BETÖLTÉS MINDIG A LEMEZ FEJÉT NÉZI, DE CSAK A VÁLTOZÁST OLVASSA (E2EE.md 6.6 F3b-2, „Részleges betöltés").
   Egy másik lap közben írhatott - a lemez az igazság -, de egy 50 000 elemes szekció teljes beolvasása a
   telefonon ~0,5 s, egy egyelemes változás pedig a 256 részből egyet érint. Ha a kezelőnek már van állapota:
     1. egy rövid olvasás: a meta-rekord, a szekció kulcsai (érték nélkül) és a fej;
     2. (a) ha a fej BÁJTRA ugyanaz, mint amit legutóbb ellenőriztünk vagy írtunk, és a kulcsok a vártak, semmi
        nem változott: ugyanaz a tükör-objektum jön vissza, visszafejtés nélkül (a felület így nem rajzol újra).
        Nem a fej nyílt tokenje dönt: azt bárki visszaírhatná, aki a lemezre ír, és így egy változást elrejthetne
        egy másik lap elől; ugyanazok a bájtok viszont ugyanazzal a kulccsal ugyanúgy hitelesek, mint először;
        (b) különben a visszafejtett fej verzióiból kiderül, mely rekordok változtak, és egy második olvasás csak
        azokat hozza, a fejjel és a kulcsokkal együtt - ha a fej közben megint változott, elölről, legfeljebb
        háromszor. Ami beolvasódik, azt ugyanúgy teljesen ellenőrizzük, mint a teljes betöltésnél, a változatlan
        elemek pedig a régi objektumok maradnak: csak a változott kártya rajzolódik újra;
     3. bármi váratlan (más korszak, ismeretlen, hiányzó vagy fölös rekord, egy hiba abban, amit olvastunk, egy
        lehetetlen állapot): teljes betöltés, ami a szokott módon javít és jelent. A részleges út így mindig ép
        eredményt ad, és ugyanazt, amit egy teljes betöltés adna (ezt teszt veti össze, sok forgatókönyvvel).
   Egy szekció ELSŐ betöltése (új lap, feloldás után) mindig teljes.

   A MÉRLEG (a user döntése, 2026-12-03): a változatlan rekordot a részleges út nem ellenőrzi újra. Ha valaki a
   lemezen egy ilyet átír, az a következő teljes betöltésen derül ki - vagy egy saját írásunk a hiteles
   memóriabeli tartalommal felülírja, és akkor jelentés nélkül tűnik el. Rontott tartalom így sem kerülhet be:
   amit nem olvasunk, annak a korábban ellenőrzött példányát használjuk. Elbújni egy rontás csak a futó
   böngésző profiljába írva tud (kártevő, root, DevTools a feloldott gépen), és az ilyen támadó a lap memóriáját
   is olvashatja (E2EE.md 1., kliens-oldali kompromittálás).

   SÉRÜLT REKORD (E2EE.md 6.5 „Kiürítés kezelése" (2), a user döntése 2026-11-05): csak a bukott rekord
   esik ki. Ami hitelesen visszafejthető, azt csak a kulcs birtokosa, vagyis a mi kódunk írhatta, tehát
   megmarad; a tükör kurzor nélkül és nem teljesként jön vissza (a következő szinkron teljes
   újraszinkront kér, és az dönt a megmaradt elemekről), a tár pedig a lemezt rögtön rendbe teszi: a
   szekciót a megmaradt tükörből írja újra. A kimenet `repaired`, a hibák listájával - tartalom nélkül,
   a jelentésnek. */

import * as v from "valibot";
import {sectionTag} from "../e2ee/localKeys";
import type {Connection, Expectation, Schema, WriteOp} from "./idb";
import {CHUNKS, chunkOf, ItemMap} from "./itemMap";
import {applyChange, DAMAGES, immutableContent, immutableItem, sameJson, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {SectionDescriptor} from "./section";
import {
    SectionRegistry,
    StoreVersion,
    type ClearResult,
    type CommitResult,
    type IntegrityFailure,
    type LoadResult,
    type LocalIntegrity,
    type LocalStore,
    type SectionStore,
} from "./store";

export const META_STORE = "meta";
export const META_KEY = "meta";
export const RECORD_STORE = "records";
/* AZ ADATBÁZIS SZERKEZETE ÉS FORMÁTUMA. A formátum maga a séma verziója: ha a rekordok alakja
   változik, ez a szám lép. A nyitás (idb.ts `openDatabase`) egy régebbi verziójú adatbázis minden
   tárolóját eldobja, és újakat hoz létre - a tár gyorsítótár, egy régi formátum átalakító kódja pedig
   örökre karbantartandó volna. Egy régebbi kódot futtató lap az újabb adatbázist meg sem nyithatja
   (`VersionError`): memória-módba lép, és nem írhat bele régi alakú rekordot. Ezt a böngésző
   kényszeríti ki, ezért a meta-rekordban nincs külön formátum-mező. */
export const LOCAL_SCHEMA: Schema = {version: 1, stores: [META_STORE, RECORD_STORE]};

/* A nagy elem határa: a tartalom JSON-alakjának hossza karakterben (UTF-8-ban kb. 64-128 KB). */
const LARGE_ITEM_CHARS = 64_000;
const IV_BYTES = 12;
const TOKEN_BYTES = 16;
const TOKEN = /^[0-9a-f]{32}$/;
const AAD_PREFIX = "notes-local|v1|";
/* Egy feltételes írást (javítás, törlés, a nyitáskori előkészítés) ennyiszer próbálunk, ha közben egy
   másik lap írt; utána `unavailable`. */
const ATTEMPTS_ON_CONFLICT = 3;

export type StoreKeys = {readonly headKey: CryptoKey; readonly itemKey: CryptoKey; readonly sectionTagKey: CryptoKey};

/* A META-REKORD: a korszak és a kulcs-ujjlenyomat (localKeys.ts). A korszak a `token` mezőben áll,
   mert így az idb.ts feltétele (Expectation) közvetlenül vizsgálhatja. */
const metaRecord = (epoch: string, fingerprint: string) => ({token: epoch, fingerprint});
const metaSchema = v.object({token: v.string(), fingerprint: v.string()});

/* MIT TALÁLUNK A META-REKORD HELYÉN, egy adott kulcskészlet szemével:
     - `current`: ép, és a mi kulcsaink ujjlenyomatát hordozza - a tár használható;
     - `replaced`: ép, de MÁS kulcsokét. Az eszköz-titok közben cserélődött (kijelentkezés egy másik
       eszközön, 7 nap távollét): vagy egy másik lap már az új kulcsokkal nyitotta meg az adatbázist,
       és mi a régiekkel dolgozunk, vagy fordítva, mi nyitunk új kulcsokkal egy régi adatbázist. A két
       kulcskészlet nem dolgozhat ugyanazon a tartalmon: a másik rekordjai a mi kulcsunkkal nem
       nyílnak, és egy betöltés ezt sérülésnek nézné - a „javítása" a másik lap munkáját törölné;
     - `missing`: nincs meta-rekord (új adatbázis);
     - `malformed`: van, de rossz alakú (sérülés, vagy valaki a lemezre írt). */
type MetaState =
    | {readonly kind: "current"; readonly epoch: string}
    | {readonly kind: "replaced"; readonly epoch: string}
    | {readonly kind: "missing"}
    | {readonly kind: "malformed"};

function readMeta(stored: unknown, fingerprint: string): MetaState {
    if (stored === undefined) return {kind: "missing"};
    const meta = v.safeParse(metaSchema, stored);
    if (!meta.success) return {kind: "malformed"};
    return {kind: meta.output.fingerprint === fingerprint ? "current" : "replaced", epoch: meta.output.token};
}

/* A tár csak a SAJÁT kulcsaival nyitott adatbázison dolgozik; minden más meta-állapotnál semmit nem ír. */
const metaUnavailable = (meta: MetaState) => ({kind: "unavailable", reason: `meta-${meta.kind}`} as const);

const META_READ = {op: "get", store: META_STORE, key: META_KEY} as const;
const metaExpectation = (epoch: string | undefined): Expectation => ({store: META_STORE, key: META_KEY, token: epoch});

/* Minden rekord törlése és új korszak, EGY tranzakcióban (a feltétel a hívóé). */
const resetOps = (fingerprint: string): WriteOp[] => [
    {op: "clear", store: RECORD_STORE},
    {op: "put", store: META_STORE, key: META_KEY, value: metaRecord(newToken(), fingerprint)},
];

const CLOSED = {kind: "unavailable", reason: "closed"} as const;
const CONFLICT = {kind: "conflict"} as const;
const INTACT: LocalIntegrity = {kind: "intact"};

const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", {fatal: true});

const toHex = (bytes: Uint8Array): string => Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
export const newToken = (): string => toHex(crypto.getRandomValues(new Uint8Array(TOKEN_BYTES)));

/* ------------------------------------------------------------------------------------------------
   A REKORDOK KULCSA ÉS CÍMKÉJE */

type RecordId =
    | {readonly kind: "head"}
    | {readonly kind: "chunk"; readonly index: number}
    | {readonly kind: "stage"; readonly index: number}
    | {readonly kind: "large"; readonly ref: string};

const HEAD: RecordId = {kind: "head"};

/* A kulcs `[címke, fajta, sorszám]` alakú tömb. Az IndexedDB a tömböket elemenként rendezi, tehát egy
   szekció minden rekordja az `[címke]` és `[címke, []]` közé esik (a tömb minden szövegnél nagyobb
   kulcs) - egyetlen kulcs-tartománnyal kiolvasható. */
function keyOf(tag: string, record: RecordId): IDBValidKey {
    switch (record.kind) {
        case "head":
            return [tag, "head", 0];
        case "chunk":
        case "stage":
            return [tag, record.kind, record.index];
        case "large":
            return [tag, "large", record.ref];
    }
}

const sectionRange = (tag: string): IDBKeyRange => IDBKeyRange.bound([tag], [tag, []]);

/* A lemezről olvasott kulcs: ami nem a mi alakunk, az `undefined` (és a tár kitakarítja). */
function parseKey(tag: string, key: unknown): RecordId | undefined {
    if (!Array.isArray(key) || key.length !== 3) return undefined;
    const parts: readonly unknown[] = key;
    const [owner, kind, index] = parts;
    if (owner !== tag) return undefined;
    if (kind === "head" && index === 0) return HEAD;
    if ((kind === "chunk" || kind === "stage") && typeof index === "number" && Number.isInteger(index) && index >= 0
        && (kind === "stage" || index < CHUNKS)) return {kind, index};
    if (kind === "large" && typeof index === "string" && TOKEN.test(index)) return {kind, ref: index};
    return undefined;
}

function labelOf(record: RecordId): string {
    switch (record.kind) {
        case "head":
            return "head";
        case "chunk":
        case "stage":
            return `${record.kind}-${record.index}`;
        case "large":
            return `large-${record.ref}`;
    }
}

/* Az AAD (hitelesített, de nem titkosított adat) a rekordot a HELYÉHEZ köti: a szekció NEVÉHEZ (nem a
   címkéhez - a név a logikai szekció), a rekord fajtájához és sorszámához, és a verziójához. Egy
   máshová másolt, vagy egy régebbi változatával felülírt rekord így a GCM-ellenőrzésen bukik. */
const aadOf = (section: string, record: RecordId, version: string): Uint8Array<ArrayBuffer> =>
    encoder.encode(`${AAD_PREFIX}${section}|${labelOf(record)}|${version}`);

/* ------------------------------------------------------------------------------------------------
   TITKOSÍTÁS */

type Sealed = {readonly iv: Uint8Array<ArrayBuffer>; readonly data: ArrayBuffer};

async function seal(key: CryptoKey, aad: Uint8Array<ArrayBuffer>, payload: string): Promise<Sealed> {
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const data = await crypto.subtle.encrypt({name: "AES-GCM", iv, additionalData: aad}, key, encoder.encode(payload));
    return {iv, data};
}

type Unsealed = {readonly kind: "ok"; readonly value: unknown} | {readonly kind: "failed"; readonly problem: "gcm" | "json"};

/* A GCM-hiba (a rekord nem a mi kulcsunkkal, nem ehhez a helyhez vagy nem ehhez a verzióhoz készült, vagy
   sérült) és a JSON-hiba külön fajta: az utóbbinál a hitelesítés átment, tehát a mi kódunk írta. */
async function unseal(key: CryptoKey, aad: Uint8Array<ArrayBuffer>, iv: Uint8Array, data: ArrayBuffer): Promise<Unsealed> {
    let plain: ArrayBuffer;
    try {
        plain = await crypto.subtle.decrypt({name: "AES-GCM", iv: new Uint8Array(iv), additionalData: aad}, key, data);
    } catch {
        return {kind: "failed", problem: "gcm"};
    }
    try {
        return {kind: "ok", value: JSON.parse(decoder.decode(plain))};
    } catch {
        return {kind: "failed", problem: "json"};
    }
}

/* ------------------------------------------------------------------------------------------------
   A LEMEZEN ÁLLÓ ALAKOK - a lemezről jövő érték `unknown`, ezek a sémák szűkítik (CLAUDE.md) */

const sealedFields = {
    iv: v.pipe(v.instance(Uint8Array), v.check((iv) => iv.length === IV_BYTES)),
    data: v.instance(ArrayBuffer),
};
const headRecordSchema = v.object({token: v.pipe(v.string(), v.regex(TOKEN)), ...sealedFields});
/* A fej-rekord, ahogy a lemezen áll: a nyílt token (a feltételes írás ezt nézi), az IV és a titkosított adat. */
type StoredHead = v.InferOutput<typeof headRecordSchema>;
const itemRecordSchema = v.object({version: v.pipe(v.string(), v.regex(TOKEN)), ...sealedFields});

const versionSchema = v.pipe(v.string(), v.regex(TOKEN));
const headPayloadSchema = v.strictObject({
    cursor: v.nullable(v.string()),
    complete: v.boolean(),
    chunks: v.array(v.tuple([v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(CHUNKS - 1)), versionSchema])),
    stages: v.array(versionSchema),
});
type HeadPayload = v.InferOutput<typeof headPayloadSchema>;

/* Egy elem a részben vagy a gyűjtő-rekordban. A JSON nem ismeri az `undefined`-ot: a hiányzó
   tartalom és sérülés-jelölő HIÁNYZÓ kulcs. A nagy elemnél tartalom helyett hivatkozás áll
   (`large`: a rekord azonosítója és verziója) - a kettő együtt nem fordulhat elő. */
const storedItemSchema = v.pipe(
    v.strictObject({
        _id: v.string(),
        order: v.number(),
        seq: v.number(),
        confirmed: v.boolean(),
        damage: v.optional(v.picklist(DAMAGES)),
        content: v.optional(v.unknown()),
        large: v.optional(v.tuple([versionSchema, versionSchema])),
    }),
    v.check((item) => item.content === undefined || item.large === undefined),
);
type StoredItem = v.InferOutput<typeof storedItemSchema>;
const chunkPayloadSchema = v.array(storedItemSchema);
const stagePayloadSchema = v.strictObject({
    cursor: v.string(),
    complete: v.boolean(),
    put: v.array(storedItemSchema),
    remove: v.array(v.string()),
});

/* Egy elem lemezes JSON-alakja. A tartalom JSON-ját a hívó adja (a nagy elem határához úgyis kiszámolta),
   és itt fűzzük be - így egy rész újraírásakor egyetlen tartalom sem sorosítódik kétszer. A befűzés
   biztonságos: mindkét darabot a JSON.stringify gyártotta, és a meta-objektum `}`-re végződik. */
function storedJson(item: MirrorItem<unknown>, contentJson: string | undefined,
                    large: {readonly ref: string; readonly version: string} | undefined): string {
    const meta = JSON.stringify({
        _id: item._id, order: item.order, seq: item.seq, confirmed: item.confirmed, damage: item.damage,
        large: large === undefined ? undefined : [large.ref, large.version],
    });
    return contentJson === undefined ? meta : `${meta.slice(0, -1)},"content":${contentJson}}`;
}

/* Egy tárolt elem a tükörbe, a megadott (már ellenőrzött) tartalommal, fagyasztva. */
const frozenItem = <T>(stored: StoredItem, content: MirrorItem<T>["content"]): MirrorItem<T> =>
    Object.freeze({_id: stored._id, order: stored.order, seq: stored.seq, content, damage: stored.damage, confirmed: stored.confirmed});

/* Egy tárolt elem a tükörbe, a tartalma (`raw`: a részben vagy a gyűjtő-rekordban álló, vagy a nagy elem saját
   rekordjából visszafejtett) a szekció sémáján át - a lemez kívülről jön. `undefined`: nem illik a sémára. */
function mirrorItemOf<T>(section: SectionDescriptor<T>, stored: StoredItem, raw: unknown): MirrorItem<T> | undefined {
    if (raw === undefined) return frozenItem(stored, undefined);
    const checked = v.safeParse(section.content, raw);
    return checked.success ? frozenItem(stored, immutableContent(checked.output)) : undefined;
}

/* ------------------------------------------------------------------------------------------------
   A SZEKCIÓ ÁLLAPOTA A MEMÓRIÁBAN (a kezelő saját tükre, l. fent) */

type LargeRef<T> = {readonly ref: string; readonly version: string; readonly content: MirrorItem<T>["content"]};

type SectionState<T> = {
    readonly tag: string;
    readonly epoch: string;
    /* A fej-rekord a lemezen, bájtra úgy, ahogy legutóbb ellenőriztük vagy írtuk; `undefined`: a szekciónak még
       nincs feje. A részleges betöltés ezzel veti össze a lemezét (l. fent). */
    readonly head: StoredHead | undefined;
    readonly mirror: Mirror<T>;
    readonly chunks: ReadonlyMap<number, string>;
    readonly stages: readonly string[];
    /* A gyűjtő-rekordokba írt lapok által érintett részek: a kör záró lapja ezeket építi fel. */
    readonly dirty: ReadonlySet<number>;
    /* Elem-azonosító → a nagy rekordja (a `content` az az objektum, amit kiírtunk: ha a tükörben
       ugyanez áll, a rekord nem íródik újra). */
    readonly large: ReadonlyMap<string, LargeRef<T>>;
};

const versionOf = <T>(state: SectionState<T>): StoreVersion => new StoreVersion(`${state.epoch}:${state.head?.token ?? "none"}`);

/* ------------------------------------------------------------------------------------------------
   OLVASÁS: a lemez rekordjaiból a tükör, a hibák listájával */

type Decoded<T> = {
    readonly mirror: Mirror<T>;
    readonly failures: readonly IntegrityFailure[];
    /* A fej tokenje: szöveg, `undefined` (nincs fej), vagy `null` (van, de az alakja rossz). */
    readonly headToken: string | undefined | null;
    /* A fej-rekord, ha az alakja ép (a hitelességét a `failures` mondja meg). */
    readonly head: StoredHead | undefined;
    readonly chunks: ReadonlyMap<number, string>;
    readonly stages: readonly string[];
    readonly dirty: ReadonlySet<number>;
    readonly large: ReadonlyMap<string, LargeRef<T>>;
};

async function decode<T>(section: SectionDescriptor<T>, keys: StoreKeys, tag: string,
                         rawKeys: unknown, rawValues: unknown): Promise<Decoded<T>> {
    const failures: IntegrityFailure[] = [];
    const fail = (record: IntegrityFailure["record"], problem: IntegrityFailure["problem"]): void => {
        failures.push({record, problem});
    };

    // 1. A rekordok szétválogatása a kulcsuk szerint.
    const keyList: readonly unknown[] = Array.isArray(rawKeys) ? rawKeys : [];
    const valueList: readonly unknown[] = Array.isArray(rawValues) ? rawValues : [];
    let headRaw: {readonly value: unknown} | undefined;
    const chunkRaws = new Map<number, unknown>();
    const stageRaws = new Map<number, unknown>();
    const largeRaws = new Map<string, unknown>();
    keyList.forEach((key, position) => {
        const record = parseKey(tag, key);
        const value = valueList[position];
        if (record === undefined) fail("unknown", "malformed");
        else if (record.kind === "head") headRaw = {value};
        else if (record.kind === "chunk") chunkRaws.set(record.index, value);
        else if (record.kind === "stage") stageRaws.set(record.index, value);
        else largeRaws.set(record.ref, value);
    });

    // 2. A fej - a többi rekord elvárt verziói.
    let head: HeadPayload | undefined;
    let headToken: string | undefined | null;
    let headRecord: StoredHead | undefined;
    if (headRaw !== undefined) {
        const record = v.safeParse(headRecordSchema, headRaw.value);
        if (!record.success) {
            headToken = null;
            fail("head", "malformed");
        } else {
            headRecord = record.output;
            headToken = record.output.token;
            const opened = await unseal(keys.headKey, aadOf(section.name, HEAD, headToken), record.output.iv, record.output.data);
            if (opened.kind === "failed") fail("head", opened.problem);
            else {
                const payload = v.safeParse(headPayloadSchema, opened.value);
                if (payload.success) head = payload.output;
                else fail("head", "schema");
            }
        }
    } else if (chunkRaws.size > 0 || stageRaws.size > 0 || largeRaws.size > 0) {
        fail("head", "missing");
    }
    /* Ha a fej ép, a többi rekordnak PONTOSAN a fej szerinti verzióban kell állnia. Ha nem ép (vagy
       hiányzik), a rekordok a saját nyílt verziójukkal is visszafejthetők, és a GCM hitelesíti őket -
       csak azt nem tudjuk, egy korábbi változatuk áll-e ott. A tükör ilyenkor úgyis teljes
       újraszinkront kap, ami dönt róluk. */
    const expectedChunks = head === undefined ? undefined : new Map(head.chunks);

    // Egy tárolt elem a tükörbe: a tartalom a szekció sémáján át (a lemez kívülről jön).
    const largeUsed = new Set<string>();
    const large = new Map<string, LargeRef<T>>();
    /* A nagy elem tartalma a saját rekordjából - vagy a hiba fajtája. */
    const largeContent = async (ref: string, version: string): Promise<{readonly value: unknown} | IntegrityFailure["problem"]> => {
        largeUsed.add(ref);
        if (!largeRaws.has(ref)) return "missing";
        const record = v.safeParse(itemRecordSchema, largeRaws.get(ref));
        if (!record.success) return "malformed";
        if (record.output.version !== version) return "version";
        const opened = await unseal(keys.itemKey, aadOf(section.name, {kind: "large", ref}, version), record.output.iv, record.output.data);
        return opened.kind === "failed" ? opened.problem : {value: opened.value};
    };
    /* Egy tárolt elem a tükörbe (`mirrorItemOf`); ha a tartalma nem illik a sémára, `undefined`, és a hiba a
       listára kerül. SZINKRON: 50 000 elemnél az elemenkénti `await` önmagában mérhető idő volt (MÉRVE
       2026-12-01, a betöltés 50 000 idézettel: Pi Chromium 114 ms, laptop 4× fojtással 22 ms), ezért csak a
       nagy elem vár - a saját rekordja visszafejtésére (`largeItem`). Egy visszatett `await` a viselkedést nem
       változtatná, csak lassítana: a mutáció-próbán ezért ekvivalens, az ára ez a mérés. */
    const toItem = (stored: StoredItem, raw: unknown, largeRef: {readonly ref: string; readonly version: string} | undefined,
                    where: "chunk" | "stage"): MirrorItem<T> | undefined => {
        const item = mirrorItemOf(section, stored, raw);
        if (item === undefined) {
            fail(largeRef === undefined ? where : "large", "schema");
            return undefined;
        }
        if (largeRef !== undefined) large.set(stored._id, {...largeRef, content: item.content});
        return item;
    };
    /* A nagy elem (csak részben állhat): a tartalma a saját rekordjából. */
    const largeItem = async (stored: StoredItem, [ref, version]: readonly [string, string]): Promise<MirrorItem<T> | undefined> => {
        const found = await largeContent(ref, version);
        if (typeof found === "string") {
            fail("large", found);
            return undefined;
        }
        return toItem(stored, found.value, {ref, version}, "chunk");
    };

    // 3. A részek.
    const items: MirrorItem<T>[] = [];
    const chunks = new Map<number, string>();
    for (const [index, raw] of chunkRaws) {
        const record = v.safeParse(itemRecordSchema, raw);
        if (!record.success) {
            fail("chunk", "malformed");
            continue;
        }
        const {version, iv, data} = record.output;
        if (expectedChunks !== undefined && expectedChunks.get(index) !== version) {
            fail("chunk", "version");
            continue;
        }
        const opened = await unseal(keys.itemKey, aadOf(section.name, {kind: "chunk", index}, version), iv, data);
        if (opened.kind === "failed") {
            fail("chunk", opened.problem);
            continue;
        }
        const payload = v.safeParse(chunkPayloadSchema, opened.value);
        // Egy elem csak a SAJÁT részében állhat - máshol a rekord nem a mi kódunk írása szerinti.
        if (!payload.success || payload.output.some(({_id}) => chunkOf(_id) !== index)) {
            fail("chunk", "schema");
            continue;
        }
        chunks.set(index, version);
        for (const stored of payload.output) {
            const item = stored.large === undefined ? toItem(stored, stored.content, undefined, "chunk") : await largeItem(stored, stored.large);
            if (item !== undefined) items.push(item);
        }
    }
    if (expectedChunks !== undefined)
        for (const index of expectedChunks.keys()) if (!chunkRaws.has(index)) fail("chunk", "missing");
    for (const ref of largeRaws.keys()) if (!largeUsed.has(ref)) fail("large", "orphan");

    // 4. A gyűjtő-rekordok, sorrendben: a fej szerintiek, vagy (nem ép fejnél) a kulcsuk sorrendjében.
    const expectedStages = head?.stages;
    const stageOrder = expectedStages === undefined ? [...stageRaws.keys()].sort((a, b) => a - b) : expectedStages.map((_, index) => index);
    if (expectedStages !== undefined)
        for (const index of stageRaws.keys()) if (index >= expectedStages.length) fail("stage", "orphan");
    let mirror: Mirror<T> = {cursor: head?.cursor ?? null, complete: head?.complete ?? false, items: ItemMap.of(items)};
    const stages: string[] = [];
    const dirty = new Set<number>();
    for (const index of stageOrder) {
        const raw = stageRaws.get(index);
        if (raw === undefined) {
            fail("stage", "missing");
            continue;
        }
        const record = v.safeParse(itemRecordSchema, raw);
        if (!record.success) {
            fail("stage", "malformed");
            continue;
        }
        const {version, iv, data} = record.output;
        if (expectedStages !== undefined && expectedStages[index] !== version) {
            fail("stage", "version");
            continue;
        }
        const opened = await unseal(keys.itemKey, aadOf(section.name, {kind: "stage", index}, version), iv, data);
        if (opened.kind === "failed") {
            fail("stage", opened.problem);
            continue;
        }
        const payload = v.safeParse(stagePayloadSchema, opened.value);
        if (!payload.success) {
            fail("stage", "schema");
            continue;
        }
        const put: MirrorItem<T>[] = [];
        for (const stored of payload.output.put) {
            // A gyűjtő-rekord a tartalmat mindig magában hordozza: ott a hivatkozás nem a mi írásunk.
            if (stored.large !== undefined) {
                fail("stage", "schema");
                continue;
            }
            const item = toItem(stored, stored.content, undefined, "stage");
            if (item !== undefined) put.push(item);
        }
        /* Gyűjtő-rekordba csak nem záró lap kerül (l. commit): a visszajátszott változás sem zár. (Az applyChange
           a `done`-t nem olvassa - a mező a típus miatt áll itt, a valóságnak megfelelő értékkel; a mutáció-próbán
           ezért ekvivalens.) */
        mirror = applyChange(mirror, {...payload.output, put, contentChanged: [], done: false});
        for (const id of [...payload.output.put.map(({_id}) => _id), ...payload.output.remove]) dirty.add(chunkOf(id));
        stages.push(version);
    }
    /* A kurzor és a teljesség a gyűjtő-rekordok után is a fejé: minden lap a fejet a SAJÁT kurzorával
       írja, tehát a fej és az utolsó gyűjtő-rekord ebben szerkezetből egyezik (külön felülírás ezért
       nincs - a mutáció-próbán ekvivalens volt). */
    // Sérülés után a tükör kurzor nélkül, nem teljesként jön vissza: a következő szinkron teljes újraszinkront kér.
    if (failures.length > 0) mirror = {cursor: null, complete: false, items: mirror.items};
    return {mirror, failures, headToken, head: headRecord, chunks, stages, dirty, large};
}

/* ------------------------------------------------------------------------------------------------
   ÍRÁS: a részek és a nagy rekordok műveletei */

type ChunkPlan<T> = {readonly ops: WriteOp[]; readonly chunks: Map<number, string>; readonly large: Map<string, LargeRef<T>>};

/* A megadott részek újraírása a tükör szerint. A nagy elem rekordja megmarad, ha a tartalma ugyanaz az
   objektum, mint amit kiírtunk (a mag egyező tartalomnál a régi objektumot tartja meg, mirror.ts
   `sameJson`); különben új rekord születik, és a régi törlődik. Egy rész, amiben már nincs elem, törlődik. */
async function planChunks<T>(section: string, keys: StoreKeys, tag: string, mirror: Mirror<T>,
                             indices: Iterable<number>, before: {readonly chunks: ReadonlyMap<number, string>;
                                 readonly large: ReadonlyMap<string, LargeRef<T>>}): Promise<ChunkPlan<T>> {
    const ops: WriteOp[] = [];
    const chunks = new Map(before.chunks);
    const large = new Map(before.large);
    const drop = (id: string, ref: LargeRef<T>): void => {
        ops.push({op: "delete", store: RECORD_STORE, key: keyOf(tag, {kind: "large", ref: ref.ref})});
        large.delete(id);
    };
    for (const index of indices) {
        const part = mirror.items.chunks[index];
        for (const [id, ref] of before.large) if (chunkOf(id) === index && part?.has(id) !== true) drop(id, ref);
        const stored: string[] = [];
        for (const item of part?.values() ?? []) {
            const previous = large.get(item._id);
            if (previous !== undefined && previous.content === item.content) {
                stored.push(storedJson(item, undefined, previous));
                continue;
            }
            if (previous !== undefined) drop(item._id, previous);
            const contentJson = item.content === undefined ? undefined : JSON.stringify(item.content);
            if (contentJson === undefined || contentJson.length <= LARGE_ITEM_CHARS) {
                stored.push(storedJson(item, contentJson, undefined));
                continue;
            }
            const ref = {ref: newToken(), version: newToken(), content: item.content};
            const sealed = await seal(keys.itemKey, aadOf(section, {kind: "large", ref: ref.ref}, ref.version), contentJson);
            ops.push({op: "put", store: RECORD_STORE, key: keyOf(tag, {kind: "large", ref: ref.ref}), value: {version: ref.version, ...sealed}});
            large.set(item._id, ref);
            stored.push(storedJson(item, undefined, ref));
        }
        if (stored.length === 0) {
            if (chunks.delete(index)) ops.push({op: "delete", store: RECORD_STORE, key: keyOf(tag, {kind: "chunk", index})});
            continue;
        }
        const version = newToken();
        const sealed = await seal(keys.itemKey, aadOf(section, {kind: "chunk", index}, version), `[${stored.join(",")}]`);
        ops.push({op: "put", store: RECORD_STORE, key: keyOf(tag, {kind: "chunk", index}), value: {version, ...sealed}});
        chunks.set(index, version);
    }
    return {ops, chunks, large};
}

/* Egy új fej, új tokennel. A tár a kiírt bájtokat az állapotában is megtartja (`SectionState.head`). */
async function sealHead(section: string, keys: StoreKeys, mirror: Mirror<unknown>, chunks: ReadonlyMap<number, string>,
                        stages: readonly string[]): Promise<StoredHead> {
    const token = newToken();
    const payload: HeadPayload = {cursor: mirror.cursor, complete: mirror.complete, chunks: [...chunks], stages: [...stages]};
    const sealed = await seal(keys.headKey, aadOf(section, HEAD, token), JSON.stringify(payload));
    return {token, ...sealed};
}

const headPut = (tag: string, head: StoredHead): WriteOp => ({op: "put", store: RECORD_STORE, key: keyOf(tag, HEAD), value: head});

/* A gyűjtő-rekord egy lap változása, a tartalommal együtt (a nagy is benne áll: a kör végén kerül saját
   rekordba). A `contentChanged` nem kell hozzá: a visszajátszás csak a `put`-ot és a `remove`-ot nézi. */
function stageJson(change: Change<unknown>): string {
    const put = change.put.map((item) => storedJson(item, item.content === undefined ? undefined : JSON.stringify(item.content), undefined));
    return `{"cursor":${JSON.stringify(change.cursor)},"complete":${String(change.complete)},"put":[${put.join(",")}],"remove":${JSON.stringify(change.remove)}}`;
}

/* ------------------------------------------------------------------------------------------------
   A RÉSZLEGES BETÖLTÉS (l. a fejkommentet): a kezelő állapotából és a lemez változásából */

const loadedOf = <T>(state: SectionState<T>): LoadResult<T> =>
    ({kind: "loaded", mirror: state.mirror, version: versionOf(state), integrity: INTACT});

/* Két bájtsor egyezése. */
function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
    if (left.length !== right.length) return false;
    for (let index = 0; index < left.length; index++) if (left[index] !== right[index]) return false;
    return true;
}

/* Két fej-rekord BÁJTRA azonos-e: a token, az IV és a titkosított adat. */
const sameHead = (left: StoredHead, right: StoredHead): boolean =>
    left.token === right.token && sameBytes(left.iv, right.iv) && sameBytes(new Uint8Array(left.data), new Uint8Array(right.data));

/* A szekció kulcsai a lemezen, fajtánként - vagy `undefined`, ha akár egy kulcs sem a mi alakunk. */
type DiskKeys = {
    readonly head: boolean;
    readonly chunks: ReadonlySet<number>;
    readonly stages: ReadonlySet<number>;
    readonly large: ReadonlySet<string>;
};

function diskKeysOf(tag: string, rawKeys: unknown): DiskKeys | undefined {
    if (!Array.isArray(rawKeys)) return undefined;
    const keyList: readonly unknown[] = rawKeys;
    let head = false;
    const chunks = new Set<number>();
    const stages = new Set<number>();
    const large = new Set<string>();
    for (const key of keyList) {
        const record = parseKey(tag, key);
        if (record === undefined) return undefined;
        if (record.kind === "head") head = true;
        else if (record.kind === "chunk") chunks.add(record.index);
        else if (record.kind === "stage") stages.add(record.index);
        else large.add(record.ref);
    }
    return {head, chunks, stages, large};
}

/* A lemez kulcsai PONTOSAN azok-e, amiket egy állapot elvár: a fej, a részei, a gyűjtő-rekordjai (0-tól
   sorban) és a nagy elemei rekordjai - se több, se kevesebb. */
function keysMatch<T>(disk: DiskKeys, state: SectionState<T>): boolean {
    const sameSet = <K>(found: ReadonlySet<K>, expected: readonly K[]): boolean =>
        found.size === expected.length && expected.every((key) => found.has(key));
    return disk.head === (state.head !== undefined)
        && sameSet(disk.chunks, [...state.chunks.keys()])
        && sameSet(disk.stages, state.stages.map((_, index) => index))
        && sameSet(disk.large, [...state.large.values()].map(({ref}) => ref));
}

/* Ugyanaz-e két elem minden mezőjében (a tartalom JSON-egyezésével, mirror.ts `sameJson`). */
const sameItem = <T>(left: MirrorItem<T>, right: MirrorItem<T>): boolean =>
    left.order === right.order && left.seq === right.seq && left.confirmed === right.confirmed
    && left.damage === right.damage && sameJson(left.content, right.content);

/* Egy rész elemei a nyitott JSON-ból: a rész sémája, és hogy minden elem a SAJÁT részében áll - vagy `undefined`. */
function chunkItems(value: unknown, index: number): readonly StoredItem[] | undefined {
    const payload = v.safeParse(chunkPayloadSchema, value);
    return payload.success && payload.output.every(({_id}) => chunkOf(_id) === index) ? payload.output : undefined;
}

type Reload<T> =
    | {readonly kind: "unchanged"}
    | {readonly kind: "loaded"; readonly state: SectionState<T>}
    /* Bármi váratlan: a teljes betöltés dönt (és ha kell, javít és jelent). */
    | {readonly kind: "full"}
    /* A fej a két olvasás között megváltozott: elölről. */
    | {readonly kind: "retry"}
    | {readonly kind: "unavailable"; readonly reason: string};

const UNCHANGED = {kind: "unchanged"} as const;
const FULL = {kind: "full"} as const;
const RETRY = {kind: "retry"} as const;

async function reload<T>(connection: Connection, fingerprint: string, section: SectionDescriptor<T>, keys: StoreKeys,
                         before: SectionState<T>): Promise<Reload<T>> {
    const {tag} = before;
    const keyRead = {op: "getAllKeys", store: RECORD_STORE, range: sectionRange(tag)} as const;
    const headRead = {op: "get", store: RECORD_STORE, key: keyOf(tag, HEAD)} as const;

    // 1. A rövid olvasás: a korszak, a kulcsok és a fej.
    const first = await connection.read([META_READ, keyRead, headRead]);
    if (first.kind !== "read") return first;
    const meta = readMeta(first.results[0], fingerprint);
    if (meta.kind !== "current") return metaUnavailable(meta);
    const disk = diskKeysOf(tag, first.results[1]);
    if (meta.epoch !== before.epoch || disk === undefined) return FULL;
    const rawHead = first.results[2];
    // Nincs fej: változatlan csak egy még soha nem írt szekció lehet, egyetlen rekord nélkül.
    if (rawHead === undefined) return before.head === undefined && keysMatch(disk, before) ? UNCHANGED : FULL;
    const stored = v.safeParse(headRecordSchema, rawHead);
    if (!stored.success) return FULL;
    const head = stored.output;
    // (a) A fej bájtra a legutóbb ellenőrzött vagy általunk írt, és a kulcsok a vártak: semmi nem változott.
    if (before.head !== undefined && sameHead(head, before.head)) return keysMatch(disk, before) ? UNCHANGED : FULL;

    // (b) Más fej: a verzióiból, hogy mi kell.
    const openedHead = await unseal(keys.headKey, aadOf(section.name, HEAD, head.token), head.iv, head.data);
    if (openedHead.kind === "failed") return FULL;
    const payload = v.safeParse(headPayloadSchema, openedHead.value);
    if (!payload.success) return FULL;
    const {cursor, complete, stages} = payload.output;
    const chunks = new Map(payload.output.chunks);
    /* FOLYTATÓDÓ FUTÁS: a fej gyűjtő-listája a mienk folytatása. A részek ilyenkor nem változhattak (egy futás
       közben csak gyűjtő-rekord íródik, l. `commit`) - ha mégis, az lehetetlen állapot. Elég az új gyűjtő-rekordokat
       a tükrünkre visszajátszani.
       KÜLÖNBEN (lezárult, vagy nem is volt futás): újraépül minden rész, aminek a verziója változott, ÉS minden
       rész, amit a mi gyűjtő-rekordjaink érintettek. Az utóbbiban a tükrünk a gyűjtött elemeket is hordozza, a
       lemezen viszont a rész verziója akkor sem változik, ha előtte és utána sincs rekordja - pl. ha a futás csak
       gyűjtött elemeket hozott oda, és a záró lap söprése törölte őket. Utána a fej minden gyűjtő-rekordja
       visszajátszódik. */
    const continuing = before.stages.length > 0 && stages.length > before.stages.length
        && before.stages.every((version, index) => stages[index] === version);
    const rebuild = new Set<number>();
    if (continuing) {
        if (chunks.size !== before.chunks.size || [...chunks].some(([index, version]) => before.chunks.get(index) !== version)) return FULL;
    } else {
        for (const index of before.dirty) rebuild.add(index);
        for (const index of new Set([...chunks.keys(), ...before.chunks.keys()]))
            if (chunks.get(index) !== before.chunks.get(index)) rebuild.add(index);
    }
    const chunkReads = [...rebuild].filter((index) => chunks.has(index));
    const firstStage = continuing ? before.stages.length : 0;
    const stageReads = stages.slice(firstStage).map((_, offset) => firstStage + offset);
    // Egy új nagy tartalom mindig új rekordba kerül, új azonosítóval: a még nem ismert nagy rekordok az újak.
    const knownRefs = new Set([...before.large.values()].map(({ref}) => ref));
    const largeReads = [...disk.large].filter((ref) => !knownRefs.has(ref));

    // 2. A második olvasás: a fej (ugyanaz-e még) és a kulcsok újra, mellettük a kellő rekordok.
    const get = (record: RecordId) => ({op: "get", store: RECORD_STORE, key: keyOf(tag, record)} as const);
    const second = await connection.read([
        META_READ, keyRead, headRead,
        ...chunkReads.map((index) => get({kind: "chunk", index})),
        ...stageReads.map((index) => get({kind: "stage", index})),
        ...largeReads.map((ref) => get({kind: "large", ref})),
    ]);
    if (second.kind !== "read") return second;
    const meta2 = readMeta(second.results[0], fingerprint);
    if (meta2.kind !== "current") return metaUnavailable(meta2);
    if (meta2.epoch !== before.epoch) return FULL;
    const head2 = v.safeParse(headRecordSchema, second.results[2]);
    if (!head2.success || !sameHead(head2.output, head)) return RETRY;
    const disk2 = diskKeysOf(tag, second.results[1]);
    if (disk2 === undefined) return FULL;
    const values = second.results.slice(3);
    const chunkRaws = new Map(chunkReads.map((index, position) => [index, values[position]]));
    const stageRaws = stageReads.map((_, position) => values[chunkReads.length + position]);
    const largeRaws = new Map(largeReads.map((ref, position) => [ref, values[chunkReads.length + stageReads.length + position]]));

    /* Egy elem-rekord kinyitása a helyén és a fej szerinti verzióban - vagy `undefined`. (A nyílt verzió vizsgálata
       csak korai kilépés: a verzió az AAD-ban is áll, egy más verziójú rekordot a GCM is elutasítana - a
       mutáció-próbán ezért ekvivalens.) */
    const openItem = async (record: RecordId, raw: unknown, version: string): Promise<{readonly value: unknown} | undefined> => {
        const parsed = v.safeParse(itemRecordSchema, raw);
        if (!parsed.success || parsed.output.version !== version) return undefined;
        const opened = await unseal(keys.itemKey, aadOf(section.name, record, version), parsed.output.iv, parsed.output.data);
        return opened.kind === "ok" ? {value: opened.value} : undefined;
    };

    // 3. Az újraépülő részek: csak a TÉNYLEGES különbség kerül a tükörbe (a változatlan elem a régi objektum marad).
    const large = new Map<string, LargeRef<T>>();
    for (const [id, ref] of before.large) if (!rebuild.has(chunkOf(id))) large.set(id, ref);
    const put: MirrorItem<T>[] = [];
    const remove: string[] = [];
    for (const index of rebuild) {
        let storedItems: readonly StoredItem[] = [];
        const version = chunks.get(index);
        if (version !== undefined) {
            const opened = await openItem({kind: "chunk", index}, chunkRaws.get(index), version);
            const found = opened === undefined ? undefined : chunkItems(opened.value, index);
            if (found === undefined) return FULL;
            storedItems = found;
        }
        const old = before.mirror.items.chunks[index];
        const present = new Set<string>();
        for (const storedItem of storedItems) {
            present.add(storedItem._id);
            let item: MirrorItem<T> | undefined;
            if (storedItem.large === undefined) item = mirrorItemOf(section, storedItem, storedItem.content);
            else {
                const [ref, largeVersion] = storedItem.large;
                const known = before.large.get(storedItem._id);
                if (known !== undefined && known.ref === ref && known.version === largeVersion) item = frozenItem(storedItem, known.content);
                else if (largeRaws.has(ref)) {
                    const opened = await openItem({kind: "large", ref}, largeRaws.get(ref), largeVersion);
                    item = opened === undefined ? undefined : mirrorItemOf(section, storedItem, opened.value);
                }
            }
            if (item === undefined) return FULL;
            const previous = old?.get(item._id);
            const kept = previous !== undefined && sameItem(previous, item) ? previous : item;
            if (kept !== previous) put.push(kept);
            if (storedItem.large !== undefined) large.set(item._id, {ref: storedItem.large[0], version: storedItem.large[1], content: kept.content});
        }
        for (const id of old?.keys() ?? []) if (!present.has(id)) remove.push(id);
    }
    let mirror = before.mirror;
    if (!continuing) {
        const items = before.mirror.items.with(put, remove);
        if (items !== before.mirror.items || cursor !== before.mirror.cursor || complete !== before.mirror.complete)
            mirror = {cursor, complete, items};
    }

    // 4. A gyűjtő-rekordok visszajátszása (a teljes betöltés `decode`-ja szerint), a tényleges különbséggel.
    const dirty = new Set<number>(continuing ? before.dirty : []);
    for (const [position, raw] of stageRaws.entries()) {
        const index = firstStage + position;
        const version = stages[index];
        const opened = version === undefined ? undefined : await openItem({kind: "stage", index}, raw, version);
        const page = opened === undefined ? undefined : v.safeParse(stagePayloadSchema, opened.value);
        if (page === undefined || !page.success) return FULL;
        const pagePut: MirrorItem<T>[] = [];
        for (const storedItem of page.output.put) {
            // A gyűjtő-rekord a tartalmat mindig magában hordozza (l. `decode`).
            const item = storedItem.large === undefined ? mirrorItemOf(section, storedItem, storedItem.content) : undefined;
            if (item === undefined) return FULL;
            const previous = mirror.items.get(item._id);
            if (previous === undefined || !sameItem(previous, item)) pagePut.push(item);
        }
        const current = mirror;
        mirror = applyChange(current, {cursor: page.output.cursor, complete: page.output.complete, put: pagePut,
            remove: page.output.remove.filter((id) => current.items.has(id)), contentChanged: [], done: false});
        for (const id of [...page.output.put.map(({_id}) => _id), ...page.output.remove]) dirty.add(chunkOf(id));
    }

    const state: SectionState<T> = {tag, epoch: before.epoch, head, mirror, chunks, stages, dirty, large};
    // A végén a lemez kulcsai: pontosan az új állapot rekordjai - egy árva vagy hiányzó rekord a teljes betöltésé.
    return keysMatch(disk2, state) ? {kind: "loaded", state} : FULL;
}

/* ------------------------------------------------------------------------------------------------
   A NYITÁSKORI ELŐKÉSZÍTÉS */

/* Mi történt a régi tartalommal: `undefined` = maradt; különben mind törlődött, és ez az oka (l. `MetaState`). */
export type DatabaseReset = "missing" | "replaced" | "malformed";

type PrepareOutcome =
    | {readonly kind: "ready"; readonly reset: DatabaseReset | undefined}
    | {readonly kind: "unavailable"; readonly reason: string};

/* A törlés feltétele: a meta-rekord addigi állapota. A rossz alakú rekordra nem írható feltétel (idb.ts
   `Expectation`: egy más alakú rekord egyiket sem teljesíti), ott a törlés feltétel nélküli. */
function resetCondition(meta: Exclude<MetaState, {readonly kind: "current"}>): Expectation[] {
    switch (meta.kind) {
        case "missing":
            return [metaExpectation(undefined)];
        case "replaced":
            return [metaExpectation(meta.epoch)];
        case "malformed":
            return [];
    }
}

/* AZ ADATBÁZIS ELŐKÉSZÍTÉSE A NYITÁSKOR (openLocalStore.ts): a meta-rekordnak a mi kulcsaink
   ujjlenyomatát kell hordoznia. Ha nem így van - új adatbázis, cserélt eszköz-titok, sérült meta -,
   minden rekord törlődik, és új korszak indul, egy tranzakcióban. Hogy mi volt, az a kimenetben áll: a
   hívó dönti el, mit jelent (E2EE.md 6.6 F3b-2: a cserélt titok csendes, a sérült meta jelentendő).

   ZÁR NÉLKÜL, FELTÉTELLEL. Két egyszerre nyíló lap ugyanazt látja, és mindkettő törölne. A törlés
   feltétele a meta-rekord addigi állapota (a korszaka, vagy hogy nincs), tehát csak az egyik írása megy
   át; a másiké `conflict`, és újraolvasva már a kész meta-rekordot találja. Egy zár ugyanezt adná, de
   egy türelmi idővel és egy újabb hibaúttal (egy lefagyott lap tarthatja). A rossz alakú meta-rekordnál
   a feltétel nélküli törlés legrosszabb esetben a másik lap épp feltöltött tárát törli még egyszer: annak
   a következő írása az új korszak miatt `conflict`, újraolvas, és a szerverről pótol - gyorsítótár. */
export async function prepareDatabase(connection: Connection, fingerprint: string): Promise<PrepareOutcome> {
    for (let attempt = 0; attempt < ATTEMPTS_ON_CONFLICT; attempt++) {
        const read = await connection.read([META_READ]);
        if (read.kind !== "read") return read;
        const meta = readMeta(read.results[0], fingerprint);
        if (meta.kind === "current") return {kind: "ready", reset: undefined};
        const outcome = await connection.write(resetCondition(meta), resetOps(fingerprint));
        if (outcome.kind === "committed") return {kind: "ready", reset: meta.kind};
        if (outcome.kind === "unavailable") return outcome;
    }
    return {kind: "unavailable", reason: "meta-conflict"};
}

/* ------------------------------------------------------------------------------------------------
   A TÁR */

/* @param connection   a helyi adatbázis kapcsolata - a nyitó adja (openLocalStore.ts), miután a meta-rekordot
                       rendbe tette (`prepareDatabase`);
   @param keys         a fej-, elem- és címke-kulcs (localKeys.ts) - a lezárás elengedi őket;
   @param fingerprint  a kulcsok ujjlenyomata: a tár csak olyan adatbázison dolgozik, amelynek a
                       meta-rekordja ezt hordozza (l. `MetaState`), és a `clearAll` új meta-rekordja is
                       ezt viszi. */
export function createIndexedDbStore(connection: Connection, keys: StoreKeys, fingerprint: string): LocalStore {
    let open: StoreKeys | undefined = keys;
    const registry = new SectionRegistry();

    /* A sérült szekció újraírása a megmaradt tükörből: minden rekordja törlődik, és a tükör friss
       részekbe, nagy rekordokba és fejbe kerül (kurzor nélkül, nem teljesként). A feltétel a korszak és -
       ha a fej alakja ép volt - a fej tokenje; egy rossz alakú fejnek nincs tokenje, ott a korszak
       egyedül: az újraírás az egész szekciót cseréli, tehát egy közben író másik lappal sem keveredhet. */
    async function repair<T>(section: SectionDescriptor<T>, current: StoreKeys, tag: string, epoch: string,
                             decoded: Decoded<T>): Promise<{readonly kind: "repaired"; readonly state: SectionState<T>} | typeof CONFLICT | {readonly kind: "unavailable"; readonly reason: string}> {
        const indices = decoded.mirror.items.chunks.flatMap((part, index) => part === undefined ? [] : [index]);
        const plan = await planChunks(section.name, current, tag, decoded.mirror, indices, {chunks: new Map(), large: new Map()});
        const head = await sealHead(section.name, current, decoded.mirror, plan.chunks, []);
        const ops: WriteOp[] = [{op: "delete", store: RECORD_STORE, key: sectionRange(tag)}, ...plan.ops, headPut(tag, head)];
        const expectations = decoded.headToken === null ? [metaExpectation(epoch)]
            : [metaExpectation(epoch), {store: RECORD_STORE, key: keyOf(tag, HEAD), token: decoded.headToken}];
        const outcome = await connection.write(expectations, ops);
        if (outcome.kind !== "committed") return outcome;
        return {kind: "repaired", state: {tag, epoch, head, mirror: decoded.mirror, chunks: plan.chunks, stages: [],
            dirty: new Set(), large: plan.large}};
    }

    /* Egy szekció kezelője (store.ts `SectionStore`): az állapota (a tükör és a lemez verziói) a sajátja. */
    function section<T>(descriptor: SectionDescriptor<T>): SectionStore<T> {
        let state: SectionState<T> | undefined;
        registry.register(descriptor.name, () => {
            state = undefined;
        });
        /* A kulcsos címke (localKeys.ts `sectionTag`): kezelőnként egyszer számoljuk. */
        let cachedTag: Promise<string> | undefined;
        const tagOf = (current: StoreKeys): Promise<string> => (cachedTag ??= sectionTag(current.sectionTagKey, descriptor.name));

        /* A TELJES betöltés: a szekció minden rekordja egy olvasásban, teljes ellenőrzéssel, és ha kell, javítással. */
        async function loadAll(): Promise<LoadResult<T>> {
            for (let attempt = 0; attempt < ATTEMPTS_ON_CONFLICT; attempt++) {
                const current = open;
                if (current === undefined) return CLOSED;
                const tag = await tagOf(current);
                const read = await connection.read([
                    META_READ,
                    {op: "getAllKeys", store: RECORD_STORE, range: sectionRange(tag)},
                    {op: "getAll", store: RECORD_STORE, range: sectionRange(tag)},
                ]);
                if (read.kind !== "read") return read;
                /* A meta-rekordot a nyitó írja (`prepareDatabase`). Ha hiányzik vagy rossz, a tár nem ismeri a
                   korszakát; ha más kulcsoké, a rekordok sem a mieink - a dekódolásig el sem jutunk, mert az a
                   másik kulcskészlet minden rekordját sérültnek látná, és „kijavítaná". */
                const meta = readMeta(read.results[0], fingerprint);
                if (meta.kind !== "current") return metaUnavailable(meta);
                const {epoch} = meta;
                const decoded = await decode(descriptor, current, tag, read.results[1], read.results[2]);
                if (decoded.failures.length === 0) {
                    state = {tag, epoch, head: decoded.head, mirror: decoded.mirror, chunks: decoded.chunks,
                        stages: decoded.stages, dirty: decoded.dirty, large: decoded.large};
                    return loadedOf(state);
                }
                const repaired = await repair(descriptor, current, tag, epoch, decoded);
                if (repaired.kind === "conflict") continue;
                if (repaired.kind === "unavailable") return repaired;
                state = repaired.state;
                return {kind: "loaded", mirror: decoded.mirror, version: versionOf(repaired.state),
                    integrity: {kind: "repaired", failures: decoded.failures}};
            }
            return {kind: "unavailable", reason: "repair-conflict"};
        }

        /* A betöltés (l. a fejkommentet): állapot nélkül teljes; állapottal részleges - ha a fej a két olvasás
           között újra változott, elölről, legfeljebb `ATTEMPTS_ON_CONFLICT`-szor, és bármi váratlannál teljes. */
        async function load(): Promise<LoadResult<T>> {
            const known = state;
            if (known !== undefined) {
                for (let attempt = 0; attempt < ATTEMPTS_ON_CONFLICT; attempt++) {
                    const current = open;
                    if (current === undefined) return CLOSED;
                    const outcome = await reload(connection, fingerprint, descriptor, current, known);
                    if (outcome.kind === "retry") continue;
                    if (outcome.kind === "unavailable") return outcome;
                    if (outcome.kind === "unchanged") return loadedOf(known);
                    if (outcome.kind === "full") break;
                    state = outcome.state;
                    return loadedOf(outcome.state);
                }
            }
            return loadAll();
        }

        async function commit(expected: StoreVersion, change: Change<T>): Promise<CommitResult> {
            const current = open;
            if (current === undefined) return CLOSED;
            const before = state;
            // A verzió csak abból az állapotból jöhet, amit ez a kezelő adott: ha nincs vagy más, a hívó régi
            // állapotból számolt - olvasson újra.
            if (before === undefined || !expected.matches(versionOf(before))) return CONFLICT;
            /* A hívó eleme csak akkor kerül a kezelő saját tükrébe változatlanul, ha változtathatatlan (a mag minden
               elemet fagyasztva gyárt); egy írható objektumot lemásolunk (mirror.ts `immutableItem`). */
            const safe: Change<T> = {...change, put: change.put.map(immutableItem)};
            const next = applyChange(before.mirror, safe);
            /* A semmit nem érintő változás nem ír - kivéve a záró lapot, ha függő gyűjtő-rekordokat talál: azokat
               üresen is beépíti, így egy záró lap után soha nem marad gyűjtő-rekord. */
            if (next === before.mirror && !(change.done && before.stages.length > 0)) return {kind: "committed", version: versionOf(before)};

            const touched = new Set([...change.put.map(({_id}) => chunkOf(_id)), ...change.remove.map(chunkOf)]);
            const ops: WriteOp[] = [];
            let {chunks, large, stages, dirty} = before;
            if (!change.done) {
                /* NEM ZÁRÓ LAP (a szerver szerint jön még lap): egy új gyűjtő-rekordba - az első szinkron és az
                   újrakezdési kör lapjai, és egy teljes tükrön a több lapos delta is. A részeket a futás záró lapja
                   építi fel egyszer: enélkül egy több lapos delta, ami laponként sok részt érint (1000 véletlen elem
                   a 256-ból kb. 251-et), laponként az egész tárat újraírná (MÉRVE 2026-12-01, 50 000 idézet, öt lap
                   ezer-ezer változással: laponként ~1,5 s 4× fojtással). `add`, nem `put`: egy ott álló rekordot
                   (ami a fej szerint nem létezhet) nem írunk felül - conflict. */
                const index = before.stages.length;
                const version = newToken();
                const sealed = await seal(current.itemKey, aadOf(descriptor.name, {kind: "stage", index}, version), stageJson(safe));
                ops.push({op: "add", store: RECORD_STORE, key: keyOf(before.tag, {kind: "stage", index}), value: {version, ...sealed}});
                stages = [...before.stages, version];
                dirty = new Set([...before.dirty, ...touched]);
            } else {
                // Záró lap: az érintett részek - a futás gyűjtő-rekordjai által érintettek is - újraírva.
                const plan = await planChunks(descriptor.name, current, before.tag, next, new Set([...before.dirty, ...touched]), before);
                ops.push(...plan.ops);
                for (const index of before.stages.keys())
                    ops.push({op: "delete", store: RECORD_STORE, key: keyOf(before.tag, {kind: "stage", index})});
                ({chunks, large} = plan);
                stages = [];
                dirty = new Set();
            }
            const head = await sealHead(descriptor.name, current, next, chunks, stages);
            ops.push(headPut(before.tag, head));
            const outcome = await connection.write(
                [metaExpectation(before.epoch), {store: RECORD_STORE, key: keyOf(before.tag, HEAD), token: before.head?.token}], ops);
            switch (outcome.kind) {
                case "committed": {
                    const written: SectionState<T> = {...before, head, mirror: next, chunks, stages, dirty, large};
                    state = written;
                    return {kind: "committed", version: versionOf(written)};
                }
                case "conflict":
                    /* Más írt közben: a kezelő tükre elavult, de hiteles és önmagában ép - a hívó újraolvas, és a
                       betöltés ebből csak a változást olvassa. */
                    return CONFLICT;
                case "unavailable":
                    return outcome;
            }
        }

        return {load, commit};
    }

    /* A törlés feltétele a meta-rekord korszaka: ha közben egy másik lap is törölt (új korszak), újraolvasunk
       és újra próbáljuk. Más kulcsok meta-rekordját nem írjuk felül - egy régi kulcsú tár ne írhassa vissza
       a régi ujjlenyomatot egy már új kulcsokkal nyitott adatbázisba. */
    async function clearAll(): Promise<ClearResult> {
        if (open === undefined) return CLOSED;
        for (let attempt = 0; attempt < ATTEMPTS_ON_CONFLICT; attempt++) {
            const read = await connection.read([META_READ]);
            if (read.kind !== "read") return read;
            const meta = readMeta(read.results[0], fingerprint);
            if (meta.kind !== "current") return metaUnavailable(meta);
            const outcome = await connection.write([metaExpectation(meta.epoch)], resetOps(fingerprint));
            if (outcome.kind === "committed") {
                registry.forgetAll();
                return {kind: "cleared"};
            }
            if (outcome.kind === "unavailable") return outcome;
        }
        return {kind: "unavailable", reason: "meta-conflict"};
    }

    return {
        section,
        clearAll,
        close: () => {
            open = undefined;
            registry.forgetAll();
            connection.close();
        },
    };
}
