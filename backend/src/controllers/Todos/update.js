const router = require("express").Router();
const Todos = require("../../models/todos");
const serverError = require("../../serverError");
const calculatePercentage = require("./functions/calculatePercentage");
const {resolveSlot} = require("../../ordering");
const {writeItem} = require("../../itemWrite");
const {placementOf} = require("../../middleware/validators");

/* To-do szerkesztése. A tartalom mellett a HELY is változhat: ha a kérés szomszédokat
   küld ({after, before}), a reorderrel AZONOS úton (ordering.js resolveSlot); ha nem
   küld, a to-do a helyén marad. A TULAJDON-ellenőrzést a route-lánc requireOwnership
   middleware-e végezte (a saját elem a request.item-en). */
module.exports = router.post("/", async (request, response) => {
    const title = request.body.title;
    try {
        const placement = placementOf(request.body);
        const slot = placement ? await resolveSlot(Todos, request.userId, placement, request.item) : null;
        /* A változás-számláló léptetését, a hely értékét és a runValidators-t a
           writeItem adja (itemWrite.js) — egy helyen minden elem-írásnak, hogy a napi
           mentés egyikről se maradjon le, és a módosítás ne kerülje meg a required-eket
           (a Mongoose a findByIdAndUpdate-nél alapból nem validál). */
        await writeItem(Todos, request.userId, request.body.id, {
            title: title,
            tasks: request.body.tasks,
            taskOrder: request.body.taskOrder,
            category: request.body.category,
            color: request.body.color,
            // A százalékot a szerver számolja a listaelemekből, nem a kliens küldi.
            percentage: calculatePercentage(request),
        }, slot && !slot.unchanged ? slot : null);
        response.json(title + " frissítve.");
    } catch (error) {
        serverError(response, error, "Todos.update");
    }
});
