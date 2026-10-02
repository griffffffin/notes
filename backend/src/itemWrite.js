/* AZ ELEM SAJÁT ÍRÁSAI — módosítás és törlés — egy helyen, szekciótól függetlenül.

   Két NÉMA követelményt kell minden elem-írásnak teljesítenie, és egyik megszegése
   sem okoz hibát, csak rossz eredményt:

     1) a VÁLTOZÁS-SZÁMLÁLÓ léptetése (changes.js) — enélkül a napi mentés nem tudna
        az írásról, és kimaradna, némán (egy TÖRLÉS után például a törölt elemet
        őrizné a következő mentésig);
     2) a módosításnál a séma-validátorok futtatása: a findByIdAndUpdate alapból NEM
        futtatja őket (nem tölti be a dokumentumot, csak parancsot küld), így a
        required-eket egy módosítás megkerülné.

   Ezért a controllerek NEM írnak nyersen: a módosítás a `writeItem`-en, a törlés a
   `deleteItem`-en megy, a létrehozás pedig a controllers/createOnce.js-en (ott az
   idempotencia a fő gond, de ugyanígy a számlálón át ír). Hogy egy jövőbeli végpont
   se kerülhesse meg őket, azt az itemWriteCounting.test.js forrás-szkenje őrzi.

   A MODELL PARAMÉTER (nem import): így ugyanez szolgálja ki a Todos-t, a Quotes-ot és
   minden jövőbeli szekciót. */
const {countChanges} = require("./changes");
const {orderForSlot} = require("./ordering");

/* EGY ELEM MÓDOSÍTÁSA: tartalom, hely vagy mindkettő.

   A `slot` az új hely (ordering.js resolveSlot) — vagy null, ha az elem a helyén marad.
   A hely ÉRTÉKE a számláló zárójelén BELÜL születik: ha nincs hely a két szomszéd közt,
   az újraosztás más elemeket is ír, és az is változás, amiről a mentésnek tudnia kell.

   Az updatedAt-et továbbra is bumpolja. A napi mentés MÁR NEM ebből dönt (hanem a
   számlálóból), a mezőt pedig az E2EE-menet F3a fázisa vezeti ki (E2EE.md 6.3/D7) —
   addig viszont ne hazudjon: aki a dokumentumot nézi, annak az utolsó módosítás
   idejét mutassa. */
const writeItem = (Model, userId, id, fields, slot = null) => countChanges(Model, userId, async () => {
    const placed = slot ? {order: await orderForSlot(Model, userId, slot, id)} : {};
    return Model.findByIdAndUpdate(id, {...fields, ...placed, updatedAt: new Date()}, {runValidators: true});
});

/* EGY ELEM TÖRLÉSE. Önálló függvény, nem egy sor a controllerben: a törlés az az
   írás, amit a régi, időbélyeg-alapú mentés-döntés NEM látott — ha valahol nyersen
   maradna, pont ott veszne el a nyoma. */
const deleteItem = (Model, userId, id) => countChanges(Model, userId, () => Model.findByIdAndDelete(id));

module.exports = {writeItem, deleteItem};
