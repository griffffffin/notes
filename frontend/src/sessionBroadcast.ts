/* LAPOK KÖZTI KIJELENTKEZÉS - ha az egyik lapon kilépünk, a többi lap is AZONNAL lépjen ki.

   MIÉRT KELL. A kijelentkezés a szerveren a fiók MINDEN munkamenetét visszavonja (a
   tokenVersion növelésével, backend controllers/Users/logout.js), tehát a többi lap
   munkamenete is halott - csak épp a KÖVETKEZŐ szerverkérésükig nem tudnak róla (akkor
   kapnak 401-et). Addig a már dekódolt tartalom kint marad a képernyőjükön. Ez a csatorna
   ezt az időablakot zárja: a kilépő lap szól a többinek, azok pedig - ha van élő munkamenetük -
   HELYBEN kijelentkeznek (contexts/auth.tsx, signOutLocally). A függő mentéseik után (egy
   nyitott szerkesztő mentése 401-et kap, a munkát a piszkozat őrzi meg) mindkét kulcsot
   eldobják, és újratöltenek.

   MIÉRT TELJES KIJELENTKEZÉS, ÉS NEM PUSZTA "ZÁROLÁS". Ha csak a kulcsot dobnánk el (a
   munkamenetet meghagyva), az itt kétszeresen is rossz volna: (1) a szerver-munkamenet már
   halott, tehát a lock-képernyőn hiába írná be valaki a jelszót - a feloldás sikerülne
   kliens-oldalról, de az első szerverkérés 401-gyel kidobná; (2) két, MÉG feloldott lap a
   zárolás után újra átadhatná egymásnak a kulcsot (masterKeySession peer-kérés/válasz), és
   a zárolás versenyhelyzetben visszafordulna. A teljes kijelentkezés mindkettőt kizárja: a
   kijelentkező lap az ELSŐ lépésében kilép a kulcs-megosztásból (se nem kér, se nem ad
   kulcsot - masterKeySession.ts `stopSharingMasterKey`), a végén pedig munkamenetet sem mutat.

   A 401 IS SZÓL (a user döntése, 2026-12-04). Ha a szerver egy lap kérését 401-gyel utasítja
   el, a munkamenet véget ért (lejárt, vagy máshol visszavonták), és mivel a süti közös, a többi
   lapé is. A 401-et kapó lap ezért szintén szól (`rejected`), a kérés INDULÁSÁNAK idejével. Az
   ŐR: az a lap, amelyik ennél KÉSŐBB lépett be, nem zár le - a kérés még a régi sütivel ment,
   az elutasítása a régi munkamenetről szól (contexts/auth.tsx, `loggedInHereAt`). Az őr két
   esetben tévedhet: ha az új munkamenet is azonnal véget ért, vagy ha a gép óráját épp közben
   átállították (kézzel, vagy egy időszinkron ugrással igazította; a téli-nyári óraváltás nem
   ilyen, a `Date.now()` időzónától független). Mindkettő ártalmatlan irányba téved: egy lap
   vagy a saját következő kérésénél tudja meg, hogy vége (ahogy jelzés nélkül is), vagy
   fölöslegesen lép ki, és újra be kell lépnie. A KÉZI kilépés jelzése (`logout`) feltétel
   nélküli marad: az a fiók MINDEN munkamenetét visszavonta, egy épp akkor belépett lapét is, ha
   a belépése a visszavonás elé esett.

   AZONOS ORIGIN, MEMÓRIÁBAN. Mint a masterKeySession csatornája: a böngésző azonos-origin
   lapjai közti jelzés; más gépre/eszközre NEM megy - azt a szerveroldali visszavonás fedi
   (a többi eszköz a következő kérésénél kap 401-et). KÜLÖN csatorna a mesterkulcsétól: az a
   kulcsot osztja meg (request/provide), ez a munkamenet végét jelzi - két külön természetű
   üzenet, két külön néven, hogy ne keveredjenek. */

import {openBroadcastChannel} from "./broadcastChannel";

/* Ahol a BroadcastChannel nem elérhető (régi böngésző), a jelzés kimarad: a többi lap a
   következő szerverkérésénél kap 401-et, és akkor lép ki (l. broadcastChannel.ts). */
const channel = openBroadcastChannel("notes-session");

/* A JELZÉS KÉT FAJTÁJA (l. fent). */
export type SessionSignal =
    // Egy másik lap KILÉPETT: a fiók minden munkamenetét visszavonta. Mindenkire vonatkozik.
    | {readonly kind: "logout"}
    /* Egy másik lap `sentAt`-kor (Date.now()) INDULT kérését a szerver 401-gyel elutasította:
       az a munkamenet ért véget, amellyel a kérés elindult. */
    | {readonly kind: "rejected"; readonly sentAt: number};

/* A JELZÉS KÍVÜLRŐL JÖN (másik lap), ezért `unknown` - még ha a mi kódunk küldi is, egy XSS
   a mi originünkön hamis alakot posztolhatna. Valódi futásidejű ellenőrzés, mielőtt hatna.

   HIBÁS IDŐ → FELTÉTEL NÉLKÜLI KILÉPÉS, nem eldobott jelzés. A `rejected` azt mondja, hogy egy
   munkamenet véget ért; ha az idejét nem tudjuk elolvasni, az őr nem dönthet, és a biztonságos
   irány a lezárás. Egy eldobott jelzés ráadásul NÉMÁN romlana el (egy elcsúszott küldő mellett
   a többi lap egyszerűen nem zárna le), a fölösleges lezárást viszont mindenki látja. Az
   ismeretlen típus pedig nem jelzés: az semmit nem vált ki. */
function parseSignal(data: unknown): SessionSignal | null {
    if (typeof data !== "object" || data === null || !("type" in data)) return null;
    if (data.type === "logout") return {kind: "logout"};
    if (data.type !== "rejected") return null;
    return "sentAt" in data && typeof data.sentAt === "number" && Number.isFinite(data.sentAt)
        ? {kind: "rejected", sentAt: data.sentAt}
        : {kind: "logout"};
}

const listeners = new Set<(signal: SessionSignal) => void>();
if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>): void => {
        const signal = parseSignal(event.data);
        if (signal) listeners.forEach((listener) => { listener(signal); });
    };
}

// A kilépő lap szól a többinek. (A saját üzenetét egy csatorna-példány nem kapja vissza.)
export function broadcastLogout(): void {
    if (channel) channel.postMessage({type: "logout"});
}

// A 401-et kapott lap szól a többinek: a `sentAt`-kor indult kérését a szerver elutasította.
export function broadcastRejection(sentAt: number): void {
    if (channel) channel.postMessage({type: "rejected", sentAt});
}

/* Feliratkozás a MÁSIK lapon észlelt munkamenet-végre; a visszaadott függvény leiratkozik. A
   hívó (contexts/auth.tsx) ilyenkor helyben kijelentkezik (signOutLocally) - a `rejected`
   jelzésre csak akkor, ha a kérés a saját belépése után indult. */
export function subscribeRemoteLogout(listener: (signal: SessionSignal) => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
