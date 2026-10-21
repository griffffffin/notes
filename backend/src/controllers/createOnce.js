/* IDEMPOTENS LÉTREHOZÁS — szekciótól függetlenül, egy helyen.

   MIT OLD MEG. Egy elbukott mentés után a felhasználó újra megnyomja a Mentés
   gombot (vagy a háttérmentés magától újrapróbál, l. frontend/src/saveRetry.ts).
   Ha az első kérés valójában MEGÉRKEZETT, és csak a VÁLASZ veszett el — ez az
   időtúllépés tipikus alakja —, akkor a második kérés eddig még egy elemet
   hozott létre.

   MÉRVE (2026-08-21, izolált adatbázisban, valódi FerretDB-vel), és a kár két
   különböző súlyú volt:

     - SOROS ismétlés (a második kérés akkor indul, amikor az első már
       befejeződött): egy fölös elem, de a sorszámozás ép maradt;
     - PÁRHUZAMOS ismétlés (az első kérés MÉG FUT — pontosan ezt csinálja a 15
       másodperces időtúllépés utáni újranyomás): a fölös elem MELLETT elromlott a
       (akkor még sűrű) sorszámozás is: [1, 2, 2, 4, 5, 6, 7].

   HOGYAN. Az azonosítót a KLIENS adja (a szerkesztő megnyitásakor születik, és a
   piszkozatba is bekerül). A szerver először megnézi, létezik-e már ez az elem: ha
   igen, és a MIÉNK, akkor ez a létrehozás már megtörtént — nem csinálunk semmit, és
   sikert jelentünk. Az ismétlés így semmit nem ír: se helyet nem keres, se
   újraosztást nem indít, se a változás-számlálót nem lépteti.

   A VALÓDI KAPU MÉGIS AZ `_id` EGYEDI INDEXE. Tranzakció nincs (mérve: a FerretDB v2
   `commitTransaction` parancsot sem ismer), tehát az előzetes kérdés és a beszúrás
   között elvben bármi történhet — egy felhasználó írásai a zár alatt egymás után
   futnak (routes.js serializePerUser), de egy MÁSIK felhasználó ugyanazzal az
   azonosítóval szúrhat be. Ilyenkor a beszúrás duplikált-kulcs hibára fut, és onnan
   ugyanaz a döntés jön, mint előtte.

   AZ ÜTKÖZÉS KÉT ESETE. A duplikált kulcs nem feltétlenül a mi ismétlésünk: egy
   idegen (vagy egy kitalált) azonosító is ütközhet valaki más elemével. Ilyenkor
   NEM mondunk sikert, és nem is áruljuk el, hogy az az azonosító létezik — a
   hívó általános szerverhibát kap, a napló pedig megkapja az esetet.

   A HELY (ordering.js): a kliens a szomszédokat küldi ({after, before}), a szerver a
   valódi szomszédokat keresi meg — ez csak olvas, ezért a számláló zárójelén KÍVÜL
   fut. A hely ÉRTÉKE viszont újraosztással járhat, ami más elemeket is ír: az már a
   zárójelen BELÜL, a beszúrással együtt. A ritka sorszámozás óta a beszúrás UTÁN
   nincs mit eltolni — tehát nincs mit visszavenni sem, ha valami elbukik. */

const {findOwned} = require("../ownership");
const {countChanges, sectionKey} = require("../changes");
const {resolveSlot, orderForSlot} = require("../ordering");
const {isTombstoned} = require("../deletions");

const DUPLICATE_KEY = 11000;

/**
 * Létrehoz egy elemet a kért helyen — legfeljebb egyszer.
 *
 * @param Model      a szekció Mongoose-modellje
 * @param userId     a tulajdonos (a tokenből, nem a kérés törzséből)
 * @param document   a dokumentum a sorszám NÉLKÜL, benne a kliens adta `_id`-vel
 * @param placement  {after, before} — a kívánt szomszédok (validatePlacement)
 * @returns a létrehozás megtörtént-e MOST (false = már korábban létrejött)
 */
async function createOnce({Model, userId, document, placement}) {
    /* Az ismételt kérés: a tulajdon-ellenőrzést a KÖZÖS findOwned végzi (ownership.js) —
       a sajátunkra az elemet adja, idegenre és nem létezőre null. */
    if (await findOwned(Model, document._id, userId)) return false;
    /* A FELTÁMADÁS-ŐR (deletions.js): ha ezt az azonosítót MÁR TÖRÖLTÉK, a létrehozás is
       megtörtént, a törlés is — egy késve érkező ismétlés nem hozhatja vissza. Ez a gyors út,
       írás és léptetés nélkül, mint a fenti ismétlésé. */
    const section = sectionKey(Model);
    if (await isTombstoned(section, userId, document._id)) return false;
    const slot = await resolveSlot(Model, userId, placement);
    return countChanges(Model, userId, async ({seq, reserve}) => {
        /* MÉG EGYSZER, a számláló zárójelén belül: a countChanges a munka ELŐTT befejezi a
           szekció félbemaradt törléseit (szándék-napló). Ha épp ennek az azonosítónak a törlése
           maradt félbe (az elem már nincs, a sírköve még nem volt), most már van sírköve. */
        if (await isTombstoned(section, userId, document._id)) return false;
        const order = await orderForSlot(Model, userId, slot, null, reserve);
        try {
            /* A `seq` a változás-jel (changes.js): a létrehozás is egy írás, amit a szinkronnak
               ki kell adnia. */
            await new Model({...document, order, seq}).save();
        } catch (error) {
            if (error?.code !== DUPLICATE_KEY) throw error;
            /* Az ütközés lehet a MIÉNK is (az előzetes kérdés óta jött létre) — akkor
               ugyanaz a válasz, mint fent. Idegennél az eredeti hibát dobjuk tovább, és
               nem áruljuk el, hogy az azonosító létezik. */
            if (await findOwned(Model, document._id, userId)) return false;
            throw error;
        }
        return true;
    });
}

module.exports = {createOnce};
