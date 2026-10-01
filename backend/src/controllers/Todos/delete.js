const router = require("express").Router();
const Todos = require("../../models/todos");
const serverError = require("../../serverError");
const {shiftForDelete, undoShiftForDelete} = require("../../ordering");
const {shiftThenWrite} = require("../orderedWrite");
const {deleteItem} = require("../../itemWrite");

/* To-do törlése: a törölt fölöttiek eggyel feljebb csúsznak, hogy ne maradjon
   lyuk a sorszámokban. A TULAJDON-ellenőrzést a route-lánc requireOwnership
   middleware-e végezte — ide már csak a saját elem jut el (request.item).

   ELTÉRÉS az idézet párjától (Quotes/delete.js): a visszajelzés a to-do CÍMÉT
   tartalmazza ("Bevásárlás törölve."), az idézeté általános ("Idézet törölve.") —
   egy idézet első sora hosszú és tördelt lenne, nem üzenetbe való. */
module.exports = router.post("/", (request, response) => {
    const todo = request.item;
    const id = request.body.id;
    /* A visszavétel az eltolás TULAJDONSÁGA (l. ordering.js): ha a törlés maga
       bukik el, a feljebb csúszott szomszédok visszakerülnek. */
    return shiftThenWrite({
        Model: Todos,
        userId: request.userId,
        shift: () => shiftForDelete(Todos, request.userId, todo.order),
        write: () => deleteItem(Todos, request.userId, id),
        undo: () => undoShiftForDelete(Todos, request.userId, todo.order, id),
    })
        .then(() => response.json(todo.title + " törölve."))
        .catch((error) => serverError(response, error, "Todos.delete"));
});
