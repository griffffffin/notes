const {parseCursor} = require("../syncCursor");

/* A SZINKRON-KÉRÉS törzsének ellenőrzése: `{cursor}` — a legutóbb kapott kurzor, vagy `null`
   (új eszköz, kiürült helyi tár: teljes szinkron az elejéről).

   A KULCS KÖTELEZŐ, a `null`-t ki kell mondani: a hiányzó kurzor (`undefined`) nem csendes
   visszaesés a teljes szinkronra, hanem hibás kérés — se nem `null`, se nem érvényes kurzor, tehát
   az alábbi egyetlen feltétel elutasítja (a kétoldali kötést jobb kimondani, mint feltételezni, mint
   a létrehozás azonosítójánál, routes.js). A kurzor kívülről jön: csak a PONTOS alak megy át
   (syncCursor.js parseCursor). A hibaüzenet általános: a jóhiszemű kliens a szerver adta kurzort
   küldi vissza, aki pedig próbálgat, annak nem mondjuk meg, mi nem stimmelt (least disclosure). */
const validateSyncBody = (request, response, next) => {
    const body = request.body ?? {};
    if (body.cursor !== null && parseCursor(body.cursor) === null) {
        return response.status(400).json("Érvénytelen kurzor.");
    }
    next();
};
// ÖNLEÍRÁS: törzset validál (l. validateQuote.js, validationBoundary.test.js).
validateSyncBody.validatesBody = true;

module.exports = {validateSyncBody};
