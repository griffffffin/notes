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

/* EGY SZEKCIÓ A TÁRBAN: a típusos kezelő (`LocalStore.section`).

   MIÉRT KEZELŐ, ÉS NEM A LEÍRÓ MINDEN HÍVÁSBAN. A tár szekciónként a memóriában tartja a szekció tükrét (a
   lemezes tár a következő írás számolásához, indexedDbStore.ts). Ha ezeket egyetlen, név szerinti térképben
   tartaná, a tartalom típusa elveszne: a `T` csak a fordításkor létezik (a futó kódban nyoma sincs - ez a
   típus-törlés), egy több szekciót tartó térképben a tükör tehát csak `Mirror<unknown>` lehet, és a hívónak
   `Mirror<T>`-ként visszaadni csak `as`-szal lehetne, ami nem ellenőrzés (CLAUDE.md). A kezelő a saját
   szekciója tükrét TÍPUSOSAN tartja: ami benne áll, azt vagy a szekció sémáján át olvasta be, vagy egy
   `Change<T>`-ből számolta.

   EGY NÉV, EGY KEZELŐ - tárolónként, a tár egész életére; a második kérés hangos hiba. Két okból: (1) az
   állapot a kezelőé - egy második kezelő nem tudna az első írásairól, és a commitjai `conflict`-ot kapnának;
   (2) a típus: egy más `T`-vel kért második kezelő az első által írt tartalmat a saját típusaként adná
   vissza. (Egy `unknown`-ra szélesített leíróval kért kezelő lehetséges, de őszinte: `unknown` tartalmat ad
   és fogad - a lemezről olvasva a szekció sémája akkor is szűr.)

   A `commit` SZÁNDÉKOSAN függvény-típusú tulajdonság, nem metódus. A TypeScript a metódus paramétereit
   mindkét irányban elfogadja (bivariancia), így metódusként egy `SectionStore<QuoteContent>` értékül adható
   volna egy `SectionStore<unknown>` változónak, és azon át egy ismeretlen alakú változás is lefordulna (MÉRVE
   2026-12-02: a régi felületen egy `Change<unknown>` az idézet-szekcióba gond nélkül lefordult). Tulajdonságként
   a paramétert a fordító csak az egyik irányban fogadja el (`strictFunctionTypes`), tehát a kezelő nem
   szélesíthető. Ezt teszt rögzíti (storeContract.ts). */
export type SectionStore<T> = {
    /* A szekció tükre és a verziója. Ami még soha nem íródott, az üres tükör (kurzor nélkül).
       AZONOSSÁG, SZÁNDÉKOSAN (mint mirror.ts `applyChange`-nél): ha a szekció a legutóbbi betöltés vagy írás óta
       nem változott, UGYANAZ a tükör-objektum jön vissza; ha változott, a változatlan részek és elemek a régi
       objektumok maradnak. A felület az objektum-azonosságból tudja, mit nem kell újrarajzolni - egy másik lap
       írása után is csak az érintett kártyát (E2EE.md 6.6 F3b-3: a nem szinkronizáló lapok a tárból olvasnak). */
    readonly load: () => Promise<LoadResult<T>>;
    /* Mind-vagy-semmi: a változás egésze íródik be, vagy semmi. Csak akkor, ha `expected` a szekció
       mostani verziója (CAS); a szekciók egymástól függetlenek. Ha a változás semmit nem érint (sem
       elemet, sem a kurzort, sem a teljességet), nem ír, és a verzió marad - egy kivétellel: a lemezes tár
       egy záró lappal (`done`) a függő gyűjtő-rekordjait ilyenkor is beépíti (indexedDbStore.ts), és ettől
       új verziót ad. */
    readonly commit: (expected: StoreVersion, change: Change<T>) => Promise<CommitResult>;
};

export type LocalStore = {
    /* A szekció kezelője (l. `SectionStore`). Egy szekció-névre tárolónként egyszer kérhető, a második kérés
       dob: az programozói hiba, nem futásidejű állapot. Egy lezárt tár kezelőjének minden művelete
       `unavailable`. */
    readonly section: <T>(descriptor: SectionDescriptor<T>) => SectionStore<T>;
    /* Minden szekció törlése, új korszakkal: a korábbi verziók ezután egyik szekcióra sem írhatnak. A
       kezelők megmaradnak, és ezután üres szekciót látnak. */
    clearAll(): Promise<ClearResult>;
    /* A tár lezárása (zároláskor, kijelentkezéskor): elengedi a kapcsolatot és a kulcsokat, és utána
       minden művelet `unavailable`. A lemezen lévő adatot nem törli. */
    close(): void;
};

/* AZ „EGY NÉV, EGY KEZELŐ" SZABÁLY (l. `SectionStore`) - mindkét háttér ezzel jegyzi be a kezelőit. A
   bejegyzés a kezelő felejtő függvénye: a `clearAll` és a `close` ezen át dobja el minden kezelő állapotát. */
export class SectionRegistry {
    readonly #forgetters = new Map<string, () => void>();

    register(name: string, forget: () => void): void {
        if (this.#forgetters.has(name)) throw new Error(`A(z) „${name}" szekciónak már van kezelője ebben a tárban.`);
        this.#forgetters.set(name, forget);
    }

    forgetAll(): void {
        for (const forget of this.#forgetters.values()) forget();
    }
}
