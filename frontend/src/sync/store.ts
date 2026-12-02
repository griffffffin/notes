/* A HELYI TÁR FELÜLETE - amit a szinkron-motor egy tár-háttértől vár (E2EE.md 6.6 F3b-2).

   Két háttér valósítja meg: a memória-tár (memoryStore.ts - memória-módban és a felület
   tesztjeiben) és az IndexedDB-tár (indexedDbStore.ts - titkosítva, a lemezen). A viselkedésüket
   EGY közös szerződés-tesztkészlet írja le (storeContract.ts), mindkettőn ugyanaz fut - a motor így
   nem tudhatja, és nem is kell tudnia, melyikkel beszél.

   A tár BUTA: nem ismeri a szinkron szabályait. A tükör állapotát a tiszta mag számolja
   (mirror.ts), a tár azt tárolja el, amit a `Change` mond - így a szabályok egy helyen élnek, és a
   két háttér nem csúszhat el egymástól egy szabály másolatán. */

import type {Change, Mirror} from "./mirror";
import type {SectionDescriptor} from "./section";

/* A TÁR VERZIÓJA - ÁTLÁTSZATLAN. A hívó nem értelmezi és nem gyárt belőle újat: amit a `load` vagy
   a `commit` adott, azt adja vissza a következő `commit`-nak. Ez az „összehasonlít és csere"
   (compare-and-swap, CAS) kulcsa: a commit csak akkor ír, ha a szekció azóta senki által nem
   változott - különben `conflict`, és a hívó újraolvas.

   MIÉRT NEM EGY SZÁM, ÉS MIÉRT VAN BENNE „KORSZAK" (epoch). Ha a verzió egy egyszerű számláló
   volna, a `clearAll` után újraindulna nulláról, és egy törlés ELŐTT olvasott, elavult „0-s
   verzió" a törlés után megint egyezne: egy régi állapotból számolt írás bejutna a friss tárba. Ez
   az ABA-probléma (a név az A → B → A visszatérésből jön: a CAS csak azt látja, hogy az érték
   megint A, azt nem, hogy közben más volt). Ezért minden törlés új korszakot nyit, és a verzió a
   korszakot is hordozza: törlés előtti verzió a törlés után SOHA nem egyezik.

   Osztály, privát mezővel: így a típus nem keverhető össze egy másik szöveggel (pl. a szerver
   kurzorával), és a tartalma kívülről nem olvasható. Hamisítani sincs értelme: egy rossz verzió csak
   `conflict`-ot ad. ⚠ Két verziót CSAK a `matches`-szel szabad összevetni: a vitest szerkezeti
   összevetése (`toStrictEqual`, `toEqual`) a privát mezőt nem látja, két különböző verzió ott
   egyenlőnek látszik (MÉRVE, l. itemMap.ts). */
export class StoreVersion {
    readonly #token: string;

    constructor(token: string) {
        this.#token = token;
    }

    matches(other: StoreVersion): boolean {
        return this.#token === other.#token;
    }
}

/* A TÁR MOST NEM HASZNÁLHATÓ: tele a kvóta, bezárult az adatbázis-kapcsolat, lemezhiba, a tárat már
   lezárták (`close`), vagy az adatbázist közben egy másik lap új kulcsokkal nyitotta meg (cserélt
   eszköz-titok, `meta-replaced` - a lemezes tár ilyenkor semmit nem olvas és nem ír, l. indexedDbStore.ts).
   A hívó memória-módba lép (E2EE.md 6.5 „Kiürítés kezelése" (3)), vagy újranyit - a helyi tár
   gyorsítótár, nélküle csak lassabb az indulás. Az ok csak naplóba való szó (egy hibanév), adatot
   nem hordoz. */
type Unavailable = {readonly kind: "unavailable"; readonly reason: string};

/* MIT TALÁLT A TÁR A LEMEZEN (E2EE.md 6.5 „Kiürítés kezelése" (2)). A memória-tár mindig `intact`.

   `repaired`: sérült rekordokat talált (a hitelesítés - GCM - bukott, a tartalom nem JSON vagy nem
   illik a sémára, egy rekord régi változata vagy hiányzik, vagy olyan rekord áll ott, aminek nem
   kellene). CSAK ezek estek ki: ami hitelesen visszafejthető volt, az megmaradt - azt csak a kulcs
   birtokosa, vagyis a mi kódunk írhatta. A tükör ilyenkor kurzor nélkül és nem teljesként jön vissza,
   tehát a következő szinkron teljes újraszinkront kér, és az dönt a megmaradt elemekről. A lemezt a tár
   rögtön rendbe is teszi (a bukott rekordok helyett a megmaradt tükröt írja ki), így egy következő
   betöltés már ép állapotot talál. A hibák listája a jelentésnek szól: rekordfajta és hibafajta,
   tartalom nélkül. */
export type IntegrityFailure = {
    readonly record: "head" | "chunk" | "stage" | "large" | "unknown";
    readonly problem: "gcm" | "json" | "schema" | "version" | "missing" | "orphan" | "malformed";
};
export type LocalIntegrity =
    | {readonly kind: "intact"}
    | {readonly kind: "repaired"; readonly failures: readonly IntegrityFailure[]};

export type LoadResult<T> =
    | {readonly kind: "loaded"; readonly mirror: Mirror<T>; readonly version: StoreVersion; readonly integrity: LocalIntegrity}
    | Unavailable;

export type CommitResult =
    | {readonly kind: "committed"; readonly version: StoreVersion}
    | {readonly kind: "conflict"}
    | Unavailable;

export type ClearResult = {readonly kind: "cleared"} | Unavailable;

export type LocalStore = {
    /* A szekció tükre és a verziója. Ami még soha nem íródott, az üres tükör (kurzor nélkül). */
    load<T>(section: SectionDescriptor<T>): Promise<LoadResult<T>>;
    /* Mind-vagy-semmi: a változás egésze íródik be, vagy semmi. Csak akkor, ha `expected` a szekció
       mostani verziója (CAS); a szekciók egymástól függetlenek. Ha a változás semmit nem érint (sem
       elemet, sem a kurzort, sem a teljességet), nem ír, és a verzió marad - egy kivétellel: a lemezes tár
       egy záró lappal (`done`) a függő gyűjtő-rekordjait ilyenkor is beépíti (indexedDbStore.ts), és ettől
       új verziót ad. */
    commit<T>(section: SectionDescriptor<T>, expected: StoreVersion, change: Change<T>): Promise<CommitResult>;
    /* Minden szekció törlése, új korszakkal: a korábbi verziók ezután egyik szekcióra sem írhatnak. */
    clearAll(): Promise<ClearResult>;
    /* A tár lezárása (zároláskor, kijelentkezéskor): elengedi a kapcsolatot és a kulcsokat, és utána
       minden művelet `unavailable`. A lemezen lévő adatot nem törli. */
    close(): void;
};
