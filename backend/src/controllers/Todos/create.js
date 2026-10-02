const router = require("express").Router();
const Todos = require("../../models/todos");
const serverError = require("../../serverError");
const calculatePercentage = require("./functions/calculatePercentage");
const {createOnce} = require("../createOnce");
const {placementOf} = require("../../middleware/validators");

/* Új to-do a kért helyre. A HELYET a kliens szomszédokkal kéri ({after, before}), a
   sorszámot a szerver számolja (ordering.js). A készültségi százalékot is a szerver
   számolja a listaelemekből — a kliens nem küldheti, hogy ne hazudhasson.

   A LÉTREHOZÁS IDEMPOTENS: az azonosítót a kliens adja, és ugyanaz a kérés
   másodszor sem hoz létre újabb elemet. A miértjét és a lépések sorrendjét a
   közös createOnce modul írja le. */
module.exports = router.post("/", (request, response) => {
    const title = request.body.title;
    createOnce({
        Model: Todos,
        userId: request.userId,
        document: {
            /* Az `_id` CSAK akkor kerül bele, ha a kliens küldött ilyet. Kimondott
               `_id: undefined` esetén a Mongoose alapértelmezése kétes; a kulcs
               elhagyásával viszont egyértelműen ő generál. */
            ...(request.body.id ? {_id: request.body.id} : {}),
            user: request.userId,
            title: title,
            tasks: request.body.tasks,
            taskOrder: request.body.taskOrder,
            category: request.body.category,
            color: request.body.color,
            percentage: calculatePercentage(request),
        },
        placement: placementOf(request.body),
    })
        .then(() => response.json(title + " létrehozva."))
        .catch((error) => serverError(response, error, "Todos.create"));
});
