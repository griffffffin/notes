/* A HELYI TÁR A MEMÓRIÁBAN (store.ts felülete) - memória-módban (nincs IndexedDB, nincs
   eszköz-titok, tele a kvóta: E2EE.md 6.5 „Kiürítés kezelése" (3)) és a felület tesztjeiben.

   Lemezre semmit nem ír: a tartalma a lap memóriájában él, és a lappal együtt eltűnik. Ezért
   laponként külön tár - egy másik lap nem látja (a memória-módú lapok tehát maguk szinkronizálnak,
   l. az F3b-3 tervét).

   A HÁTTÉR-HŰSÉG. Ugyanúgy viselkedik, mint a lemezes háttér, ott is, ahol a memóriában
   „egyszerűbb" volna másképp:
     - a beírt elem nem nyúlhat bele a hívó egy később módosított objektuma - mint a lemezre írt
       adatba: a változtathatatlant (fagyasztottat) megosztja, minden mást lemásol (mirror.ts
       `immutableItem`);
     - olvasáskor a tartalmat a szekció SÉMÁJÁN vezeti át. Ez nem óvatoskodás: a tár egyetlen
       közös térképben tartja a különböző szekciók tükreit, tehát a tartalom típusát (T) a fordító
       itt nem látja. A séma a VALÓDI ellenőrzés, ami a `unknown`-ból `T`-t csinál (CLAUDE.md: az
       `as` nem ellenőrzés); a lemezes tár ugyanezt teszi a visszafejtett JSON-nal;
     - a semmit nem érintő változás nem ír, és a verzió marad; a lezárás (`close`) után minden
       művelet `unavailable` - mint a lemezes tárnál.
   Sérült rekordja viszont nem lehet: az integritás itt mindig `intact`. Ezért SZÁNDÉKOS eltérés a
   lemezes tártól (indexedDbStore.ts): ha a tárolt tartalom nem illik a szekció sémájára, itt az
   olvasás hangosan dob - az adat ugyanabból a futó kódból jött, tehát csak programozói hiba lehet (egy
   azonos nevű, más sémájú leíró) -, a lemezes tárnál viszont az elem kiesik, mert ott egy korábbi
   app-verzió más alakú írása is lehet (E2EE.md 6.5 „Kiürítés kezelése" (2)).

   A VERZIÓ: `<korszak>.<revízió>`. A korszak egy, a modulban folyamatosan növekvő szám - minden tár
   és minden `clearAll` újat kap, így két külön tár (vagy egy törlés előtti és utáni állapot)
   verziói soha nem egyeznek. Véletlen azonosító nem kell hozzá (a `crypto.randomUUID` csak
   biztonságos kontextusban él), mert a verzió ezt a lapot soha nem hagyja el. */

import * as v from "valibot";
import {ItemMap} from "./itemMap";
import {applyChange, emptyMirror, immutableContent, immutableItem, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {SectionDescriptor} from "./section";
import {StoreVersion, type LocalIntegrity, type LocalStore} from "./store";

type StoredSection = {readonly revision: number; readonly mirror: Mirror<unknown>};

let lastEpoch = 0;

const INTACT: LocalIntegrity = {kind: "intact"};
const CLOSED = {kind: "unavailable", reason: "closed"} as const;

/* A tárolt (típus nélküli) tükörből a szekció típusos tükre - a tartalom a sémán át. */
function typedMirror<T>(section: SectionDescriptor<T>, stored: Mirror<unknown>): Mirror<T> {
    const items: MirrorItem<T>[] = [];
    for (const item of stored.items.values()) {
        const content = item.content === undefined ? undefined : immutableContent(v.parse(section.content, item.content));
        items.push(Object.freeze({...item, content}));
    }
    return {cursor: stored.cursor, complete: stored.complete, items: ItemMap.of(items)};
}

/* Minden művelet egy KÉSŐBBI lépésben fut, és a hibája az ígéret elutasítása - nem szinkron dobás
   a hívás pillanatában. Így viselkedik a lemezes tár is: a hívó ugyanazt a hibaágat kapja, és nem
   építhet arra, hogy a memória-tár „azonnal" kész. */
const later = <R>(work: () => R): Promise<R> => Promise.resolve().then(work);

export function createMemoryStore(): LocalStore {
    let epoch = ++lastEpoch;
    let closed = false;
    const sections = new Map<string, StoredSection>();
    const versionOf = (revision: number): StoreVersion => new StoreVersion(`${epoch}.${revision}`);

    return {
        load: <T>(section: SectionDescriptor<T>) => later(() => {
            if (closed) return CLOSED;
            const stored = sections.get(section.name);
            return {
                kind: "loaded",
                mirror: stored === undefined ? emptyMirror<T>() : typedMirror(section, stored.mirror),
                version: versionOf(stored?.revision ?? 0),
                integrity: INTACT,
            } as const;
        }),
        commit: <T>(section: SectionDescriptor<T>, expected: StoreVersion, change: Change<T>) => later(() => {
            if (closed) return CLOSED;
            const stored = sections.get(section.name);
            const revision = stored?.revision ?? 0;
            const version = versionOf(revision);
            if (!expected.matches(version)) return {kind: "conflict"} as const;
            const before = stored?.mirror ?? emptyMirror<unknown>();
            const copy: Change<unknown> = {...change, put: change.put.map(immutableItem)};
            const mirror = applyChange(before, copy);
            // A semmit nem érintő változás nem ír (applyChange ilyenkor ugyanazt a tükröt adja).
            if (mirror === before) return {kind: "committed", version} as const;
            sections.set(section.name, {revision: revision + 1, mirror});
            return {kind: "committed", version: versionOf(revision + 1)} as const;
        }),
        clearAll: () => later(() => {
            if (closed) return CLOSED;
            sections.clear();
            epoch = ++lastEpoch;
            return {kind: "cleared"} as const;
        }),
        close: () => {
            closed = true;
            sections.clear();
        },
    };
}
