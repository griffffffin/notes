const router = require("express").Router();
const Todos = require("../../models/todos");
const serverError = require("../../serverError");
const {deleteItem} = require("../../itemWrite");

/* To-do törlése. A ritka sorszámozás óta SENKIT nem kell eltolni: a hézag nem hiba,
   csak tartalék hely (l. ordering.js). A TULAJDON-ellenőrzést a route-lánc
   requireOwnership middleware-e végezte — ide már csak a saját elem jut el
   (request.item). A változás-számlálót a deleteItem lépteti (itemWrite.js), így a
   törlés is mentést indít.

   ELTÉRÉS az idézet párjától (Quotes/delete.js): a visszajelzés a to-do CÍMÉT
   tartalmazza ("Bevásárlás törölve."), az idézeté általános ("Idézet törölve.") —
   egy idézet első sora hosszú és tördelt lenne, nem üzenetbe való. */
module.exports = router.post("/", (request, response) =>
    deleteItem(Todos, request.userId, request.body.id)
        .then(() => response.json(request.item.title + " törölve."))
        .catch((error) => serverError(response, error, "Todos.delete")));
