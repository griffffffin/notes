/* AZ ÚJ ELEM AZONOSÍTÓJA — a kliens gyártja, még a mentés előtt.

   MIÉRT A KLIENS. Mert csak így lehet a létrehozás IDEMPOTENS. Ha az azonosítót a
   szerver adná, akkor egy megismételt kérés — az elbukott mentés utáni újranyomás,
   vagy a háttérmentés újrapróbálása (saveRetry.ts) — megkülönböztethetetlen volna
   egy új elemtől, és másodpéldányt hozna létre. A kliens adta azonosítóval a
   szerver az `_id` EGYEDI INDEXÉBŐL látja, hogy ezt a létrehozást már elvégezte
   (l. backend/src/controllers/createOnce.js).

   MIÉRT CSUPA VÉLETLEN (E2EE.md 6.3/D6). Egy szabványos ObjectId első NÉGY bájtja a
   létrehozás másodperce. A végpontok közötti titkosítás óta a létrehozás ideje
   (`createdAt`) a titkosított tartalmi blobban utazik — de amíg az azonosító is
   hordozza, a szerver (és minden adatbázis-dump, napi mentés) mégis minden elem
   születési idejét látja: az elrejtés csak látszólagos volna. Ezért mind a tizenkét
   bájt véletlen, időbélyeg nélkül. Az ALAK ObjectId marad (24 hexa karakter): a szerver
   validátora (backend/src/middleware/validators.js) ezt várja, és a lista holtverseny-
   feloldása (`order`, majd `_id` szerint) is működik vele — a sorrend véletlen, de
   determinisztikus. Az ára: egy hibakeresés közben kiadott `_id.getTimestamp()`
   mostantól értelmetlen időt mutat — tudatosan.

   A VÉLETLEN FORRÁSA a `crypto.getRandomValues`, nem a `Math.random`: az utóbbi nem
   kriptográfiai minőségű, és bár itt nem titkot gyártunk, a kiszámíthatóan ütköző
   azonosító valódi kellemetlenség lenne. 96 véletlen bitnél két azonosító ütközése a
   gyakorlatban kizárt. A böngésző-API mindenütt elérhető, ahol ez az app fut (a `crypto`
   a biztonságos kontextusok alapfelszerelése), tehát nincs szükség új függőségre. */

/* Az ObjectId hossza: 12 bájt = 24 hexa karakter. A backend validátora pontosan ezt
   várja (a frontendContract.test.js őrzi az egyezést). */
const ID_BYTES = 12;

const hex = (byte: number) => byte.toString(16).padStart(2, "0");

/** Egy új, ObjectId-alakú, csupa véletlen azonosító: 24 hexa karakter. */
export function newObjectId(): string {
    return Array.from(crypto.getRandomValues(new Uint8Array(ID_BYTES)), hex).join("");
}
