/* A VÍZJEL BEKÖTÉSE — a valódi changes.js a valódi, környezetből beállított vízjel-példányon át
   (watermark.js) forgatja-e a szinkron-generációt, ha egy léptetés visszaesést mutat.

   A `STATE_DIR`-t a modulok betöltése ELŐTT állítjuk: a példány betöltéskor olvassa. A fájlban
   a felhasználó számlálójának régebbi, NAGYOBB értéke áll — mintha az adatbázist egy korábbi
   mentésből állították volna vissza. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "watermark-int-"));
const USER = "507f1f77bcf86cd799439011";
fs.writeFileSync(path.join(stateDir, "counter-watermarks.json"), JSON.stringify({version: 1, users: {[USER]: {quotes: 100}}}));
process.env.STATE_DIR = stateDir;

const {userCounterStub} = require("./test/userCounterStub");
const counter = userCounterStub();
const userModelPath = require.resolve("./models/users");
require.cache[userModelPath] = {id: userModelPath, filename: userModelPath, loaded: true, exports: counter};
require("./test/memoryModel").stubTombstones();
const {countChanges} = require("./changes");

const Quotes = {exportName: "quotes", modelName: "Quotes"};

test("a vízjel alatti léptetés után a szekció generációja forog — egyszer, és a következő írás már nem forgat", async () => {
    await countChanges(Quotes, USER, async () => undefined);
    const rotated = counter.generations.get(USER)?.quotes;
    assert.match(rotated ?? "", /^[A-Za-z0-9_-]{22}$/, "a generáció forgott");

    await countChanges(Quotes, USER, async () => undefined);
    assert.strictEqual(counter.generations.get(USER).quotes, rotated, "a jel az új értékre állt: nincs újabb forgatás");
});

test("a vízjel fölötti szekció (vagy felhasználó) nem forog", async () => {
    await countChanges({exportName: "to-dos", modelName: "Todos"}, USER, async () => undefined);
    assert.strictEqual(counter.generations.get(USER)["to-dos"], undefined);
});

test("a léptetés ÍRÁSKÉNT figyelt: a vízjellel EGYENLŐ új érték is visszaesés (a számláló pont eggyel alá esett)", async () => {
    /* A vízjel 100; a visszaállított számláló 99 — a következő léptetés 100-at ad, ami a valaha
       látottal egyenlő. Olvasásként ez rendben volna; léptetés után viszont csak akkor lehet
       ennyi, ha az adatbázis visszaesett. */
    const user = "507f1f77bcf86cd799439022";
    const Notes = {exportName: "notes", modelName: "Notes"};
    counter.counters.set(user, {notes: 99});
    // A vízjel 100 — egy korábbi OLVASÁS látta (a betöltött példány a fájlt nem olvassa újra).
    await require("./watermark").observe(user, "notes", 100, {written: false});

    await countChanges(Notes, user, async () => undefined);

    assert.match(counter.generations.get(user)?.notes ?? "", /^[A-Za-z0-9_-]{22}$/);
});
