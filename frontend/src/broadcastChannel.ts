/* LAPOK KÖZTI CSATORNA NYITÁSA — egy helyen, mert minden csatornánknál ugyanaz a két teendő.

   (1) FEATURE-DETEKTÁLÁS. Ahol a BroadcastChannel nem elérhető (régi böngésző), `null` jön
       vissza: a hívó a lapok közti jelzésről csendben lemond, és a lap a saját állapotával
       dolgozik tovább, hiba nélkül. Hogy ez az adott csatornánál mit jelent, azt a hívó
       mondja ki.
   (2) A TESZT-KÖRNYEZET. A Node-beli (teszt) BroadcastChannel életben tartaná az
       eseményhurkot; ha van `unref`, elengedjük. A böngésző típusa ezt a metódust nem
       ismeri, ezért `unknown`-on át, VALÓDI futásidejű ellenőrzéssel nyúlunk hozzá (nincs
       `as`; a létezést a `typeof` dönti el — l. CLAUDE.md).

   Az ÜZENETEK alakját nem itt ellenőrizzük: az csatornánként más, és a hívó dolga. Minden
   bejövő üzenet `unknown` — még ha a mi kódunk küldi is, egy XSS a mi originünkön hamis
   alakot posztolhatna. */
export function openBroadcastChannel(name: string): BroadcastChannel | null {
    if (typeof BroadcastChannel === "undefined") return null;
    const channel = new BroadcastChannel(name);
    const candidate: unknown = channel;
    if (typeof candidate === "object" && candidate !== null && "unref" in candidate
        && typeof candidate.unref === "function") candidate.unref();
    return channel;
}
