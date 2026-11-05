/* AZ ELEM-TÉRKÉP - változtathatatlan, és a módosítása CSAK a változott részeket másolja.

   MIÉRT NEM EGY SIMA `Map`. A tükör minden lap után új pillanatkép (a régi érintetlen marad - a
   React így vetheti össze a kettőt, l. mirror.ts). Egy sima `Map`-nél ez lapról lapra a TELJES
   térkép másolását jelenti: MÉRVE (2026-11-05, a Pi-n, ~középkategóriás telefon): egy 50 000 elemes
   `Map` másolása 64-172 ms. A szinkron látható lapon percenként és minden saját írás után fut, tehát
   egyetlen megváltozott elem is ennyibe kerülne - hosszú feladat (> 50 ms) a felület szálán, újra és
   újra. A skálakövetelmény pedig szekciónként több tízezer elem (CLAUDE.md, E2EE.md 6.2).

   A MEGOLDÁS: az elemek CHUNKS darab részre (rész-térképre) oszlanak az azonosítójuk hash-e szerint.
   Egy módosítás csak azokat a részeket másolja, amelyekben elem változott; a többi rész-térképet az
   új pillanatkép a régivel KÖZÖSEN használja (szerkezeti megosztás, ahogy a változtathatatlan
   adatszerkezeteknél szokás). 50 000 elemnél egy rész ~195 elem: egy apró delta néhány száz elem
   másolása a teljes 50 000 helyett. Egy nagy lap (pl. az első teljes szinkron 1000 eleme) minden
   részt érint - az annyiba kerül, mint egy teljes másolás, de az ritka.

   A SORREND. A bejárás részenként halad, tehát NEM a beszúrás sorrendje (mint a `Map`-nél). A tükör
   sorrendje úgyis a `order` mező, nem a térképé - erre a hívó nem építhet.

   A `chunks` MEZŐ NYILVÁNOS, és ez szándékos: (1) a tesztek így mérik a megosztást (egy nem érintett
   rész ugyanaz az objektum marad); (2) a vitest szerkezeti összevetése (`toStrictEqual`) ezt a mezőt
   látja - egy csak privát mezős osztály két példánya a tartalmától függetlenül „egyenlőnek"
   látszana, és egy tükör-összevetés némán zöld maradna (MÉRVE, vitest 4.1.12: két eltérő tartalmú,
   csak `#privát` mezős példány a `toStrictEqual` és a `toEqual` szerint is egyenlő; a nyilvános
   mezős kontroll helyesen bukott). Ezért az üres rész mindig `undefined` (nem
   üres `Map`): egyező tartalomnak egyező a szerkezete. A hívók a get/has/size/values/keys felületet
   használják. */

export const CHUNKS = 256;

/* A rész sorszáma az azonosítóból: FNV-1a (32 bites) hash. A szerver azonosítói véletlenek (D6), így
   a részek egyenletesen telnek; a hash bármilyen szöveges azonosítóra jó, nem épít az alakjára. */
export function chunkOf(id: string): number {
    let hash = 0x811c9dc5;
    for (let index = 0; index < id.length; index++) {
        hash ^= id.charCodeAt(index);
        hash = Math.imul(hash, 0x01000193);
    }
    return (hash >>> 0) % CHUNKS;
}

type Keyed = {readonly _id: string};

export class ItemMap<V extends Keyed> {
    readonly chunks: readonly (ReadonlyMap<string, V> | undefined)[];
    readonly size: number;

    private constructor(chunks: readonly (ReadonlyMap<string, V> | undefined)[], size: number) {
        this.chunks = chunks;
        this.size = size;
    }

    static empty<V extends Keyed>(): ItemMap<V> {
        return new ItemMap<V>(new Array<undefined>(CHUNKS).fill(undefined), 0);
    }

    static of<V extends Keyed>(items: Iterable<V>): ItemMap<V> {
        return ItemMap.empty<V>().with([...items], []);
    }

    get(id: string): V | undefined {
        return this.chunks[chunkOf(id)]?.get(id);
    }

    has(id: string): boolean {
        return this.chunks[chunkOf(id)]?.has(id) ?? false;
    }

    *values(): Generator<V, void, undefined> {
        for (const chunk of this.chunks) if (chunk !== undefined) yield* chunk.values();
    }

    *keys(): Generator<string, void, undefined> {
        for (const chunk of this.chunks) if (chunk !== undefined) yield* chunk.keys();
    }

    /* Új térkép: a `remove` azonosítói nélkül, a `put` elemeivel (azonos azonosítónál a `put` nyer).
       Változás nélkül UGYANEZ az objektum jön vissza. */
    with(put: readonly V[], remove: readonly string[]): ItemMap<V> {
        if (put.length === 0 && remove.length === 0) return this;
        const fresh = new Map<number, Map<string, V>>();
        const writable = (index: number): Map<string, V> => {
            let chunk = fresh.get(index);
            if (chunk === undefined) {
                chunk = new Map(this.chunks[index] ?? []);
                fresh.set(index, chunk);
            }
            return chunk;
        };
        let size = this.size;
        for (const id of remove) if (writable(chunkOf(id)).delete(id)) size--;
        for (const item of put) {
            const chunk = writable(chunkOf(item._id));
            if (!chunk.has(item._id)) size++;
            chunk.set(item._id, item);
        }
        const chunks = [...this.chunks];
        for (const [index, chunk] of fresh) chunks[index] = chunk.size === 0 ? undefined : chunk;
        return new ItemMap(chunks, size);
    }
}
