const router = require("express").Router();
const Quotes = require("../../models/quotes");
const serverError = require("../../serverError");
const {createOnce} = require("../createOnce");
const {placementOf} = require("../../middleware/validators");

/* Új idézet a kért helyre. A TARTALOM (idézet, szerző, betűméret, createdAt) a kliens
   által titkosított `ciphertext` borítékban érkezik — a szerver csak tárolja, sosem
   értelmezi (E2EE, l. models/quotes.js). A HELYET a kliens szomszédokkal kéri
   ({after, before}), a sorszámot a szerver számolja (ordering.js).

   A LÉTREHOZÁS IDEMPOTENS, a to-dóéval azonos módon: az azonosítót a kliens
   adja, és ugyanaz a kérés másodszor sem hoz létre újabb elemet — a miértjét és
   a lépések sorrendjét a közös createOnce modul írja le. */
module.exports = router.post("/", (request, response) => {
    createOnce({
        Model: Quotes,
        userId: request.userId,
        document: {
            /* Az `_id` CSAK akkor kerül bele, ha a kliens küldött ilyet. Kimondott
               `_id: undefined` esetén a Mongoose alapértelmezése kétes; a kulcs
               elhagyásával viszont egyértelműen ő generál. */
            ...(request.body.id ? {_id: request.body.id} : {}),
            user: request.userId,
            ciphertext: request.body.ciphertext,
        },
        placement: placementOf(request.body),
    })
        .then(() => response.json("Idézet létrehozva."))
        .catch((error) => serverError(response, error, "Quotes.create"));
});
