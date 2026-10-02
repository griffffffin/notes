const router = require("express").Router();
const Quotes = require("../../models/quotes");
const serverError = require("../../serverError");
const {resolveSlot} = require("../../ordering");
const {writeItem} = require("../../itemWrite");
const {placementOf} = require("../../middleware/validators");

/* Egy idézet átsorolása (a lista húzása). A TULAJDON-ellenőrzést a route-lánc
   requireOwnership middleware-e végezte (request.item a saját elem). Külön végpont
   az /update-től, mert CSAK a helyet változtatja: az /update a teljes tartalmat
   várná, amit a húzás nem ismer, és egy párhuzamos szerkesztést felülírna (ugyanaz
   az indok, mint a to-dónál). A helyet a közös ordering modul számolja. */
module.exports = router.post("/", async (request, response) => {
    try {
        const slot = await resolveSlot(Quotes, request.userId, placementOf(request.body), request.item);
        /* Ha az idézet MÁR ott áll, ahova kérik, arra a saját, beszédes válasz jár —
           írás (és a változás-számláló léptetése) nélkül. */
        if (slot.unchanged) return response.json("Sorrend változatlan.");
        await writeItem(Quotes, request.userId, request.body.id, {}, slot);
        response.json("Sorrend frissítve.");
    } catch (error) {
        serverError(response, error, "Quotes.reorder");
    }
});
