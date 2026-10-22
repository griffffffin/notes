/* A FELHASZNÁLÓ-MODELL ESZKÖZ-TITOK MEZŐJE (l. src/deviceSecrets.js) — két tény, amire a kód épít, és
   amelyik elcsúszva sem hibázna semmit.

   1. A MEZŐ A SÉMÁBAN VAN. A kijelentkezés `$unset: {deviceSecrets: ""}`-tal törli az összes titkot
      (controllers/Users/logout.js), a Mongoose viszont a sémán KÍVÜLI útvonal `$unset`-jét NÉMÁN eldobja
      — MÉRVE (2026-10-22, valódi FerretDB-n). Ha a mezőt egyszer
      átneveznék, a kijelentkezés tovább „sikerülne", csak a titkok maradnának életben. A logout.test.js a
      kulcsot rögzíti, ez a sémát — a kettő együtt köti össze őket.
   2. A BEJEGYZÉS ALAKJA {secret, expiresDay} (a visszatérőnél + `returning`), saját `_id` nélkül. A
      Mongoose a beágyazott sémának alapból azonosítót gyártana: minden bejegyzés hízna tőle, és a tárolt
      alak nem az lenne, amit a deviceSecrets.js feltételes írásai és a FerretDB-próba feltételeznek.

   Adatbázis nélkül fut (validateSync, toObject). */
const test = require("node:test");
const assert = require("node:assert");
const Users = require("./users");

const DEVICE = "A".repeat(21) + "A";

test("a deviceSecrets a sémában van, Map-ként — a kijelentkezés $unset-je különben némán elmaradna", () => {
    assert.strictEqual(Users.schema.path("deviceSecrets")?.instance, "Map",
        "Nincs deviceSecrets Map a sémában. A logout.js `$unset`-je ekkor hatástalan: a titkok a kijelentkezés után is élnek.");
});

test("egy bejegyzés pontosan {secret, expiresDay} (+ visszatérőnél returning) — saját _id nélkül", () => {
    const born = {secret: "pepper1.x", expiresDay: 20000};
    const returning = {secret: "pepper1.y", expiresDay: 20003, returning: true};
    const OTHER = "B".repeat(21) + "A";
    const user = new Users({name: "teszt", password: "hash", deviceSecrets: {[DEVICE]: born, [OTHER]: returning}});

    assert.strictEqual(user.validateSync(), undefined);
    assert.deepStrictEqual(user.toObject({flattenMaps: true}).deviceSecrets, {[DEVICE]: born, [OTHER]: returning},
        "A bejegyzés alakja más, mint amire a deviceSecrets.js épít (pl. a Mongoose saját _id-t tett bele, vagy eldobta a returning-ot).");
});
