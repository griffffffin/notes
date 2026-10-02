const router = require("express").Router();
const Quotes = require("../../models/quotes");
const serverError = require("../../serverError");
const {findOwnedList} = require("../../ownership");

/* A felhasználó idézeteinek AZONOSÍTÓI, a lista sorrendjében (order, _id) — a
   szerkesztő ebből számolja a sorszám-léptető pozícióját és a mentéskori szomszédokat:
   a felületen látható sorszám SZÁRMAZTATOTT (l. ordering.js).

   CSAK az azonosítók mennek ki: a szerkesztőnek a többi idézet tartalma nem kell.
   MÉRVE (FerretDB a Pi-n, idézet-alakú adattal): 10 000 elemnél 264 KB és ~0,5 s, a
   teljes lista 8,8 MB-ja és ~2,4 s-a helyett.

   ÁTMENETI az idézetnél: az E2EE-menet F3b fázisa után a szerkesztő a helyi tükörből
   (a kliens saját, rendezett másolatából) számol, és ez a végpont ott kivezethető. A
   to-dóé addig marad, amíg az nem kap tükröt. */
module.exports = router.post("/", (request, response) =>
    findOwnedList(Quotes, request.userId).select("_id").lean()
        .then((quotes) => response.json(quotes.map((quote) => String(quote._id))))
        .catch((error) => serverError(response, error, "Quotes.readOrder")));
