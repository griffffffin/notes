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
   A többi lap sem kivétel: a kulcs a lapok közti csatornára csak titkosítva kerül (lent, és
   e2ee/keyHandover.ts).
   Az exportlistát teszt rögzíti (masterKeySession.test.ts): új export csak kimondva kerülhet ki.

   AZ ARGON2 ASZINKRON - ÉS ITT EZ RENDBEN VAN. A KDF (e2ee/masterKey.ts) egyszer fut,
   feloldáskor/regisztrációkor, nem minden mentésnél. A tartalom-titkosítás viszont szinkron
   (@noble AES, e2ee/content.ts): a szerkesztő a mentés törzsét egy lépésben rakja össze,
   várakozás nélkül. */

import {useEffect, useState, useSyncExternalStore} from "react";
import {openBroadcastChannel} from "./broadcastChannel";
import {base64ToBytes, bytesToBase64} from "./e2ee/base64";
import {decryptContent, encryptContent} from "./e2ee/content";
import {createKeyRequest, IV_BYTES, openSealedKey, PUBLIC_KEY_BYTES, SEALED_KEY_BYTES, sealKeyFor,
    type KeyRequest, type SealedKey} from "./e2ee/keyHandover";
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
/* A KULCS KÖTÉSE: melyik beiratkozás kulcsa ez (`bindingOf`). A kulccsal EGYÜTT áll be és együtt tűnik
   el: a lapok közti átadás ezzel köti a kulcsot a fiókjához (lent, „A KÖTÉS"). */
let keyBinding: string | null = null;
/* A KULCS NEMZEDÉKE: minden beállítás és eldobás lépteti. Egy aszinkron levezetés ebből látja,
   hogy a kulcs, amivel elindult, a végén is ugyanaz-e (l. `deriveFromMasterKey`). */
let generation = 0;
/* A ZÁROLT LAP FÜGGŐ KÉRÉSE a többi laphoz: az egyszer használatos kulcspár és a kötés, amivel kért
   (lent, `askPeersForKey`). Csak zárolt lapon létezik; a kulcs beállítása és a kilépés eldobja. */
type PendingRequest = {readonly binding: string; readonly request: KeyRequest};
let pendingRequest: PendingRequest | null = null;
const listeners = new Set<() => void>();
const emit = (): void => { listeners.forEach((listener) => listener()); };
const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
};

/* A KULCS BEÁLLÍTÁSA, a kötésével együtt. Ha már volt kulcs, a régit felülírjuk, mielőtt elengednénk
   (l. `clearMasterKey`): élesben a belépés és a regisztráció kulcs nélküli lapon fut, de a beállítás erre
   nem épít. A függő kérés ezzel okafogyott: a lapnak már van kulcsa. */
function setMasterKey(bytes: Uint8Array<ArrayBuffer>, binding: string): void {
    masterKey?.fill(0);
    masterKey = bytes;
    keyBinding = binding;
    pendingRequest = null;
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
    keyBinding = null;
    generation++;
    emit();
}

/* A KÖTÉS egy beiratkozáshoz: a becsomagolt mesterkulcs szövege. Beiratkozásonként más (friss kulcs,
   friss só és IV), nem titok (a szerver a /me-ben is adja), és minden lap betűre ugyanazt látja: a
   szerver azt adja vissza, amit a regisztráló lap küldött (a bors csak a tárolás idejére kerül rá,
   backend e2ee/enrollment.js). Ha a beiratkozás valaha megváltozna (új jelszóval ugyanahhoz a kulcshoz),
   a már feloldott lapok kötését is át kellene vinni, különben az új beiratkozást látó lapok tőlük nem
   kapnának kulcsot. */
const bindingOf = (enrollment: Enrollment): string => enrollment.wrappedMk;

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

   A KULCS CSAK TITKOSÍTVA MEGY A CSATORNÁRA (e2ee/keyHandover.ts). A csatorna üzenete a böngésző
   hosszú életű fő folyamatán megy át, ahol a lap nem tudja felülírni (MÉRVE, l. ott). Ezért a zárolt
   lap egyszer használatos nyilvános kulccsal KÉR (`request`), a feloldott lap erre a kulcsra
   titkosítva ADJA ÁT (`provide`), a kibontáshoz kellő titok pedig a kérő lapot el sem hagyja.
   Feloldáskor a lap csak annyit JELEZ, hogy van kulcsa (`available`): a zárolt lapok erre újra
   kérnek. Kéretlenül senki nem kap kulcsot.

   A KÖTÉS. A kérő a SAJÁT munkamenetének beiratkozásával kér, az átadó a SAJÁT kulcsáéval titkosít
   (`bindingOf`); ha a kettő eltér, a kérő nem tudja kibontani. Az átadó kötése a KULCSÉ, nem a
   munkamenet pillanatnyi állapotáé: ha a kettő valaha elválna (egy lap kulcsa X fióké, a munkamenete
   már Y-é), X kulcsát akkor sem adhatja át Y kérőjének.

   KI VESZ RÉSZT. Kulcsot csak ZÁROLT munkamenetű lap kér, és csak az vesz át, amelyik kért: a
   kijelentkezett lapnak (nincs beiratkozása) nincs mit kérnie, tehát semmit nem is vesz át. A
   kijelentkező lap kilép a megosztásból (`stopSharingMasterKey`).

   FENYEGETÉSMODELL. A csatorna azonos originre korlátozott (a böngésző kényszeríti ki).
   XSS esetén egy támadó a mi originünkön elkérhetné a kulcsot egy feloldott laptól - de az
   XSS a saját lapja memóriájában amúgy is elérné az MK-t, tehát ez nem ad érdemi új
   felületet (ugyanaz az elv, amiért az XSS az E2EE-t általában is megtöri; E2EE.md 1.). */

type ChannelMessage =
    | {type: "available"}
    | {type: "request"; publicKey: Uint8Array<ArrayBuffer>}
    | {type: "provide"; to: Uint8Array<ArrayBuffer>; answer: SealedKey};

/* Ahol a BroadcastChannel nem elérhető (régi böngésző), a megosztás egyszerűen kimarad - a
   lap a lock-képernyőre esik vissza, nem hibázik (l. broadcastChannel.ts). */
const channel = openBroadcastChannel("e2ee-master-key");

/* RÉSZT VESZ-E A LAP A MEGOSZTÁSBAN. A kijelentkezés kezdetén kilép (`stopSharingMasterKey`), és
   oda a lap életében nem tér vissza: az újratöltés után a modul friss állapottal indul. */
let sharing = true;

/* BÁJTTÖMB, PONTOSAN A VÁRT HOSSZAL - realm-függetlenül. A tesztkörnyezetben a csatorna másolata egy
   másik globális `Uint8Array`-ből születik, és ott az `instanceof` hamis volna (a böngészőben egy realm
   van); a típuscímke viszont mindkét oldalon ugyanaz, és a csatorna másolata (structured clone) csak
   valódi bájttömböt ad vissza bájttömbként. Saját másolatot adunk tovább, így a típusa is biztosan a
   miénk. A tartalma nem titok: nyilvános kulcs, IV vagy titkos szöveg. */
function bytesOfLength(value: unknown, length: number): Uint8Array<ArrayBuffer> | null {
    if (!ArrayBuffer.isView(value) || Object.prototype.toString.call(value) !== "[object Uint8Array]"
        || value.byteLength !== length) return null;
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
}

/* AZ ÜZENET KÍVÜLRŐL JÖN (másik lap), ezért `unknown` - még ha a mi kódunk küldi is, egy
   XSS a mi originünkön hamis alakot posztolhatna. Valódi futásidejű ellenőrzés szűkíti,
   mielőtt hozzányúlnánk (l. CLAUDE.md, "ami kívülről jön, az unknown"; httpError.ts minta).
   Minden bájt-mező hossza pontosan kötött: a nyilvános kulcsé, az IV-é és a titkosított kulcsé is. */
function parseChannelMessage(data: unknown): ChannelMessage | null {
    if (typeof data !== "object" || data === null || !("type" in data)) return null;
    if (data.type === "available") return {type: "available"};
    if (data.type === "request" && "publicKey" in data) {
        const publicKey = bytesOfLength(data.publicKey, PUBLIC_KEY_BYTES);
        return publicKey === null ? null : {type: "request", publicKey};
    }
    if (data.type === "provide" && "to" in data && "from" in data && "iv" in data && "sealed" in data) {
        const to = bytesOfLength(data.to, PUBLIC_KEY_BYTES);
        const from = bytesOfLength(data.from, PUBLIC_KEY_BYTES);
        const iv = bytesOfLength(data.iv, IV_BYTES);
        const sealed = bytesOfLength(data.sealed, SEALED_KEY_BYTES);
        if (to === null || from === null || iv === null || sealed === null) return null;
        return {type: "provide", to, answer: {from, iv, sealed}};
    }
    return null;
}

const sameBytes = (left: Uint8Array, right: Uint8Array): boolean =>
    left.length === right.length && left.every((byte, index) => byte === right[index]);

/* EGY ZÁROLT LAP KÉRÉSÉNEK MEGVÁLASZOLÁSA - feloldott lapként. Kulcs nélkül HALLGATUNK: egy „nincs
   kulcsom" válasz csak zajt adna, és felfedné a lap állapotát. A kulcsot a titkosítás pillanatában
   olvassuk ki (`sealKeyFor` `keyNow`-ja), és csak akkor, ha a lap még mindig ugyanazzal a kulccsal vesz
   részt a megosztásban, mint amikor a kérés megjött: ha közben kilépett, a kulcsot már senkinek nem
   adhatja, ha pedig a kulcsa kicserélődött, a régi kötéssel egy másik fiók kulcsát adná át. Küldés előtt
   ugyanezt még egyszer megnézzük, mert a titkosítás is aszinkron. */
async function answerRequest(requester: Uint8Array<ArrayBuffer>): Promise<void> {
    const binding = keyBinding;
    if (channel === null || binding === null) return;
    const started = generation;
    const unchanged = (): boolean => sharing && generation === started;
    const answer = await sealKeyFor(requester, binding, () => (unchanged() ? masterKey : null));
    if (answer === null || !unchanged()) return;
    channel.postMessage({type: "provide", to: requester, from: answer.from, iv: answer.iv, sealed: answer.sealed});
}

/* A FÜGGŐ KÉRÉS ÚJRAKÜLDÉSE, amikor egy lap jelzi, hogy feloldott - ugyanazzal a nyilvános kulccsal: a
   zárolás alatt egyetlen kulcspárunk van. */
function repeatPendingRequest(): void {
    if (channel !== null && pendingRequest !== null)
        channel.postMessage({type: "request", publicKey: pendingRequest.request.publicKey});
}

/* AZ ÁTADOTT KULCS ÁTVÉTELE - zárolt lapként, a saját függő kérésünkre. Ami nem a mi nyilvános
   kulcsunknak szól, azt ki sem nyitjuk. A kibontás aszinkron, ezért utána újra megnézzük, hogy a kérés
   még mindig a függő kérésünk-e: közben kaphattunk kulcsot más úton (a jelszóval, vagy egy másik lap
   válaszából), kiléphettünk, vagy már egy másik beiratkozás kulcsát kérjük - ezek mind eldobják vagy
   lecserélik a függő kérést. A kulcsnak használhatónak is kell lennie (pontosan 32 bájt, nem csupa
   nulla). Amit kibontottunk, de nem veszünk át, azt felülírjuk. */
async function adoptSealedKey(to: Uint8Array<ArrayBuffer>, answer: SealedKey): Promise<void> {
    const waiting = pendingRequest;
    if (waiting === null || !sameBytes(to, waiting.request.publicKey)) return;
    const bytes = await openSealedKey(waiting.request, answer, waiting.binding);
    if (bytes === null) return;
    if (pendingRequest === waiting && isUsableMasterKey(bytes)) return setMasterKey(bytes, waiting.binding);
    bytes.fill(0);
}

/* A FELOLDÁS JELZÉSE a többi lapnak - regisztrációkor és feloldáskor. A kulcsot NEM küldjük: a zárolt
   lapok erre a saját függő kérésükkel kérnek, és arra titkosítva válaszolunk. */
function announceAvailability(): void {
    if (channel && sharing) channel.postMessage({type: "available"});
}

if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>): void => {
        // A megosztásból kilépett lap senkinek nem ad, és senkitől nem fogad el kulcsot.
        if (!sharing) return;
        const message = parseChannelMessage(event.data);
        if (message === null) return;
        if (message.type === "request") void answerRequest(message.publicKey);
        else if (message.type === "available") repeatPendingRequest();
        else void adoptSealedKey(message.to, message.answer);
    };
}

/* A ZÁROLT LAP KÉRÉSE a többi laphoz, a saját munkamenetének kötésével. A választ (provide) az
   onmessage kezeli: ha megjön és kibontható, beállítja a kulcsot és értesíti a felíratkozókat, mire a
   felület átvált a feloldott nézetre - jelszó nélkül.

   AZ EGYSZER HASZNÁLATOS KULCSPÁR a zárolás alatt megmarad (függő kérés): egy később feloldó lap
   jelzésére ugyanezzel kérünk újra. Új kulcspár csak akkor kell, ha a kötés változik (egy másik
   beiratkozás kulcsát kérjük); a régi kérést ilyenkor azonnal eldobjuk, hogy a rá érkező válaszból már
   ne vegyünk át kulcsot. A kulcspár készítése aszinkron: ha közben kulcsot kaptunk, kiléptünk, vagy egy
   újabb kérés indult, ez a kérés elmarad. */
let requestRound = 0;

async function askPeersForKey(binding: string): Promise<void> {
    if (channel === null || !sharing || masterKey !== null) return;
    let current = pendingRequest;
    if (current === null || current.binding !== binding) {
        pendingRequest = null;
        const round = ++requestRound;
        const request = await createKeyRequest();
        if (round !== requestRound || !sharing || masterKey !== null) return;
        current = {binding, request};
        pendingRequest = current;
    }
    channel.postMessage({type: "request", publicKey: current.request.publicKey});
}

/* KILÉPÉS A MEGOSZTÁSBÓL - a kijelentkezés ELSŐ lépése (contexts/auth.tsx). A kulcs ilyenkor még
   a lapon marad: a függő mentések vele titkosítanak, és csak utánuk megy el (`clearMasterKey`).
   Ebben a résben viszont a lap már nem adhatja tovább - különben egy kijelentkező lap egy másiknak
   épp akkor adná át a kulcsot, amikor mindkettőnek el kellene dobnia, és a zárolás
   versenyhelyzetben visszafordulna (l. sessionBroadcast.ts). Kulcsot nem is kér, és nem is fogad el
   (a függő kérését eldobja): a kijelentkező lapnak nem kell, és az újratöltésig vele maradna. */
export function stopSharingMasterKey(): void {
    sharing = false;
    pendingRequest = null;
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
    const enrollment: Enrollment = {
        wrappedMk,
        kdfSalt: bytesToBase64(salt),
        kdf: {
            algorithm: "argon2id",
            memorySize: kdf.memorySize,
            iterations: kdf.iterations,
            parallelism: kdf.parallelism,
        },
    };
    setMasterKey(mk, bindingOf(enrollment));
    // A friss kulcsot a többi (esetleg zárolt) lap is elkérheti - l. announceAvailability.
    announceAvailability();
    return enrollment;
}

/* FELOLDÁS: a beírt jelszóból + a fiókkal tárolt beiratkozásból kicsomagolja az MK-t. A
   KEK-et a TÁROLT paraméterekkel (`enrollment.kdf`) és sóval számoljuk - nem a mai
   alapértékkel -, hogy a régi fiókok a saját beállításukkal oldódjanak fel. ROSSZ
   jelszónál a kibontás DOB (a GCM-címke nem stimmel): ez maga a jelszó-ellenőrzés a
   kliensen, a hívó fordítja "hibás jelszó" üzenetté. A KEK-et a kibontás maga írja felül,
   a hibánál is (e2ee/masterKey.ts). */
export async function unlock(password: string, enrollment: Enrollment): Promise<void> {
    const salt = base64ToBytes(enrollment.kdfSalt);
    setMasterKey(await unwrapMasterKeyWithPassword(password, salt, enrollment.kdf, enrollment.wrappedMk),
        bindingOf(enrollment));
    // A feloldott kulcsot a többi, még zárolt lap is elkérheti - l. announceAvailability.
    announceAvailability();
}

/* A ZÁROLT/FELOLDOTT ÁLLAPOT OLVASÁSA a felületnek. A `useSyncExternalStore` gondoskodik
   róla, hogy a kulcs megérkezésekor/eldobásakor a komponens újrarajzolódjon. */
export const useMasterKeyStatus = (): boolean =>
    useSyncExternalStore(subscribe, hasMasterKey);

/* A LAPOK KÖZTI FELOLDÁS-KÍSÉRLET a lock-képernyő ELŐTT. Amikor a lap zárolt (belépve, de
   nincs kulcs), NEM ugrunk azonnal a jelszó-kérésre: előbb megkérdezzük a többi lapot, a zárolt
   munkamenet beiratkozásával (`askPeersForKey`). Ha egy feloldott lap átadja a kulcsot, az megérkezik
   (onmessage → adoptSealedKey → emit), a `hasMasterKey` átbillen, és a hívó tovább a Routes-ra vált -
   jelszó nélkül. Ha az időkorláton belül SENKI nem válaszol, a hívó a lock-képernyőt mutatja. A függő
   kérés ezután is megmarad: ha egy lap később old fel, a zárolt lap akkor is feloldódik.

   Visszaadja: FUT-E MÉG a kísérlet. A hívó ez alatt karikát mutat (nem a lock-képernyőt),
   így a gyakori esetben (van feloldott lap) a jelszó-kérdés fel sem villan: az átadás a határidő töredéke
   (MÉRVE 2026-12-08 a Pi-n, Chromium 156, az átadás prototípusával: 15-18 ms). A teljes várakozást csak a
   MAGÁNYOS eset (nincs más lap) fizeti meg.

   A FÜGGŐSÉG A KÖTÉS SZÖVEGE, nem a beiratkozás objektuma: a munkamenet-megújítás öt percenként új
   objektumot ad ugyanazzal a tartalommal. Ha az effekt arra is újrafutna, a zárolt lapon a lock-képernyő
   helyére újra a karika kerülne, és a félig begépelt jelszó elveszne. */
const PEER_UNLOCK_TIMEOUT_MS = 300;

export function usePeerUnlockAttempt(lockedEnrollment: Enrollment | null): boolean {
    const binding = lockedEnrollment === null ? null : bindingOf(lockedEnrollment);
    const [isAsking, setIsAsking] = useState(binding !== null);
    useEffect(() => {
        if (binding === null) { setIsAsking(false); return; }
        setIsAsking(true);
        void askPeersForKey(binding);
        const timer = setTimeout(() => setIsAsking(false), PEER_UNLOCK_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [binding]);
    return isAsking;
}
