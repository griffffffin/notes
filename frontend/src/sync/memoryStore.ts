/* A HELYI TÁR A MEMÓRIÁBAN (store.ts felülete) - memória-módban (nincs IndexedDB, nincs
   eszköz-titok, tele a kvóta: E2EE.md 6.5 „Kiürítés kezelése" (3)) és a felület tesztjeiben.

   Lemezre semmit nem ír: a tartalma a lap memóriájában él, és a lappal együtt eltűnik. Ezért
   laponként külön tár - egy másik lap nem látja (a memória-módú lapok tehát maguk szinkronizálnak,
   l. az F3b-3 tervét).

   A HÁTTÉR-HŰSÉG. Ugyanúgy viselkedik, mint a lemezes háttér, ott is, ahol a memóriában
   „egyszerűbb" volna másképp:
     - a beírt elemekről MÁSOLATOT tart (structuredClone), tehát a hívó egy később módosított
       objektuma nem nyúlhat bele - mint a lemezre írt adatba;
     - olvasáskor a tartalmat a szekció SÉMÁJÁN vezeti át. Ez nem óvatoskodás: a tár egyetlen
       közös térképben tartja a különböző szekciók tükreit, tehát a tartalom típusát (T) a fordító
       itt nem látja. A séma a VALÓDI ellenőrzés, ami a `unknown`-ból `T`-t csinál (CLAUDE.md: az
       `as` nem ellenőrzés); a lemezes tár ugyanezt teszi a visszafejtett JSON-nal.

   A VERZIÓ: `<korszak>.<revízió>`. A korszak egy, a modulban folyamatosan növekvő szám - minden tár
   és minden `clearAll` újat kap, így két külön tár (vagy egy törlés előtti és utáni állapot)
   verziói soha nem egyeznek. Véletlen azonosító nem kell hozzá (a `crypto.randomUUID` csak
   biztonságos kontextusban él), mert a verzió ezt a lapot soha nem hagyja el. */

import * as v from "valibot";
import {ItemMap} from "./itemMap";
import {applyChange, emptyMirror, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {SectionDescriptor} from "./section";
import {StoreVersion, type LocalStore} from "./store";

type StoredSection = {readonly revision: number; readonly mirror: Mirror<unknown>};

let lastEpoch = 0;

/* A tárolt (típus nélküli) tükörből a szekció típusos tükre - a tartalom a sémán át. */
function typedMirror<T>(section: SectionDescriptor<T>, stored: Mirror<unknown>): Mirror<T> {
    const items: MirrorItem<T>[] = [];
    for (const item of stored.items.values()) {
        const content = item.content === undefined ? undefined : v.parse(section.content, item.content);
        items.push({...item, content});
    }
    return {cursor: stored.cursor, complete: stored.complete, items: ItemMap.of(items)};
}

/* Minden művelet egy KÉSŐBBI lépésben fut, és a hibája az ígéret elutasítása - nem szinkron dobás
   a hívás pillanatában. Így viselkedik a lemezes tár is: a hívó ugyanazt a hibaágat kapja, és nem
   építhet arra, hogy a memória-tár „azonnal" kész. */
const later = <R>(work: () => R): Promise<R> => Promise.resolve().then(work);

export function createMemoryStore(): LocalStore {
    let epoch = ++lastEpoch;
    const sections = new Map<string, StoredSection>();
    const versionOf = (revision: number): StoreVersion => new StoreVersion(`${epoch}.${revision}`);

    return {
        load: <T>(section: SectionDescriptor<T>) => later(() => {
            const stored = sections.get(section.name);
            return {
                mirror: stored === undefined ? emptyMirror<T>() : typedMirror(section, stored.mirror),
                version: versionOf(stored?.revision ?? 0),
            };
        }),
        commit: <T>(section: SectionDescriptor<T>, expected: StoreVersion, change: Change<T>) => later(() => {
            const stored = sections.get(section.name);
            const revision = stored?.revision ?? 0;
            if (!expected.matches(versionOf(revision))) return {kind: "conflict"} as const;
            const copy: Change<unknown> = {...change, put: change.put.map((item) => structuredClone(item))};
            sections.set(section.name, {
                revision: revision + 1,
                mirror: applyChange(stored?.mirror ?? emptyMirror<unknown>(), copy),
            });
            return {kind: "committed", version: versionOf(revision + 1)} as const;
        }),
        clearAll: () => later(() => {
            sections.clear();
            epoch = ++lastEpoch;
        }),
    };
}
