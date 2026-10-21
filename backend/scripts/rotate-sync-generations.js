/* A SZINKRON-GENERÁCIÓK ELDOBÁSA — adatbázis-visszaállítás UTÁN, kézzel (E2EE.md 11.).

   MIÉRT. Visszaállítás után a felhasználók számlálói visszaeshetnek a kliensek kurzorai alá
   (src/syncGeneration.js). A szerver ezt két úton magától is észreveszi: a szinkronban (ha egy
   kliens a számlálónál nagyobb kurzort mutat), és a vízjelből (src/counterWatermark.js), ha a
   számláló a valaha látott legnagyobb értéke alá esik. A TELJES LEMEZKÉP visszaállításakor
   viszont a vízjel-fájl is visszaáll — ezt a szkript fedi le: minden felhasználó minden
   szekciójának generációját eldobja, tehát a következő szinkron mindenhol teljes újraszinkron.
   A legrosszabb eset egy fölösleges újraszinkron; a kihagyott futás viszont néma eltérést
   hagyhat. Kétség esetén: futtasd.

   FUTTATÁS — a visszaállítás után, a notes.service indítása ELŐTT:
     node --env-file=.env scripts/rotate-sync-generations.js
   Kilépési kód: 0 = kész, 1 = hiba. */
const mongoose = require("mongoose");
const {dropAllGenerations} = require("../src/syncGeneration");

async function main() {
    await mongoose.connect(process.env.DATABASE);
    const result = await dropAllGenerations();
    await mongoose.disconnect();
    console.log(`A szinkron-generációk eldobva (${result.modifiedCount ?? 0} felhasználónál volt): ` +
        "a következő szinkron mindenhol teljes újraszinkron.");
}

if (require.main === module) main().catch(async (error) => {
    console.error("A generációk eldobása elhasalt:", error);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
});
