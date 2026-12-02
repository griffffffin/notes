/* A SZINKRON TISZTA MAGJA - a helyi tükör, és a szerver lapjainak alkalmazása rá (E2EE.md 6.4,
   6.6 F3b-2).

   MI A „TÜKÖR". A szekció elemeinek helyi másolata: minden elem a szerkezeti mezőivel (_id,
   order, seq) és a VISSZAFEJTETT tartalmával. A felület ebből rajzol, a keresés ebből indexel - a
   szerver csak borítékokat tárol, a tartalmat soha nem látja.

   MIÉRT „TISZTA". Az itteni függvények kimenete CSAK a bemenetüktől függ: nem írnak lemezre, nem
   hívnak hálózatot, nem titkosítanak, nem olvasnak órát. Ettől böngésző nélkül, determinisztikusan
   és kimerítően tesztelhetők (mutáció-próbával is), és a szabályaik egyetlen helyen élnek - a két
   tár-háttér (memória és IndexedDB) nem ismétli, csak tárolja az eredményt. A titkosítás a HATÁROKON
   történik: a hálózat felől a lap már visszafejtve érkezik ide (a szinkron-motor fejti, F3b-3), a
   lemez felé pedig az IndexedDB-tár titkosít írás előtt (indexedDbStore.ts). A kulcs ide be sem jön.

   A LAP. A szerver lapja (controllers/sync.js) a kurzortól a következő kurzorig MINDEN változást
   hoz: a változott elemeket és a törlések sírköveit, seq-sorrendben. Ide már a motor által
   visszafejtett alakja érkezik (DecodedPage): minden elemnél vagy a tartalom, vagy a sérülés fajtája.
   A lap alakját (típusok, egész számok, a done/count/fejléc kötés) a motor sémája ellenőrzi; a mag
   a lap TARTALMÁNAK következetességét nézi (folytonosság, ismétlődő azonosító, darabszám).

   A KIMENET ADAT, NEM MŰVELET. Az applyPage nem módosít semmit: egy `Change`-et ad (mit kell
   felírni, eltávolítani), és a `next` tükröt (= applyChange(tükör, change)). A tár a `change`-et egy
   tranzakcióban írja (az IndexedDB-nél egy lap = egy tranzakció, kész műveletlistával), a felület a
   `next`-et kapja. A régi tükör érintetlen marad - a React így biztonságosan összevetheti a régi és
   az új pillanatképet. Az elemek egy szerkezetileg megosztott térképben élnek (itemMap.ts): egy lap
   csak a változott részeket másolja, nem a teljes tükröt. */

import {ItemMap} from "./itemMap";

/* MIÉRT SÉRÜLT EGY ELEM (E2EE.md 6.6 „Hibás boríték"): "gcm" = a boríték nem a mi kulcsunkkal vagy
   nem ehhez a helyhez készült (sérülés, kliens-hiba, vagy aki közvetlenül az adatbázisba ír); "json"
   és "schema" = a GCM rendben, tehát a mi kódunk írta, de egy másik verzió más alakkal. Az értékek
   listája is innen jön: a lemezes tár ezzel ellenőrzi a visszaolvasott jelölőt (egy saját másolat
   némán elcsúszhatna). */
export const DAMAGES = ["gcm", "json", "schema"] as const;
type Damage = (typeof DAMAGES)[number];

/* A TÜKÖR VÁLTOZTATHATATLAN - és ez nem megállapodás, hanem ki van kényszerítve, két rétegben.

   MIÉRT KELL. A tükörre több hely épít úgy, hogy NEM másol: a térkép a változatlan részeit a régi
   pillanatképpel közösen használja (itemMap.ts), a felület az objektum-azonosságból tudja, mit nem
   kell újrarajzolni, a lemezes tár pedig a következő íráshoz a hívóval UGYANAZT a tükröt tartja
   (indexedDbStore.ts) - egy másolat 50 000 elemnél tíz megabájtokkal növelné a memória-igényt. Ha
   bárki átírna egy tükörbeli elemet vagy tartalmat, az egy régi pillanatképet is átírna, a lemezes tár
   pedig a következő íráskor egy el nem mentett változatot írna ki - csendben (MÉRVE 2026-11-27: a
   szerződés-teszt a régi kódon pontosan ezt mutatta).

   A KÉT RÉTEG: (1) TÍPUS - a tartalom mélyen csak olvasható (`Immutable`), így egy átírást már a fordító
   megfog; az elem mezői eleve `readonly`-k. (2) FUTÁS - ami a tükörbe kerül, az fagyasztott
   (`Object.freeze`, a beágyazott objektumokra is): ha egy kód mégis átírná, az ES-modulok szigorú
   módjában azonnal `TypeError` - hangosan, nem némán. A fagyasztás elemenként egyszeri, és csak a
   saját mezőit járja be. */
export type Immutable<T> = T extends readonly (infer U)[] ? readonly Immutable<U>[]
    : T extends object ? {readonly [K in keyof T]: Immutable<T[K]>} : T;

/* Egy JSON-alakú érték fagyasztása a beágyazott objektumaival együtt. A már fagyasztottat nem járja be
   újra: ami fagyasztott, azt mi fagyasztottuk, tehát a belseje is az. (Az újrabejárás is helyes eredményt
   adna, csak lassabban - a mutáció-próbán ezért ekvivalens.) */
function deepFreeze<T>(value: T): T {
    if (typeof value === "object" && value !== null && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const nested of Object.values(value)) deepFreeze(nested);
    }
    return value;
}

/* Egy tartalom a tükörbe: fagyasztva, és a típusa is ezt mondja. A TypeScript egy általános `T`-re nem
   tudja belátni, hogy a `T` érték `Immutable<T>`-ként is megállja a helyét (a feltételes típust nem bontja
   ki), ezért itt - és CSAK itt - kimondjuk; a kimondás igaz, mert közvetlenül előtte a fagyasztás
   megtörtént. Minden tartalom ezen át lép a tükörbe (mag, memória-tár, lemezes tár). */
export function immutableContent<T>(content: T): Immutable<T> {
    deepFreeze(content);
    // oxlint-disable-next-line typescript/consistent-type-assertions
    return content as Immutable<T>;
}

/* Egy elem a tárba: ha már változtathatatlan (fagyasztott - a mag minden elemet így gyárt), változatlanul,
   különben (pl. egy kézzel épített, a hívónál írható objektum) MÁSOLATKÉNT, fagyasztva. Így a tár soha nem
   oszt meg olyat, amit a hívó később átírhat - és a fő úton mégsem másol. (A fagyasztott elem másolása is
   helyes eredményt adna, csak a memóriát duplázná - a mutáció-próbán ezért ekvivalens.) */
export function immutableItem<T>(item: MirrorItem<T>): MirrorItem<T> {
    return Object.isFrozen(item) && Object.isFrozen(item.content) ? item : deepFreeze(structuredClone(item));
}

export type MirrorItem<T> = {
    readonly _id: string;
    readonly order: number;
    /* A legutóbb látott változat sorszáma - akkor is, ha az a változat sérült. */
    readonly seq: number;
    /* Az utolsó ÉP tartalom ezen az eszközön. `undefined`: ennek az elemnek itt még soha nem volt ép
       változata - és ha `damage` is van, a tartalma senki számára nem olvasható. */
    readonly content: Immutable<T> | undefined;
    /* A legutóbbi változat sérülése. Ha van, a `content` (ha van) a korábbi, ép változat: a hibás
       verzió nem írja felül, csak megjelöli (E2EE.md 6.6). */
    readonly damage: Damage | undefined;
    /* Megerősítve-e a JELENLEGI körben. `false`: az elem egy szerver-oldali újrakezdés (`reset`)
       ELŐTTRŐL való, és a friss teljes szinkron még nem hozta újra. Ha a kör végéig sem hozza, a
       szerveren már nincs meg, és a söprés törli (l. lent: „mark-and-sweep"). */
    readonly confirmed: boolean;
};

export type Mirror<T> = {
    /* A szerver átlátszatlan kurzora: meddig jutottunk el a változásokban. `null` = még soha nem
       szinkronizált (a szerver erre teljes szinkront kezd). A mag nem értelmezi, csak összeveti. */
    readonly cursor: string | null;
    /* Teljes-e a tükör: egy teljes szinkron végigért, és azóta nem kezdődött új kör. Nélküle egy
       félbeszakadt első szinkron részhalmaza teljes listának látszana (E2EE.md 6.6). */
    readonly complete: boolean;
    readonly items: ItemMap<MirrorItem<T>>;
};

export type DecodedItem<T> =
    | {readonly _id: string; readonly order: number; readonly seq: number; readonly content: T}
    | {readonly _id: string; readonly order: number; readonly seq: number; readonly damage: Damage};

export type Tombstone = {readonly _id: string; readonly seq: number};

type PageBody<T> = {
    readonly cursor: string;
    readonly reset: boolean;
    readonly items: readonly DecodedItem<T>[];
    readonly deleted: readonly Tombstone[];
};
/* A záró lap (`done`) hozza az elemszámot - a típus ki is mondja: `count` CSAK ott van. */
export type DecodedPage<T> =
    | (PageBody<T> & {readonly done: false})
    | (PageBody<T> & {readonly done: true; readonly count: number});

export type Change<T> = {
    readonly cursor: string;
    readonly complete: boolean;
    /* Felírandó (új vagy felülírt) elemek, és a törlendő azonosítók - a kettő diszjunkt. */
    readonly put: readonly MirrorItem<T>[];
    readonly remove: readonly string[];
    /* Akiknek az ép TARTALMA (a hivatkozása) változott: a felület ebből tudja, mely kártyák
       rajzolódnak újra. (A lemezes tár nem ebből dönt: ott egy rész az elemei metaadatát és tartalmát
       együtt hordozza, tehát minden `put` és `remove` újraírja a részét - E2EE.md 6.6 F3b-2, „C+".) */
    readonly contentChanged: readonly string[];
    /* A lap zárja-e a futást: a szerver szerint most nincs több lap (a lap `done`-ja). A lemezes tár
       ebből tudja, mikor építse fel a részeit: a nem záró lapokat gyűjtő-rekordba írja, és a záró lap
       építi fel egyszer, amit a futás érintett - egy több lapos delta így nem írja újra laponként az egész
       tárat (indexedDbStore.ts). Záró lap után a tükör mindig teljes (l. applyPage). */
    readonly done: boolean;
};

export type PageOutcome<T> =
    /* A lap nem a tükör kurzorára válaszol (közben egy másik lap már előrébb vitte, vagy rossz
       sorrendben jött): nem alkalmazható, semmi nem változik. */
    | {readonly kind: "stale"}
    /* Egy azonosító kétszer szerepel a lapon (elemként és/vagy sírkőként) - a szerver ilyet nem
       küld; a lap nem kerül be. */
    | {readonly kind: "invalidPage"; readonly duplicateId: string}
    /* A záró lap után a tükör elemszáma nem egyezik a szerverével: protokoll-hiba. Semmi nem íródik
       - a kezelés (újraszinkron + jelentés) a motor dolga (E2EE.md 6.4 „Elemszám-riasztó"). */
    | {readonly kind: "countMismatch"; readonly expected: number; readonly actual: number}
    | {
        readonly kind: "applied";
        readonly change: Change<T>;
        /* Az új tükör. Ha a lap semmit nem változtatott (üres delta), ez UGYANAZ az objektum, mint a
           bemenet - a felület így nem rajzol újra, és a motor a tárba írást is kihagyhatja. */
        readonly next: Mirror<T>;
        /* Ez a lap teljes újraszinkront kezdett egy NEM ÜRES tükrön. A vészfék ezeket számolja (E2EE.md
           6.6 F3b-3: legfeljebb egy automatikus 24 órán belül); egy üres tükör első szinkronja nem
           ilyen. */
        readonly fullResync: boolean;
    };

export const emptyMirror = <T>(): Mirror<T> => ({cursor: null, complete: false, items: ItemMap.empty()});

/* KÉT JSON-ÉRTÉK TARTALMI EGYEZÉSE (a kulcsok sorrendjétől függetlenül). Azért kell, mert a
   szerver minden mentéskor új borítékot ad - akkor is, ha csak a sorrend változott, vagy egy
   szerkesztés visszaállt az eredetire -, a visszafejtett tartalom pedig minden alkalommal új
   objektum. Egyező tartalomnál a RÉGI objektum marad: a kártya nem rajzolódik újra, a vödör nem
   íródik újra. Csak JSON-alakokra (objektum, tömb, szöveg, szám, logikai, null) - más a tartalomban
   nem fordulhat elő, mert JSON-ból jön. */
export function sameJson(left: unknown, right: unknown): boolean {
    if (left === right) return true;
    if (typeof left !== "object" || typeof right !== "object" || left === null || right === null) return false;
    if (Array.isArray(left) || Array.isArray(right)) {
        if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
        return left.every((value: unknown, index) => sameJson(value, right[index]));
    }
    const leftEntries = Object.entries(left);
    const rightValues = new Map<string, unknown>(Object.entries(right));
    return leftEntries.length === rightValues.size
        && leftEntries.every(([key, value]: [string, unknown]) => rightValues.has(key) && sameJson(value, rightValues.get(key)));
}

/* Egy `Change` alkalmazása. A tár is ezt az eredményt tárolja el (a memória-tár szó szerint ezzel
   számol, az IndexedDB-tár ugyanezt írja szét vödrökre - a közös szerződés-teszt köti a kettőt).

   AZONOSSÁG, SZÁNDÉKOSAN: ha a változás semmit nem érint, a bemenet jön vissza; ha csak a fejléc
   (kurzor, `complete`) változik, az új tükör a RÉGI `items`-objektumot kapja. A felület az
   objektum-azonosságból tudja, hogy nincs mit újrarajzolni (E2EE.md 6.6: a háttér-szinkron nem
   villan). Különben: új térkép, ami csak a változott részeket másolja (itemMap.ts) - a régi tükör
   érintetlen. */
export function applyChange<T>(mirror: Mirror<T>, change: Change<T>): Mirror<T> {
    const items = mirror.items.with(change.put, change.remove);
    if (items === mirror.items && change.cursor === mirror.cursor && change.complete === mirror.complete) return mirror;
    return {cursor: change.cursor, complete: change.complete, items};
}

/* Az első azonosító, ami kétszer szerepel a lapon - elemként, sírkőként vagy a kettő között. */
function firstDuplicateId<T>(page: DecodedPage<T>): string | undefined {
    const seen = new Set<string>();
    for (const {_id} of [...page.items, ...page.deleted]) {
        if (seen.has(_id)) return _id;
        seen.add(_id);
    }
    return undefined;
}

/* Egy beérkező változat a meglévő elem helyére. Ép változatnál egyező tartalom esetén a RÉGI
   tartalom-objektum marad (l. sameJson); sérült változatnál az utolsó ép tartalom marad meg, a
   változat csak megjelöli. A beérkező változat a jelenlegi kör része: megerősített. */
function merge<T>(existing: MirrorItem<T> | undefined, incoming: DecodedItem<T>): MirrorItem<T> {
    const base = {_id: incoming._id, order: incoming.order, seq: incoming.seq, confirmed: true};
    if ("damage" in incoming) return Object.freeze({...base, content: existing?.content, damage: incoming.damage});
    const kept = existing?.content;
    const content = kept !== undefined && sameJson(kept, incoming.content) ? kept : immutableContent(incoming.content);
    return Object.freeze({...base, content, damage: undefined});
}

/* Egy lap alkalmazása a tükörre.

   @param from  a kurzor, AMIVEL a lapot kértük. Ha nem a tükör mostani kurzora, a lap egy már
                túlhaladott állapotra válaszol (FOLYTONOSSÁG-ŐR): `stale`, semmi nem változik.

   A SORSZÁM-SZABÁLY: egy elemet csak NAGYOBB seq-ű változat ír felül, és egy sírkő csak a nála
   kisebb seq-ű elemet törli (E2EE.md 6.4). Az egyenlő seq ugyanaz a változat: kihagyjuk (egy
   megismételt lap így nem árt).

   A SZERVER-OLDALI ÚJRAKEZDÉS (`reset`) - „MARK-AND-SWEEP" (jelöld meg, aztán söpörd ki; a
   szemétgyűjtés ismert mintája, a user döntése 2026-11-05). A szerver akkor kezd teljes
   szinkront, ha a kurzorunk már nem folytatható (más generáció - pl. egy mentésből visszaállított
   adatbázis -, a sírkő-padló alatti kurzor, vagy nincs kurzor). Ilyenkor a tükröt NEM töröljük:
     - JELÖLÉS: minden meglévő elem megerősítetlen lesz (`confirmed: false`), a tükör nem teljes;
     - a friss teljes szinkron minden lapja megerősíti, amit hoz. A megerősítetlen elemet a beérkező
       változat a seq-étől FÜGGETLENÜL felülírja: egy visszaállított adatbázis számlálója kisebb is
       lehet a miénknél, a seq-összevetés tehát nem megy át a kör határán;
     - SÖPRÉS: a kör záró lapján (`done`) minden még megerősítetlen elem törlődik - a szerveren már
       nincs meg.
   Miért nem azonnali törlés: (1) a sérült elem utolsó ÉP helyi példánya így a kört is túléli (egy
   sérült szerver-változat mellett ez lehet az egyetlen olvasható példány); (2) a lista az újraszinkron
   alatt nem ürül ki, csak a végén tűnik el, ami tényleg eltűnt. A biztonságon nem változtat: a
   lemezen lévő régi bájtok a törléssel sem tűnnének el (a böngésző a törölt értéket is megőrzi,
   E2EE.md 6.5 T2) - a valódi törlés az eszköz-titok törlése; a szerver pedig mindkét változatban
   azt állíthatja helyre, amit akar (a rendelkezésre állást az E2EE nem védi, E2EE.md 1.).

   A ZÁRÓ LAP (`done`): a söprés után a tükör teljes, és az elemszámának egyeznie kell a szerverével.
   Ha nem egyezik: `countMismatch`, és SEMMI nem íródik. A söprés az egész tükröt végignézi, ezért
   CSAK akkor fut, ha lehet mit söpörni: egy kész tükörben (reset nélkül) nincs megerősítetlen elem -
   a `complete` csak a söprés után lesz igaz, és utána csak a reset vehet el a megerősítésből. MÉRVE
   (a Pi-n, 50 000 elem): a feltétel nélküli söprés minden záró lapot ~25-45 ms-mal drágított, az üres
   deltát is. */
export function applyPage<T>(mirror: Mirror<T>, from: string | null, page: DecodedPage<T>): PageOutcome<T> {
    if (from !== mirror.cursor) return {kind: "stale"};
    const duplicateId = firstDuplicateId(page);
    if (duplicateId !== undefined) return {kind: "invalidPage", duplicateId};

    const put = new Map<string, MirrorItem<T>>();
    const remove = new Set<string>();
    const contentChanged = new Set<string>();
    // Egy elem jelenlegi állapota a lap feldolgozása KÖZBEN: amit a lap már törölt, az nincs; amit
    // felírt, az a felírt változat; különben a tükörbeli. (A törölt-ellenőrzés ma nem megfigyelhető -
    // egy azonosító egy lapon egyszer szerepel, a söprés pedig idempotens; a mutáció-próbán ezért
    // ekvivalens. A ciklusok egy későbbi átrendezése ellen áll itt.)
    const current = (id: string): MirrorItem<T> | undefined =>
        remove.has(id) ? undefined : put.get(id) ?? mirror.items.get(id);

    if (page.reset)
        for (const item of mirror.items.values())
            if (item.confirmed) put.set(item._id, Object.freeze({...item, confirmed: false}));

    for (const incoming of page.items) {
        const existing = current(incoming._id);
        if (existing !== undefined && existing.confirmed && existing.seq >= incoming.seq) continue;
        const merged = merge(existing, incoming);
        if (merged.content !== existing?.content) contentChanged.add(incoming._id);
        put.set(incoming._id, merged);
    }
    for (const tombstone of page.deleted) {
        const existing = current(tombstone._id);
        if (existing === undefined || (existing.confirmed && existing.seq >= tombstone.seq)) continue;
        // Az azonosító a lapon egyszer szerepel (l. fent), tehát a meglévő elem a TÜKÖRBEN van.
        put.delete(tombstone._id);
        remove.add(tombstone._id);
    }

    let complete = page.reset ? false : mirror.complete;
    if (page.done) {
        // Tiszta gyorsítás (l. fent): mindig söpörve is ugyanez volna az eredmény - a mutáció-próbán
        // ezért ekvivalens. A két szélét (reset nélküli záró lap egy körben, reset egy kész tükrön)
        // egy-egy teszt méri.
        if (page.reset || !mirror.complete) {
            for (const item of mirror.items.values()) {
                if (current(item._id)?.confirmed === false) {
                    put.delete(item._id);
                    remove.add(item._id);
                }
            }
        }
        complete = true;
    }

    const change: Change<T> = {
        cursor: page.cursor,
        complete,
        put: [...put.values()],
        remove: [...remove],
        contentChanged: [...contentChanged],
        done: page.done,
    };
    const next = applyChange(mirror, change);
    if (page.done && next.items.size !== page.count)
        return {kind: "countMismatch", expected: page.count, actual: next.items.size};
    return {kind: "applied", change, next, fullResync: page.reset && mirror.items.size > 0};
}
