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
     - a semmit nem érintő változás nem ír, és a verzió marad; a lezárás (`close`) után minden
       művelet `unavailable`; egy szekció-névre egy kezelő - mint a lemezes tárnál.
   Sérült rekordja viszont nem lehet: az integritás itt mindig `intact`. A tartalmat olvasáskor sémán sem
   kell átvezetni: a szekció tükrét a kezelője típusosan tartja (store.ts `SectionStore`), és bele csak az
   kerülhet, amit ugyanez a kezelő egy `Change<T>`-ből írt - vagyis a futó kód saját, típusos adata. A
   lemezes tárnál ezzel szemben a lemez kívülről jön (egy korábbi app-verzió más alakú írása is lehet), ott
   olvasáskor séma szűr (E2EE.md 6.5 „Kiürítés kezelése" (2)).

   A VERZIÓ: `<korszak>.<revízió>`. A korszak egy, a modulban folyamatosan növekvő szám - minden tár
   és minden `clearAll` újat kap, így két külön tár (vagy egy törlés előtti és utáni állapot)
   verziói soha nem egyeznek. Véletlen azonosító nem kell hozzá (a `crypto.randomUUID` csak
   biztonságos kontextusban él), mert a verzió ezt a lapot soha nem hagyja el. */

import {applyChange, emptyMirror, immutableItem, type Change, type Mirror} from "./mirror";
import type {SectionDescriptor} from "./section";
import {SectionRegistry, StoreVersion, type LocalIntegrity, type LocalStore, type SectionStore} from "./store";

let lastEpoch = 0;

const INTACT: LocalIntegrity = {kind: "intact"};
const CLOSED = {kind: "unavailable", reason: "closed"} as const;

/* Minden művelet egy KÉSŐBBI lépésben fut, és a hibája az ígéret elutasítása - nem szinkron dobás
   a hívás pillanatában. Így viselkedik a lemezes tár is: a hívó ugyanazt a hibaágat kapja, és nem
   építhet arra, hogy a memória-tár „azonnal" kész. */
const later = <R>(work: () => R): Promise<R> => Promise.resolve().then(work);

export function createMemoryStore(): LocalStore {
    let epoch = ++lastEpoch;
    let closed = false;
    const registry = new SectionRegistry();
    const versionOf = (revision: number): StoreVersion => new StoreVersion(`${epoch}.${revision}`);

    function section<T>(descriptor: SectionDescriptor<T>): SectionStore<T> {
        let stored: {readonly revision: number; readonly mirror: Mirror<T>} | undefined;
        registry.register(descriptor.name, () => {
            stored = undefined;
        });
        return {
            load: () => later(() => {
                if (closed) return CLOSED;
                return {
                    kind: "loaded",
                    mirror: stored?.mirror ?? emptyMirror<T>(),
                    version: versionOf(stored?.revision ?? 0),
                    integrity: INTACT,
                } as const;
            }),
            commit: (expected: StoreVersion, change: Change<T>) => later(() => {
                if (closed) return CLOSED;
                const revision = stored?.revision ?? 0;
                const version = versionOf(revision);
                if (!expected.matches(version)) return {kind: "conflict"} as const;
                const before = stored?.mirror ?? emptyMirror<T>();
                const mirror = applyChange(before, {...change, put: change.put.map(immutableItem)});
                // A semmit nem érintő változás nem ír (applyChange ilyenkor ugyanazt a tükröt adja).
                if (mirror === before) return {kind: "committed", version} as const;
                stored = {revision: revision + 1, mirror};
                return {kind: "committed", version: versionOf(revision + 1)} as const;
            }),
        };
    }

    return {
        section,
        clearAll: () => later(() => {
            if (closed) return CLOSED;
            registry.forgetAll();
            epoch = ++lastEpoch;
            return {kind: "cleared"} as const;
        }),
        close: () => {
            closed = true;
            registry.forgetAll();
        },
    };
}
