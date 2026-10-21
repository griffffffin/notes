/* A VÁLTOZÁS-JEL (`seq`) ÉRVÉNYES ÉRTÉKE — egy definíció, függőség nélkül.

   A `seq` a felhasználó szekciónkénti változás-számlálójának értéke egy dokumentum legutóbbi
   írásakor (l. changes.js): pozitív biztonságos egész. A számláló 0-ról indul (a mező nélkül
   született régebbi fiók is 0-nak számít), az első léptetés tehát 1-et ad.

   MIÉRT KÜLÖN MODUL, és nem a changes.js része. A modellek sémája is ezt kérdezi (a seq
   validátora), a changes.js viszont a felhasználó-modellt tölti be. Ha a szekció-modellek
   onnan importálnának, egy szekció-modell betöltése a felhasználó-modellt is magával húzná —
   és a tesztek modell-pótlékai (require.cache) csendben attól kezdve függnének, mit töltött be
   a teszt korábban. Ez a rejtett betöltési sorrend az, amit a CLAUDE.md karbantarthatósági
   szabálya tilt; a függőség nélküli modulnál nincs mit elrontani (mint az ordering.js
   isValidOrder-énél). */
const isValidSeq = (value) => Number.isSafeInteger(value) && value >= 1;

module.exports = {isValidSeq};
