/* A BÖNGÉSZŐ-SZINTŰ AKTIVITÁS — a tétlenségi kijelentkezés órája, a lapok KÖZÖS ideje.

   MIÉRT KELL. A munkamenet a böngésző KÖZÖS sütije (HttpOnly, l. contexts/auth.tsx):
   bármelyik lap használata mindegyiknek frissen tartja. A tétlenség-figyelés viszont a lap
   SAJÁT eseményeiből dolgozott — az egér és a billentyű csak abban a lapban sül el, ahol
   történik. A két óra így elvált: egy háttérben álló lap 15 perc után tétlennek látta a
   munkamenetet, amit egy másik lapon épp használtak, és a kijelentkezése a fiók MINDEN
   munkamenetét visszavonta, a telefonét is (mérve: contexts/auth.test.tsx, „Tétlenség több
   lappal").

   A SZABÁLY: a tétlenség a BÖNGÉSZŐÉ, nem a lapé — tétlen az, aki EGYIK lapon sem csinál
   semmit. A lapok BroadcastChannel-en szólnak egymásnak, amikor bemenet érkezik, és mindegyik
   lap a legfrissebb ismert időponttal számol.

   RITKÍTVA, KÉT ÉLLEL. Az egérmozgás másodpercenként sokszor tüzel; ennyi üzenet fölösleges,
   egy 15 perces határhoz félperces jelzés is bőven elég. Ezért legfeljebb 30 másodpercenként
   szólunk: az ELSŐ bemenet azonnal megy (a többi lap rögtön tudja, hogy újra használatban
   vagyunk), a sorozat UTOLSÓ pillanata pedig legkésőbb 30 s múlva. A hátsó él nélkül a
   sorozat vége elveszne, és a többi lap ennyivel KORÁBBAN zárna, mint kellene — a két éllel a
   közös óra a 15 perces döntésnél pontos.

   AMI NEM SZÓL: a munkamenet indulása (restartActivityClock). Egy frissen betöltött lap nem
   bizonyítja, hogy valaki ott ül — a saját, tétlenség utáni újratöltésünk is ilyen, és ha az
   a többi lap óráját visszaállítaná, épp a tétlen böngésző maradna nyitva. A többi lappal
   csak VALÓDI bemenetet osztunk meg.

   AZONOS ORIGIN, MEMÓRIÁBAN — mint a többi csatornánk (sessionBroadcast.ts,
   masterKeySession.ts). Más eszközre nem megy: a telefon a saját tokenjével és a saját
   órájával él. Ahol a BroadcastChannel nem elérhető, a tétlenség laponkénti marad — a
   tétlenségi kijelentkezés ettől még csak helyi, tehát másik lapot vagy eszközt nem érint
   (l. contexts/auth.tsx). */

import {openBroadcastChannel} from "./broadcastChannel";

// Legfeljebb ilyen sűrűn szólunk a többi lapnak (l. fent: két éllel).
const SHARE_EVERY_MS = 30 * 1000;

const channel = openBroadcastChannel("notes-activity");

/* A böngésző legutóbbi ismert aktivitása: a saját bemenetünk és a többi lap jelzése közül a
   frissebb. Kezdetben a lap betöltése — addig semmit nem tudunk, és ez az óvatos kezdet (a
   lap nem zár azonnal), de nem is hirdetjük (l. fent). */
let lastActivity = Date.now();
/* A RITKÍTÁS ÁLLAPOTA. A TÍPUSOK KIMONDVA: a `null` kezdőértékből a fordító `null`-ra
   szűkítene (l. CLAUDE.md, „kezdőérték ≠ típus"). */
let lastSharedAt = Number.NEGATIVE_INFINITY;
let unsharedActivity: number | null = null;
let trailingShare: ReturnType<typeof setTimeout> | null = null;

function share(at: number): void {
    channel?.postMessage({type: "activity", at});
    lastSharedAt = Date.now();
    unsharedActivity = null;
}

function shareTrailing(): void {
    trailingShare = null;
    if (unsharedActivity !== null) share(unsharedActivity);
}

/* VALÓDI BEMENET ezen a lapon (egér, billentyű, görgetés, érintés — a listát az idle.ts adja,
   a figyelőket a contexts/auth.tsx köti). Helyben azonnal számít; a többi lapnak ritkítva
   szólunk. */
export function noteActivity(): void {
    const now = Date.now();
    lastActivity = now;
    if (!channel) return;
    if (now - lastSharedAt >= SHARE_EVERY_MS) return share(now);
    unsharedActivity = now;
    trailingShare ??= setTimeout(shareTrailing, lastSharedAt + SHARE_EVERY_MS - now);
}

/* A MUNKAMENET INDULÁSA ezen a lapon: innen mérjük a tétlenséget — de a többi lapnak NEM
   szólunk (l. fent, „ami nem szól"). BEÁLLÍT, nem a frissebbet tartja meg: a lap saját
   órájának új kezdete ez, és egy előre szaladt érték (pl. visszaállított rendszeróra) így nem
   ragadhat be. */
export function restartActivityClock(): void {
    lastActivity = Date.now();
}

// A böngésző legutóbbi ismert aktivitása — ehhez méri a tétlenséget a contexts/auth.tsx.
export function lastBrowserActivity(): number {
    return lastActivity;
}

/* A MÁSIK LAP JELZÉSE KÍVÜLRŐL JÖN, tehát `unknown`, és valódi ellenőrzés szűkíti. Az
   ÉRTÉKÉT is megkötjük, nem csak az alakját (CLAUDE.md 9.): egy `NaN` a Math.max-on át a
   lap zárolását VÉGLEG kikapcsolná (a `most − NaN ≥ határ` mindig hamis), egy jövőbeli
   időpont pedig elhalasztaná. Ezért véges szám kell, és legfeljebb „most" számít belőle.
   (A `typeof` a FORDÍTÓNAK szűkít — a `Number.isFinite` nem típusőr; futáskor ez utóbbi a
   nem-számot is elutasítja, tehát a `typeof` kivétele egyetlen tesztet sem buktat.) */
function parseActivity(data: unknown): number | null {
    if (typeof data !== "object" || data === null) return null;
    if (!("type" in data) || data.type !== "activity") return null;
    if (!("at" in data) || typeof data.at !== "number" || !Number.isFinite(data.at)) return null;
    return data.at;
}

if (channel) {
    channel.onmessage = (event: MessageEvent<unknown>): void => {
        const at = parseActivity(event.data);
        if (at !== null) lastActivity = Math.max(lastActivity, Math.min(at, Date.now()));
    };
}
