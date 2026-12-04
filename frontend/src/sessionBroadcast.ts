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

   AZONOS ORIGIN, MEMÓRIÁBAN. Mint a masterKeySession csatornája: a böngésző azonos-origin
   lapjai közti jelzés; más gépre/eszközre NEM megy - azt a szerveroldali visszavonás fedi
   (a többi eszköz a következő kérésénél kap 401-et). KÜLÖN csatorna a mesterkulcsétól: az a
   kulcsot osztja meg (request/provide), ez a munkamenet végét jelzi - két külön természetű
   üzenet, két külön néven, hogy ne keveredjenek. */

import {openBroadcastChannel} from "./broadcastChannel";

/* Ahol a BroadcastChannel nem elérhető (régi böngésző), a jelzés kimarad: a többi lap a
   következő szerverkérésénél kap 401-et, és akkor lép ki (l. broadcastChannel.ts). */
const channel = openBroadcastChannel("notes-session");

/* A JELZÉS KÍVÜLRŐL JÖN (másik lap), ezért `unknown` - még ha a mi kódunk küldi is, egy XSS
   a mi originünkön hamis alakot posztolhatna. Valódi futásidejű ellenőrzés, mielőtt hatna. */
function isLogoutMessage(data: unknown): boolean {
    return typeof data === "object" && data !== null && "type" in data && data.type === "logout";
}

const listeners = new Set<() => void>();
if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>): void => {
        if (isLogoutMessage(event.data)) listeners.forEach((listener) => listener());
    };
}

// A kilépő lap szól a többinek. (A saját üzenetét egy csatorna-példány nem kapja vissza.)
export function broadcastLogout(): void {
    if (channel) channel.postMessage({type: "logout"});
}

/* Feliratkozás a MÁSIK lapon történt kijelentkezésre; a visszaadott függvény leiratkozik. A
   hívó (contexts/auth.tsx) ilyenkor helyben kijelentkezik (signOutLocally). */
export function subscribeRemoteLogout(listener: () => void): () => void {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
}
