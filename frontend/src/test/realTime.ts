/* A VALÓDI IDŐ a hamis óra alatt is — a lapok közti üzenetekhez.

   A tétlenség-tesztek hamis órával futnak (a negyed órát nem várjuk ki), a lapok közti
   csatorna (BroadcastChannel) üzenete viszont a VALÓDI eseményhurkon érkezik: a hamis óra
   nem kézbesíti, és nem is sietteti. Ha a teszt a hamis `setTimeout`-tal várna rá, sosem
   telne le az idő. Ezért a valódi időzítőt a modul betöltésekor elmentjük — ekkor még
   egyetlen teszt sem kapcsolta be a hamis órát (az a beforeEach-ekben történik).

   A `bind` nem díszítés: a jsdom-os környezetben az időzítő az ablakhoz tartozhat, és
   gazda nélkül hívva elhasalhatna. */
const realSetTimeout = globalThis.setTimeout.bind(globalThis);

/* Valódi várakozás. Arra az esetre, amikor azt kell állítani, hogy valami NEM érkezett meg
   (pl. egy üzenet): ennyi idő egy folyamaton belüli kézbesítésre bőven elég. */
export const settle = (ms = 60): Promise<void> =>
    new Promise((resolve) => { realSetTimeout(resolve, ms); });

/* Valódi idővel várunk, amíg a feltétel teljesül — legfeljebb ~0,5 s-ig. Ha addig sem
   teljesül, NEM dob: a hívó következő állítása bukik el, a saját, beszédes üzenetével. */
export async function until(condition: () => boolean): Promise<void> {
    for (let attempt = 0; attempt < 100 && !condition(); attempt++) await settle(5);
}
