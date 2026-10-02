const router = require("express").Router();
const Todos = require("../../models/todos");
const serverError = require("../../serverError");
const {resolveSlot} = require("../../ordering");
const {writeItem} = require("../../itemWrite");
const {placementOf} = require("../../middleware/validators");

/* Egyetlen to-do átsorolása — a főoldali húzás ezt hívja. A TULAJDON-ellenőrzést
   a route-lánc requireOwnership middleware-e végezte (request.item a saját elem).

   Miért külön végpont, és nem az /update? Mert a húzás CSAK a helyet
   változtatja. Az /update a teljes tartalmat várja (cím, listaelemek, kategória,
   szín), tehát a kliensnek vissza kellene küldenie mindazt, amit épp nem
   szerkesztett — ami versenyhelyzetet szülne: ha közben egy másik lapon módosítod
   a címet, az átsorolás visszaírná a régit.

   A helyet ugyanúgy a közös ordering modul számolja, mint az /update-nél. */
module.exports = router.post("/", async (request, response) => {
    try {
        const slot = await resolveSlot(Todos, request.userId, placementOf(request.body), request.item);
        /* Ha a to-do MÁR ott áll, ahova kérik, arra a saját, beszédes válasz jár —
           írás (és a változás-számláló léptetése) nélkül. */
        if (slot.unchanged) return response.json("Sorrend változatlan.");
        await writeItem(Todos, request.userId, request.body.id, {}, slot);
        response.json("Sorrend frissítve.");
    } catch (error) {
        serverError(response, error, "Todos.reorder");
    }
});
