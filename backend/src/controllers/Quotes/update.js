const router = require("express").Router();
const Quotes = require("../../models/quotes");
const serverError = require("../../serverError");
const {resolveSlot} = require("../../ordering");
const {writeItem} = require("../../itemWrite");
const {placementOf} = require("../../middleware/validators");

/* Idézet szerkesztése. A TARTALOM a kliens által titkosított `ciphertext`
   borítékban érkezik (E2EE, l. models/quotes.js) — a szerver csak tárolja. A HELY
   is változhat: ha a kérés szomszédokat küld ({after, before}), a reorderrel AZONOS
   úton (ordering.js resolveSlot); ha nem küld, az idézet a helyén marad. A
   TULAJDON-ellenőrzést a route-lánc requireOwnership middleware-e végezte (a saját
   elem a request.item-en). */
module.exports = router.post("/", async (request, response) => {
    try {
        const placement = placementOf(request.body);
        const slot = placement ? await resolveSlot(Quotes, request.userId, placement, request.item) : null;
        /* A változás-számláló léptetését, a hely értékét és a runValidators-t a
           writeItem adja (itemWrite.js) — egy helyen minden elem-írásnak. A változatlan
           hely nem hely-változás: ilyenkor csak a tartalom íródik. */
        await writeItem(Quotes, request.userId, request.body.id, {ciphertext: request.body.ciphertext},
            slot && !slot.unchanged ? slot : null);
        response.json("Idézet frissítve.");
    } catch (error) {
        serverError(response, error, "Quotes.update");
    }
});
