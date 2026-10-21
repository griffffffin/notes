/* A SZINKRON KURZORA — az alakja és a jelentése, TISZTA függvényekként (adatbázis nélkül).

   A kurzor azt mondja meg, meddig jutott el egy kliens a szekciója változásaiban: a
   `<generáció>.<seq>` alakú, ÁTLÁTSZATLAN szöveg (E2EE.md 6.4). A kliens nem értelmezi, csak
   eltárolja és visszaküldi; így a generáció és a seq nem keveredhet össze két különböző
   válaszból. A szerver két dolgot olvas ki belőle:

     - a GENERÁCIÓT: a felhasználó szekciójának véletlen azonosítója (syncGeneration.js). Ha az
       adatbázist mentésből visszaállították, a számláló visszaeshet a kliens kurzora alá — a
       kliens ekkor „nincs új" választ kapna, és a már nem létező jövőt mutatná. A generáció
       ilyenkor forog, és az eltérő generációjú kurzor teljes újraszinkront kap (E2EE.md 11.);
     - a SEQ-et: a felhasználó szekció-számlálójának értéke (changes.js), ameddig a kliens minden
       változást átvett.

   A generáció 16 véletlen bájt base64url-ben (22 karakter): időt vagy sorszámot nem hordoz,
   tehát a visszaállítás idejét vagy számát sem árulja el. Nem biztonsági kontroll — egy
   ellenséges szerver bármit mondhat róla —, hanem a becsületes szerver visszaállításainak jele. */

const GENERATION_PATTERN = /^[A-Za-z0-9_-]{22}$/;
const CURSOR_PATTERN = /^([A-Za-z0-9_-]{22})\.(0|[1-9][0-9]{0,15})$/;

/* A kurzor szétbontása — vagy null, ha nem PONTOSAN ez az alak (vezető nulla, előjel, szóköz,
   tizedes, túl nagy szám mind elbukik). A kliens kurzora kívülről jön: hiszünk neki, csak ha
   az alakja pontos (CLAUDE.md: az ellenőrizetlen érték nem szűkíthető hittel). */
function parseCursor(text) {
    if (typeof text !== "string") return null;
    const match = CURSOR_PATTERN.exec(text);
    if (match === null) return null;
    const seq = Number(match[2]);
    return Number.isSafeInteger(seq) ? {generation: match[1], seq} : null;
}

const formatCursor = (generation, seq) => `${generation}.${seq}`;

/**
 * Honnan folytatódjon a szinkron — a kliens kurzora és a szerver állapota alapján.
 *
 * Teljes újraszinkron (`reset`) jár, ha:
 *   - nincs kurzor (új eszköz, kiürült helyi tár);
 *   - más a generáció (visszaállítás után forgott, l. syncGeneration.js);
 *   - a kurzor NAGYOBB a számlálónál — ez csak akkor lehet, ha az adatbázis visszaesett (egy
 *     visszaállítás, amit még semmi nem jelzett): `regressed`, a hívó erre forgatja a
 *     generációt, hogy a felhasználó TÖBBI eszköze is újraszinkronizáljon;
 *   - a kurzor a sírkő-PADLÓ alatt van (deletions.js): a közben törölt elemek sírköve már nem
 *     biztos, hogy megvan.
 * Különben a kurzortól folytatódik, újraszinkron nélkül.
 *
 * @param cursor      a parseCursor eredménye, vagy null
 * @param generation  a szekció JELENLEGI generációja
 * @param counter     a felhasználó szekció-számlálója (a legnagyobb kiadott seq)
 * @param floor       a sírkő-padló (0, ha nincs)
 * @returns {{from: number, reset: boolean, regressed: boolean}}
 */
function resolveCursor(cursor, {generation, counter, floor}) {
    if (cursor === null || cursor.generation !== generation) return {from: 0, reset: true, regressed: false};
    if (cursor.seq > counter) return {from: 0, reset: true, regressed: true};
    if (cursor.seq < floor) return {from: 0, reset: true, regressed: false};
    return {from: cursor.seq, reset: false, regressed: false};
}

/* A KÖVETKEZŐ LAP KURZORA A VÁLASZ FEJLÉCÉBEN is (E2EE.md 6.4, lap-átfedés): a `fetch` már a
   fejléceknél visszatér, így a kliens a következő lapot azonnal kérheti, és annak adatbázis-
   olvasása az előző lap letöltése alatt fut. A törzs `cursor`-a ugyanezt hordozza — a kliens
   összeveti a kettőt (kétoldali kötés). „X-" előtag nélkül (az RFC 6648 óta elavult). A
   fejlesztői CORS-nak ki kell tennie (corsOptions.js), különben a böngésző JS-e nem látná. */
const SYNC_NEXT_HEADER = "Sync-Next";

module.exports = {parseCursor, formatCursor, resolveCursor, GENERATION_PATTERN, SYNC_NEXT_HEADER};
