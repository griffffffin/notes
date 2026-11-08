/* A VÍZJEL BEKÖTÉSE - a valódi changes.js a valódi, környezetből beállított vízjel-példányon át
   (watermark.js) forgatja-e a szinkron-generációt, ha egy léptetés visszaesést mutat.

   A `STATE_DIR`-t a modulok betöltése ELŐTT állítjuk: a példány betöltéskor olvassa. A fájlban
   a felhasználó számlálójának régebbi, NAGYOBB értéke áll - mintha az adatbázist egy korábbi
   mentésből állították volna vissza. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {fileTempDirs} = require("./test/tempDirs");

const freshDir = fileTempDirs("watermark-int-");
const stateDir = freshDir();
const USER = "507f1f77bcf86cd799439011";
const SYNC_USER = "507f1f77bcf86cd799439033";
fs.writeFileSync(path.join(stateDir, "counter-watermarks.json"),
    JSON.stringify({version: 1, users: {[USER]: {quotes: 100}, [SYNC_USER]: {quotes: 50}}}));
process.env.STATE_DIR = stateDir;

const {userCounterStub} = require("./test/userCounterStub");
const counter = userCounterStub();
const userModelPath = require.resolve("./models/users");
require.cache[userModelPath] = {id: userModelPath, filename: userModelPath, loaded: true, exports: counter};
const {memoryModel, stubTombstones} = require("./test/memoryModel");
stubTombstones();
for (const [file, exportName] of [["./models/quotes", "quotes"], ["./models/todos", "to-dos"]]) {
    const resolved = require.resolve(file);
    require.cache[resolved] = {id: resolved, filename: resolved, loaded: true, exports: memoryModel([], {exportName})};
}
const {countChanges} = require("./changes");

const Quotes = {exportName: "quotes", modelName: "Quotes"};

test("a vízjel alatti léptetés után a szekció generációja forog - egyszer, és a következő írás már nem forgat", async () => {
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
    /* A vízjel 100; a visszaállított számláló 99 - a következő léptetés 100-at ad, ami a valaha
       látottal egyenlő. Olvasásként ez rendben volna; léptetés után viszont csak akkor lehet
       ennyi, ha az adatbázis visszaesett. */
    const user = "507f1f77bcf86cd799439022";
    const Notes = {exportName: "notes", modelName: "Notes"};
    counter.counters.set(user, {notes: 99});
    // A vízjel 100 - egy korábbi OLVASÁS látta (a betöltött példány a fájlt nem olvassa újra).
    await require("./watermark").observe(user, "notes", 100, {written: false});

    await countChanges(Notes, user, async () => undefined);

    assert.match(counter.generations.get(user)?.notes ?? "", /^[A-Za-z0-9_-]{22}$/);
});

test("a SZINKRON olvasása is figyeli a vízjelet: a vízjel alatti számláló láttán a generáció forog", async () => {
    process.env.JWT_SECRET = process.env.JWT_SECRET || "teszt-titok";
    const express = require("express");
    const request = require("supertest");
    const {sessionCookieFor} = require("./test/authStub");
    const app = express();
    app.use(express.json());
    app.use(require("./routes"));

    /* A vízjel 50, a számláló 0 (az adatbázis „visszaesett") - írás nélkül, csak egy szinkron. A
       generáció ELŐRE ismert: a generationOf hiányzó generációt magától LÉTREHOZ, tehát a puszta
       „van generáció" a forgatás nélkül is igaz volna (a mutáció-próba így találta meg). */
    const before = "B".repeat(22);
    counter.generations.set(SYNC_USER, {quotes: before});
    const response = await request(app).post("/quotes/sync").set("Cookie", sessionCookieFor(SYNC_USER)).send({cursor: null});

    assert.strictEqual(response.status, 200);
    const after = counter.generations.get(SYNC_USER)?.quotes ?? "";
    assert.match(after, /^[A-Za-z0-9_-]{22}$/);
    assert.notStrictEqual(after, before, "a generáció forgott");
    assert.strictEqual(response.body.reset, true);
});
