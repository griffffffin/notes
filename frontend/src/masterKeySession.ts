/* A MESTERKULCS (MK) ÉLETCIKLUSA a bejelentkezett munkamenetben - a végpontok közötti
   titkosítás kliens-oldali szíve.

   MI EZ, ÉS MIÉRT CSAK A MEMÓRIÁBAN. Az MK-val titkosul minden szekció-tartalom
   (e2ee/content.ts). Kizárólag ebben a modul-szintű változóban él, a lap életére - sehol
   nem írjuk le, se sütibe, se localStorage-ba. Ha leírnánk, pontosan oda kerülne, ahonnan
   a titkosítás ki akarja emelni. Ugyanaz az elv, mint a piszkozat-kulcsnál (draftCrypto.ts).

   MIBEN MÁS, MINT A PISZKOZAT-KULCS. Azt a szerver adta, tehát reload után egy kéréssel
   pótolható volt. Az MK-t a szerver SOHA nem látja (ez az E2EE lényege): a kliens a
   JELSZÓBÓL származtatott kulccsal (KEK) csomagolja ki a szerver által tárolt `wrappedMk`-t.
   Ezért:
     - BELÉPÉSKOR a jelszó a kezünkben van (épp beírták) → azonnal feloldunk (`unlock`).
     - RELOAD/új lap után az MK eltűnik a memóriából, és a jelszó NINCS meg → a
       munkamenet-süti szerint "belépve", de "zárolt": a felület jelszót kér, és azzal
       oldunk fel. (A lock-képernyő és a bekötés az auth-rétegben; ez a modul a kulcsot és
       a zárolt/feloldott állapotot adja.)

   A NYERS KULCS NEM HAGYJA EL EZT A MODULT. Kifelé csak MŰVELETEK mennek: titkosítás és
   visszafejtés (`encryptWithMasterKey`, `decryptWithMasterKey`) és a levezetés
   (`deriveFromMasterKey`) - a kulcs bájtjait senki más nem kapja meg. Két ok miatt:
     - aki a bájtokra hivatkozást tart, az másolatot is készíthet róluk, és arról a
       kijelentkezés nem tud: a kulcs eldobása után is a memóriában maradna;
     - aki a kulcsot egy `await`-en át tartja, a zárolás UTÁN is dolgozna vele. A levezetés
       ezért ellenőrzi, hogy a kulcs közben nem tűnt-e el (l. `deriveFromMasterKey`).
   Az exportlistát teszt rögzíti (masterKeySession.test.ts): új export csak kimondva kerülhet ki.

   AZ ARGON2 ASZINKRON - ÉS ITT EZ RENDBEN VAN. A KDF (e2ee/masterKey.ts) egyszer fut,
   feloldáskor/regisztrációkor, nem minden mentésnél. A tartalom-titkosítás viszont szinkron
   (@noble AES, e2ee/content.ts): a szerkesztő a mentés törzsét egy lépésben rakja össze,
   várakozás nélkül. */

import {useEffect, useState, useSyncExternalStore} from "react";
import {openBroadcastChannel} from "./broadcastChannel";
import {base64ToBytes, bytesToBase64} from "./e2ee/base64";
import {decryptContent, encryptContent} from "./e2ee/content";
import {importDerivationKey, type Derived} from "./e2ee/localKeys";
import {generateMasterKey, generateSalt, isUsableMasterKey, unwrapMasterKeyWithPassword,
    wrapMasterKeyWithPassword} from "./e2ee/masterKey";
import type {KdfParams} from "./e2ee/masterKey";
import type {Enrollment} from "./types/api";

/* A KDF ALAPÉRTELMEZETT PARAMÉTEREI - a regisztrációkor becsomagolt kulcshoz. MÉRVE a
   Pi-n (2026-09-18, ~közepes-telefon proxy): m=64 MiB, t=3, p=1 → ~1,2 s feloldás. A
   memória-keménység a fő GPU/ASIC-védelem; adott időből inkább memóriát veszünk. ⚠ A
   VÉGLEGES érték a valódi régi-telefon mérésen dől el (a feloldás reloadkor is fut) -
   nyitott tétel az E2EE.md-ben. Feloldáskor NEM ezt használjuk, hanem a fiókkal TÁROLT
   paramétereket (`enrollment.kdf`), hogy egy jövőbeli emelés a régi fiókokat ne törje. */
const DEFAULT_KDF: KdfParams = {memorySize: 65536, iterations: 3, parallelism: 1};

/* MODUL-SZINTŰ ÁLLAPOT + FELIRATKOZÁS - a `useSyncExternalStore` mintája, mint a
   draftKeySession.ts-ben. A kulcsot az auth-réteg szerzi/dobja, a "zárolt-e" kérdésre a
   fa mélyén ülő felület válaszol; a modul-szintű regiszter mindkettőt kiszolgálja.

   A TÍPUS KIMONDVA (`Uint8Array<ArrayBuffer> | null`), nem a kezdőértékből: `null`-ból a
   fordító `null`-ra szűkítené, és az első értékadás elhasalna (l. CLAUDE.md, "kezdőérték ≠
   típus"). Az `<ArrayBuffer>` azért kell, mert a WebCrypto csak saját ArrayBuffer-es
   bájttömböt fogad el (l. e2ee/base64.ts); a kulcs minden forrása ilyet ad. */
let masterKey: Uint8Array<ArrayBuffer> | null = null;
/* A KULCS NEMZEDÉKE: minden beállítás és eldobás lépteti. Egy aszinkron levezetés ebből látja,
   hogy a kulcs, amivel elindult, a végén is ugyanaz-e (l. `deriveFromMasterKey`). */
let generation = 0;
const listeners = new Set<() => void>();
const emit = (): void => { listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/* A KULCS BEÁLLÍTÁSA. Ha már volt kulcs (egy kijelentkezett lap átvett egyet egy másik laptól, majd
   valaki belép rajta), a régit felülírjuk: l. `clearMasterKey`. */
function setMasterKey(bytes: Uint8Array<ArrayBuffer>): void {
    masterKey?.fill(0);
    masterKey = bytes;
    generation++;
    emit();
}

// Van-e feloldott mesterkulcsunk? A felület ebből tudja: feloldva, vagy zárolt/kijelentkezve.
export const hasMasterKey = (): boolean => masterKey !== null;

/* A KULCS A MŰVELETEKHEZ. DOB, ha zárolt - nyílt szöveget "vészmegoldásként" SOHA nem
   írunk; a hívó dolga, hogy zárolt állapotban ne is jusson idáig (a kapu a felületen). */
function requireMasterKey(): Uint8Array<ArrayBuffer> {
    if (masterKey === null)
        throw new Error("A mesterkulcs zárolva - nincs mivel titkosítani vagy visszafejteni.");
    return masterKey;
}

/* A SZEKCIÓ-TARTALOM titkosítása és visszafejtése (a boríték és az AAD: e2ee/content.ts). Szinkron,
   tehát a kulcsot csak a hívás idejére használja: egy közben érkező zárolás nem érheti. */
export const encryptWithMasterKey = (section: string, id: string, plaintext: string): string =>
    encryptContent(requireMasterKey(), section, id, plaintext);

export const decryptWithMasterKey = (section: string, id: string, envelope: string): string =>
    decryptContent(requireMasterKey(), section, id, envelope);

/* LEVEZETÉS A MESTERKULCSBÓL (a helyi tár kulcsai, e2ee/localKeys.ts). A hívó egy függvényt ad, ami
   a HKDF bemeneti kulcsát kapja; az eredmény csak akkor jut ki, ha a kulcs a levezetés VÉGÉN is
   ugyanaz, mint az elején. Különben `locked`: a levezetés alatt zároltak, kijelentkeztek vagy kulcsot
   cseréltek, és egy eldobott kulcsból származó tár-kulcs nem maradhat a hívónál. */
export async function deriveFromMasterKey<T>(derive: (ikm: CryptoKey) => Promise<T>): Promise<Derived<T>> {
    if (masterKey === null) return {kind: "locked"};
    const started = generation;
    const value = await derive(await importDerivationKey(masterKey));
    return generation === started ? {kind: "derived", value} : {kind: "locked"};
}

/* A KULCS ELDOBÁSA - kijelentkezéskor és felhasználó-váltáskor. Amíg a kulcs a
   memóriában van, addig ezen a lapon a mi kódunk visszafejthetné a tartalmat; a
   kijelentkezés azt jelenti, hogy innentől nem. (A felíratkozóknak SZÓLNI is kell, ezért
   emit - különben a felület zárolt állapotban is feloldottnak látszana.)

   A BÁJTOKAT FELÜLÍRJUK, nem csak elengedjük. Az elengedett tömb tartalma a memóriában marad,
   amíg a helyére valami más nem kerül - a szemétgyűjtés után is (MÉRVE, Chromiumban,
   2026-12-03: a hivatkozás elengedése után a kulcs egy példánya megmaradt, a felülírás után
   egy sem). Hogy egy felülírt kulccsal senki ne dolgozhasson tovább, azt az aead.ts őre
   biztosítja: csupa nulla kulccsal nem titkosít, és nem is fejt vissza. */
export function clearMasterKey(): void {
    masterKey?.fill(0);
    masterKey = null;
    generation++;
    emit();
}

/* ─── LAPOK KÖZTI KULCS-MEGOSZTÁS (BroadcastChannel) ────────────────────────────────
   Cél: egy ÚJ lap (vagy egy frissítés) NE kérjen újra jelszót, ha egy MÁSIK lapon már
   fel van oldva a munkamenet.

   MIÉRT BroadcastChannel, ÉS MIÉRT NEM localStorage/sessionStorage. Az MK-t SOHA nem
   írjuk lemezre (l. a fájl eleji kommentet) - a localStorage épp ezt tenné, és lemezre
   került kulcs meg is maradna a böngésző bezárása után (megtörné a nyugalmi E2EE-t). A
   sessionStorage laponként KÜLÖN van, tehát egy frissen nyitott lap üresen indulna, nem
   örökölne. A BroadcastChannel viszont az azonos origin lapjai közti, MEMÓRIÁBAN élő
   üzenetcsatorna: a zárolt lap megkérdezi a többit, egy feloldott lap pedig átadja neki a
   kulcsot. A kulcs így végig csak a memóriában utazik. Ha MINDEN lap bezárul, a kulcs
   eltűnik, és a legközelebbi megnyitás megint jelszót kér - ez a szándékos határ (a user
   döntése, 2026-09-18).

   FENYEGETÉSMODELL. A csatorna azonos originre korlátozott (a böngésző kényszeríti ki).
   XSS esetén egy támadó a mi originünkön elkérhetné a kulcsot egy feloldott laptól - de az
   XSS a saját lapja memóriájában amúgy is elérné az MK-t, tehát ez nem ad érdemi új
   felületet (ugyanaz az elv, amiért az XSS az E2EE-t általában is megtöri; E2EE.md 1.). */

type ChannelMessage = {type: "request"} | {type: "provide"; mk: string};

/* Ahol a BroadcastChannel nem elérhető (régi böngésző), a megosztás egyszerűen kimarad - a
   lap a lock-képernyőre esik vissza, nem hibázik (l. broadcastChannel.ts). */
const channel = openBroadcastChannel("e2ee-master-key");

/* RÉSZT VESZ-E A LAP A MEGOSZTÁSBAN. A kijelentkezés kezdetén kilép (`stopSharingMasterKey`), és
   oda a lap életében nem tér vissza: az újratöltés után a modul friss állapottal indul. */
let sharing = true;

/* AZ ÜZENET KÍVÜLRŐL JÖN (másik lap), ezért `unknown` - még ha a mi kódunk küldi is, egy
   XSS a mi originünkön hamis alakot posztolhatna. Valódi futásidejű ellenőrzés szűkíti,
   mielőtt hozzányúlnánk (l. CLAUDE.md, "ami kívülről jön, az unknown"; httpError.ts minta). */
function parseChannelMessage(data: unknown): ChannelMessage | null {
    if (typeof data !== "object" || data === null || !("type" in data)) return null;
    if (data.type === "request") return {type: "request"};
    if (data.type === "provide" && "mk" in data && typeof data.mk === "string")
        return {type: "provide", mk: data.mk};
    return null;
}

/* A FELAJÁNLOTT KULCS DEKÓDOLÁSA. Csak használható kulcs jut tovább: pontosan 32 bájt, és nem
   csupa nulla (e2ee/masterKey.ts `isUsableMasterKey`). A rossz kulcsot - a dekódolhatatlan
   szöveget is - csendben elengedjük, ahogy a csatorna minden rossz alakú üzenetét: a lap zárolva
   marad, és a jelszót kéri. (A dekódoló a hibás base64-re DOB; elkapás nélkül ez a
   csatorna-kezelőből kezeletlen hibaként szállna el.) Amit dekódoltunk, de nem veszünk át, azt
   felülírjuk. */
function decodeOfferedKey(text: string): Uint8Array<ArrayBuffer> | null {
    let bytes: Uint8Array<ArrayBuffer>;
    try {
        bytes = base64ToBytes(text);
    } catch {
        return null;
    }
    if (isUsableMasterKey(bytes)) return bytes;
    bytes.fill(0);
    return null;
}

/* A KULCS ÁTVÉTELE egy másik laptól. CSAK ha most zárolva vagyunk: egy már feloldott lap
   saját kulcsát nem írjuk felül (az a mérvadó, és felül sem KELL írni - minden lap
   ugyanazé a felhasználóé, hisz egy munkamenet-süti van). A kapott másolat ilyenkor
   fölösleges: felülírjuk. */
function adoptMasterKey(bytes: Uint8Array<ArrayBuffer>): void {
    if (masterKey === null) return setMasterKey(bytes);
    bytes.fill(0);
}

// A saját (feloldott) kulcs felajánlása a többi lapnak - feloldáskor és kérésre.
function announceMasterKey(): void {
    if (channel && sharing && masterKey !== null)
        channel.postMessage({type: "provide", mk: bytesToBase64(masterKey)});
}

if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>): void => {
        // A megosztásból kilépett lap senkinek nem ad, és senkitől nem fogad el kulcsot.
        if (!sharing) return;
        const message = parseChannelMessage(event.data);
        if (!message) return;
        // Egy zárolt lap kérdez: ha nálunk fel van oldva, átadjuk. Zárolva HALLGATUNK -
        // egy "nincs kulcsom" válasz csak zajt adna, és felfedné a lap zárolt állapotát.
        if (message.type === "request") return announceMasterKey();
        // Egy feloldott lap átadta a kulcsot - ha zárolva vagyunk, és a kulcs használható, átvesszük.
        const offered = decodeOfferedKey(message.mk);
        if (offered !== null) adoptMasterKey(offered);
    };
}

/* A ZÁROLT LAP KÉRÉSE a többi laphoz. A választ (provide) az onmessage kezeli: ha megjön,
   beállítja a kulcsot és értesíti a felíratkozókat, mire a felület átvált a feloldott
   nézetre - jelszó nélkül. Ha senki nem válaszol, a hívó (usePeerUnlockAttempt) idővel
   feladja, és jöhet a lock-képernyő. */
export function requestMasterKeyFromPeers(): void {
    if (channel && sharing) channel.postMessage({type: "request"});
}

/* KILÉPÉS A MEGOSZTÁSBÓL - a kijelentkezés ELSŐ lépése (contexts/auth.tsx). A kulcs ilyenkor még
   a lapon marad: a függő mentések vele titkosítanak, és csak utánuk megy el (`clearMasterKey`).
   Ebben a résben viszont a lap már nem adhatja tovább - különben egy kijelentkező lap egy másiknak
   épp akkor adná át a kulcsot, amikor mindkettőnek el kellene dobnia, és a zárolás
   versenyhelyzetben visszafordulna (l. sessionBroadcast.ts). Kulcsot nem is kér, és nem is fogad el:
   a kijelentkező lapnak nem kell, és az újratöltésig vele maradna. */
export function stopSharingMasterKey(): void {
    sharing = false;
}

/* REGISZTRÁCIÓ: friss MK + friss salt, a jelszóból KEK, az MK becsomagolása. A friss
   munkamenet FELOLDVA indul (az MK a memóriába kerül), és VISSZAADJUK a beiratkozást,
   amit a hívó (regisztrációs űrlap) a szervernek küld (POST /user/create). A szerver az
   MK-t és a jelszót SOHA nem látja - csak a becsomagolt alakot.

   A `kdf` paraméterezhető (alapból DEFAULT_KDF) - így a tesztek gyors, kicsi paraméterrel
   futnak; éles hívó nem adja meg. */
export async function enroll(password: string, kdf: KdfParams = DEFAULT_KDF): Promise<Enrollment> {
    const mk = generateMasterKey();
    const salt = generateSalt();
    let wrappedMk: string;
    try {
        wrappedMk = await wrapMasterKeyWithPassword(password, salt, kdf, mk);
    } catch (error) {
        /* A becsomagolás elbukott (például a 64 MiB-os Argon2 nem kapott memóriát): a friss kulcs
           sosem lesz a lapé, de a bájtjai a memóriában maradnának. */
        mk.fill(0);
        throw error;
    }
    setMasterKey(mk);
    // A friss kulcsot a többi (esetleg zárolt) lap is átveheti - l. announceMasterKey.
    announceMasterKey();
    return {
        wrappedMk,
        kdfSalt: bytesToBase64(salt),
        kdf: {
            algorithm: "argon2id",
            memorySize: kdf.memorySize,
            iterations: kdf.iterations,
            parallelism: kdf.parallelism,
        },
    };
}

/* FELOLDÁS: a beírt jelszóból + a fiókkal tárolt beiratkozásból kicsomagolja az MK-t. A
   KEK-et a TÁROLT paraméterekkel (`enrollment.kdf`) és sóval számoljuk - nem a mai
   alapértékkel -, hogy a régi fiókok a saját beállításukkal oldódjanak fel. ROSSZ
   jelszónál a kibontás DOB (a GCM-címke nem stimmel): ez maga a jelszó-ellenőrzés a
   kliensen, a hívó fordítja "hibás jelszó" üzenetté. A KEK-et a kibontás maga írja felül,
   a hibánál is (e2ee/masterKey.ts). */
export async function unlock(password: string, enrollment: Enrollment): Promise<void> {
    const salt = base64ToBytes(enrollment.kdfSalt);
    setMasterKey(await unwrapMasterKeyWithPassword(password, salt, enrollment.kdf, enrollment.wrappedMk));
    // A feloldott kulcsot a többi, még zárolt lap is átveheti - l. announceMasterKey.
    announceMasterKey();
}

/* A ZÁROLT/FELOLDOTT ÁLLAPOT OLVASÁSA a felületnek. A `useSyncExternalStore` gondoskodik
   róla, hogy a kulcs megérkezésekor/eldobásakor a komponens újrarajzolódjon. */
export const useMasterKeyStatus = (): boolean =>
    useSyncExternalStore(subscribe, hasMasterKey);

/* A LAPOK KÖZTI FELOLDÁS-KÍSÉRLET a lock-képernyő ELŐTT. Amikor a lap zárolt (belépve, de
   nincs kulcs), NEM ugrunk azonnal a jelszó-kérésre: előbb megkérdezzük a többi lapot
   (requestMasterKeyFromPeers). Ha egy feloldott lap válaszol, a kulcs megérkezik
   (onmessage → adoptMasterKey → emit), a `hasMasterKey` átbillen, és a hívó tovább a
   Routes-ra vált - jelszó nélkül. Ha az időkorláton belül SENKI nem válaszol, feladjuk, és
   a hívó a lock-képernyőt mutatja.

   Visszaadja: FUT-E MÉG a kísérlet. A hívó ez alatt karikát mutat (nem a lock-képernyőt),
   így a gyakori esetben (van feloldott lap, ~1 ms válasz) a jelszó-kérdés fel sem villan.
   A "van feloldott lap"-esetnél a kulcs jóval a határidő előtt megérkezik; a teljes
   várakozást csak a MAGÁNYOS eset (nincs más lap) fizeti meg. */
const PEER_UNLOCK_TIMEOUT_MS = 300;

export function usePeerUnlockAttempt(isLocked: boolean): boolean {
    const [isAsking, setIsAsking] = useState(isLocked);
    useEffect(() => {
        if (!isLocked) { setIsAsking(false); return; }
        setIsAsking(true);
        requestMasterKeyFromPeers();
        const timer = setTimeout(() => setIsAsking(false), PEER_UNLOCK_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [isLocked]);
    return isAsking;
}
