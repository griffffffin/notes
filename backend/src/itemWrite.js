/* AZ ELEM SAJÁT ÍRÁSAI — módosítás és törlés — egy helyen, szekciótól függetlenül.

   Két NÉMA követelményt kell minden elem-írásnak teljesítenie, és egyik megszegése
   sem okoz hibát, csak rossz eredményt:

     1) a VÁLTOZÁS-SZÁMLÁLÓ léptetése (changes.js), és az értékének a dokumentumra írása
        (`seq`) — enélkül a napi mentés nem tudna az írásról, és kimaradna, némán (egy
        TÖRLÉS után például a törölt elemet őrizné a következő mentésig), a szinkron pedig
        sosem adná ki a változást (a kliens kurzora a seq-en áll, E2EE.md 6.4);
     2) a módosításnál a séma-validátorok futtatása: a findByIdAndUpdate alapból NEM
        futtatja őket (nem tölti be a dokumentumot, csak parancsot küld), így a
        required-eket egy módosítás megkerülné.

   Ezért a controllerek NEM írnak nyersen: a módosítás a `writeItem`-en, a törlés a
   `deleteItem`-en megy, a létrehozás pedig a controllers/createOnce.js-en (ott az
   idempotencia a fő gond, de ugyanígy a számlálón át ír). Hogy egy jövőbeli végpont
   se kerülhesse meg őket, azt az itemWriteCounting.test.js forrás-szkenje őrzi.

   A MODELL PARAMÉTER (nem import): így ugyanez szolgálja ki a Todos-t, a Quotes-ot és
   minden jövőbeli szekciót. */
const {countChanges, sectionKey} = require("./changes");
const {orderForSlot} = require("./ordering");
const {completeDeletion} = require("./deletions");

/* EGY ELEM MÓDOSÍTÁSA: tartalom, hely vagy mindkettő.

   A `slot` az új hely (ordering.js resolveSlot) — vagy null, ha az elem a helyén marad.
   A hely ÉRTÉKE a számláló zárójelén BELÜL születik: ha nincs hely a két szomszéd közt,
   az újraosztás más elemeket is ír (mindegyiket saját seq-kel), és az is változás, amiről a
   mentésnek és a szinkronnak tudnia kell.

   Időbélyeget NEM ír: az elemenkénti `updatedAt` kikerült (E2EE.md 6.3/D7) — a változás-jel
   a `seq`, ami óra nélkül, és a szerkesztés idejének elárulása nélkül mondja meg, mi újabb. */
const writeItem = (Model, userId, id, fields, slot = null) => countChanges(Model, userId, async ({seq, reserve}) => {
    const placed = slot ? {order: await orderForSlot(Model, userId, slot, id, reserve)} : {};
    return Model.findByIdAndUpdate(id, {...fields, ...placed, seq}, {runValidators: true});
});

/* EGY ELEM TÖRLÉSE. Önálló függvény, nem egy sor a controllerben: a törlés az az
   írás, amit a régi, időbélyeg-alapú mentés-döntés NEM látott — ha valahol nyersen
   maradna, pont ott veszne el a nyoma.

   A törlés SÍRKÖVET hagy (deletions.js): a szinkron ebből adja ki a többi eszköznek, hogy az
   elemet törölni kell, és a késve érkező létrehozás-ismétlés ebből tudja, hogy nem kell újra
   létrehozni. A két írást (elem, sírkő) a szándék-napló köti össze (`deleting`, changes.js):
   ha félbeszakad, a következő írás befejezi. */
const deleteItem = (Model, userId, id) => countChanges(Model, userId,
    ({seq}) => completeDeletion(Model, sectionKey(Model), userId, id, seq), {deleting: id});

module.exports = {writeItem, deleteItem};
