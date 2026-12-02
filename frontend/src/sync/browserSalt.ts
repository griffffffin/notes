/* A BÖNGÉSZŐ-SÓ - böngészőnként egyszer születő 32 véletlen bájt, a saját IndexedDB-adatbázisában
   (E2EE.md 6.6 F3b-2).

   MIRE KELL. Ebből és a mesterkulcsból származik az eszköz-azonosító és a fiók helyi adatbázisának
   neve (e2ee/localKeys.ts `deriveBrowserIdentity`): fiókonként más, böngészőnként állandó. Nem titok -
   a mesterkulcs nélkül semmit nem nyit -, de STABILNAK kell lennie: ha elveszne vagy megváltozna, a
   böngésző új adatbázis-nevet kapna, a régi helyi tár árván maradna a lemezen (a nevét senki nem tudná
   többé kiszámolni), és teljes újraszinkron következne.

   MIÉRT KÜLÖN ADATBÁZISBAN. A fiókok helyi adatbázisainak NEVÉT épp ez a só adja, tehát nem lehet
   bennük: előbb kell, mint hogy tudnánk, melyiket nyissuk.

   EGY BÖNGÉSZŐ, EGY SÓ - akkor is, ha több lap egyszerre nyílik. A születés (és egy sérült érték
   cseréje) egy BÖNGÉSZŐ-SZINTŰ zár alatt történik: a Web Locks API egy névvel azonosított zárat ad,
   amit egyszerre csak egy lap (vagy worker) tarthat ugyanabban az originben, a többi sorban vár. A zár
   alatt olvasunk, és csak ha nincs (vagy rossz) érték, írunk újat - így két lap soha nem szülhet két
   különböző sót, és az egyik sem dolgozhat egy olyannal, amit a másik közben felülírt. Az írás
   `strict` tartósságú (idb.ts): egy áramszünet ne vihesse el a már kiadott sót.

   SOSEM DOB A KÖRNYEZET MIATT. Ha az IndexedDB nem érhető el, vagy a zár nem jön meg időben, a kimenet
   `unavailable`, és a hívó memória-módba lép (E2EE.md 6.5 „Kiürítés kezelése" (3)). Hogy a böngésző
   egyáltalán ismeri-e a Web Locks API-t, azt a hívó kapuja nézi meg (openLocalStore.ts) - itt a hiánya
   programozói hiba volna, mint egy rossz kulcs vagy egy ismeretlen tároló: hangos, mint az idb.ts-ben. */

import {BROWSER_SALT_BYTES} from "../e2ee/localKeys";
import {openDatabase, type Schema} from "./idb";

export type BrowserSaltOutcome =
    | {readonly kind: "salt"; readonly salt: Uint8Array<ArrayBuffer>}
    | {readonly kind: "unavailable"; readonly reason: string};

/* Az adatbázis és a zár neve. A tesztek egyedi neveket adnak, hogy ne lássák egymás sóját. */
type SaltPlace = {readonly database: string; readonly lock: string};

const PLACE: SaltPlace = {database: "notes-browser", lock: "notes-browser-salt"};
const STORE = "salt";
const KEY = "browser";
const SCHEMA: Schema = {version: 1, stores: [STORE]};

/* MEDDIG VÁRUNK A ZÁRRA. A zár alatti munka ezredmásodperces; ha egy másik lap mégis sokáig tartja
   (egy lefagyasztott lap épp a zár alatt), ne álljon miatta az app indulása: a türelmi idő után
   memória-mód. A várakozást a zár-kérés `signal`-ja szakítja meg - a már megkapott zárat nem. */
const LOCK_WAIT_MS = 10_000;

/* A tárolt érték a lemezről jön, tehát `unknown`: csak egy pontosan 32 bájtos Uint8Array jó. A
   MÁSOLAT saját ArrayBuffer-t kap (a típus is ezt mondja ki), és nem osztozik a beolvasott értékkel. */
function saltOf(stored: unknown): Uint8Array<ArrayBuffer> | undefined {
    return stored instanceof Uint8Array && stored.length === BROWSER_SALT_BYTES ? new Uint8Array(stored) : undefined;
}

async function loadOrCreate(place: SaltPlace): Promise<BrowserSaltOutcome> {
    const opened = await openDatabase(place.database, SCHEMA, () => {
        // A kapcsolat csak erre a pár műveletre él; ha közben elveszik, a következő művelet
        // `unavailable`-t ad, és az lesz a kimenet.
    });
    if (opened.kind !== "open") return opened;
    const {connection} = opened;
    try {
        const read = await connection.read([{op: "get", store: STORE, key: KEY}]);
        if (read.kind !== "read") return read;
        const stored = saltOf(read.results[0]);
        if (stored !== undefined) return {kind: "salt", salt: stored};

        /* Nincs só, vagy a tárolt érték rossz alakú (sérülés, valaki a lemezre írt): új születik. Egy
           rossz érték cseréje árván hagyja azt a helyi adatbázist, amelyik a régi névből született -
           de egy rossz sóból úgysem lehetne újra kiszámolni a nevét, az a tár tehát már amúgy is
           elérhetetlen (és az eszköz-titka 7 nap múlva lejár, l. E2EE.md 6.5). */
        const salt = crypto.getRandomValues(new Uint8Array(BROWSER_SALT_BYTES));
        const written = await connection.write([], [{op: "put", store: STORE, key: KEY, value: salt}], "strict");
        switch (written.kind) {
            case "committed":
                return {kind: "salt", salt};
            case "unavailable":
                return written;
            case "conflict":
                // Feltétel és `add` nélkül nem fordulhat elő; ha mégis, a só nincs meg biztosan.
                return {kind: "unavailable", reason: "conflict"};
        }
    } finally {
        connection.close();
    }
}

/* A böngésző sója: a meglévő, vagy - ha még nincs - egy most született.

   @param place   a tesztek egyedi adatbázis- és zárnevet adnak;
   @param waitMs  meddig várunk a zárra (a tesztek rövidebbet adnak). */
export async function loadBrowserSalt(place: SaltPlace = PLACE, waitMs: number = LOCK_WAIT_MS): Promise<BrowserSaltOutcome> {
    try {
        return await navigator.locks.request(place.lock, {signal: AbortSignal.timeout(waitMs)}, () => loadOrCreate(place));
    } catch (error) {
        /* A zárra várás megszakítása: a szabvány szerint a jel okával (`TimeoutError`), egy régebbi
           megvalósítás `AbortError`-ral utasít el - a jelet csak mi állítjuk, tehát mindkettő ez. A
           zár alatti munka a környezet miatt nem dob, a programozói hibája pedig maradjon hangos. */
        if (error instanceof DOMException && (error.name === "TimeoutError" || error.name === "AbortError"))
            return {kind: "unavailable", reason: "lock-timeout"};
        throw error;
    }
}
