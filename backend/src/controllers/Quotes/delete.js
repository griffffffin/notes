const router = require("express").Router();
const Quotes = require("../../models/quotes");
const serverError = require("../../serverError");
const {deleteItem} = require("../../itemWrite");

/* Idézet törlése. A ritka sorszámozás óta SENKIT nem kell eltolni: a hézag nem hiba,
   csak tartalék hely (l. ordering.js). A TULAJDON-ellenőrzést a route-lánc
   requireOwnership middleware-e végezte — ide már csak a saját elem jut el. A
   változás-számlálót a deleteItem lépteti (itemWrite.js), így a törlés is mentést
   indít. */
module.exports = router.post("/", (request, response) =>
    deleteItem(Quotes, request.userId, request.body.id)
        .then(() => response.json("Idézet törölve."))
        .catch((error) => serverError(response, error, "Quotes.delete")));
