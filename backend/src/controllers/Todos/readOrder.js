const router = require("express").Router();
const Todos = require("../../models/todos");
const serverError = require("../../serverError");
const {findOwnedList} = require("../../ownership");

/* A felhasználó to-dóinak AZONOSÍTÓI, a lista sorrendjében (order, _id) — a
   szerkesztő ebből számolja a sorszám-léptető pozícióját és a mentéskori szomszédokat:
   a felületen látható sorszám SZÁRMAZTATOTT (l. ordering.js). Csak az azonosítók
   mennek ki; az indoklás és a mérés az idézetek párjánál (Quotes/readOrder.js). */
module.exports = router.post("/", (request, response) =>
    findOwnedList(Todos, request.userId).select("_id").lean()
        .then((todos) => response.json(todos.map((todo) => String(todo._id))))
        .catch((error) => serverError(response, error, "Todos.readOrder")));
