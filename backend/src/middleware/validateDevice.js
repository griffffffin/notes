const {isDeviceId} = require("../deviceSecrets");

/* AZ ESZKÖZ-TITOK KÉRÉSÉNEK törzse: `{deviceId}` — a kliens eszköz-azonosítója, pontos alakban (l.
   deviceSecrets.js DEVICE_ID). Map-kulcs és adatbázis-útvonal lesz belőle, ezért csak a kanonikus alak
   megy át: az engedélyezett mezőnév nem ellenőrzött érték (CLAUDE.md 9.).

   A törzs többi mezőjét nem nézzük — a végpont mást nem olvas, és amit nem olvasunk, azon nem lehet
   becsapni. A hibaüzenet általános: a jóhiszemű kliens a saját kódolójának kimenetét küldi, aki pedig
   próbálgat, annak nem mondjuk meg, mi nem stimmelt (least disclosure). */
const validateDeviceSecretBody = (request, response, next) => {
    if (!isDeviceId(request.body?.deviceId)) return response.status(400).json("Érvénytelen eszköz-azonosító.");
    next();
};
// ÖNLEÍRÁS: törzset validál (l. validateQuote.js, validationBoundary.test.js).
validateDeviceSecretBody.validatesBody = true;

module.exports = {validateDeviceSecretBody};
