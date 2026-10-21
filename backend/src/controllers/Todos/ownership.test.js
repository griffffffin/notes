/* A tulajdonos-ellenőrzés tesztjei — a második nagy biztonsági garancia.
   A régi appban bárki elolvashatta, módosíthatta és TÖRÖLHETTE más listáját,
   ha ismerte az azonosítóját. Itt rögzítjük, hogy ez soha ne térhessen vissza.

   A Mongoose-modellt kicseréljük (mock): így a controller logikáját adatbázis
   nélkül, gyorsan tudjuk vizsgálni. */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const {userStub, sessionCookieFor} = require("../../test/authStub");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.JWT_SECRET = "teszt-titok-csak-a-teszthez";

/* A Todos modell helyére saját, memóriabeli változatot teszünk. A require-gyorsítótár
   kulcsa a feloldott elérési út, ezért azt írjuk felül a controller betöltése ELŐTT.

   Az azonosítók VALÓDI ObjectId-k: az őr és az id-ellenőrzés a formájukat is
   nézi, tehát kitalált szöveggel ("anna-id") a kérés már ott elbukna, és nem a
   tulajdonlást vizsgálnánk. */
const modelPath = require.resolve("../../models/todos");
const userModelPath = require.resolve("../../models/users");
const newId = () => new mongoose.Types.ObjectId().toString();
const {memoryModel, stubTombstones} = require("../../test/memoryModel");
const {userCounterStub} = require("../../test/userCounterStub");
const {GAP} = require("../../ordering");
const OWNER = newId();
const STRANGER = newId();
const MISSING_ID = newId();
const OWNER_LIST = {_id: newId(), user: OWNER, title: "Anna listája", order: GAP};
// Anna második listája: az átsorolásnak legyen hova mozdulnia.
const OWNER_SECOND = {_id: newId(), user: OWNER, title: "Anna másik listája", order: 2 * GAP};

/* VÉGREHAJTÓ memóriamodell (test/memoryModel.js): az átsorolás a hely kiszámításához
   tényleges szomszéd-lekérdezéseket futtat. Minden teszt előtt újratöltjük (egy
   törlés ne vigye át a hatását a következőre). */
const TodosModel = memoryModel([], {exportName: "to-dos"});
test.beforeEach(() => {
    TodosModel.state.length = 0;
    TodosModel.state.push({...OWNER_LIST}, {...OWNER_SECOND});
});
require.cache[modelPath] = {id: modelPath, filename: modelPath, loaded: true, exports: TodosModel};
// A törlés sírkövet is ír (src/deletions.js) — memóriában.
stubTombstones();

// Az őr azóta a user létezését is ellenőrzi — Anna és Béla is valódi fiók.
require.cache[userModelPath] = {
    id: userModelPath, filename: userModelPath, loaded: true,
    exports: {
        // A pótlék ELŐBB, a saját findById UTÁNA: az auth ennek a tesztnek a felhasználóit lássa.
        /* A változás-számláló (changes.js) a felhasználón él: minden írás lépteti. */
        ...userCounterStub(),
        findById: async (id) => [OWNER, STRANGER].includes(String(id)) ? userStub(id) : null,
    },
};

const auth = require("../../middleware/auth");
const requireOwnership = require("../../middleware/requireOwnership");
const Todos = require("../../models/todos");
const readById = require("./readById");
const deleteTodo = require("./delete");
const reorder = require("./reorder");

const app = express();
app.use(express.json());
app.use(auth);
/* A tulajdon-ellenőrzés a route-lánc requireOwnership middleware-ébe költözött (a
   controllerek a request.item-ből dolgoznak) — a teszt a valódi láncot tükrözi.
   A Todos itt a fent require.cache-be tett mock (findById-t ad). */
app.use("/id", requireOwnership(Todos), readById);
app.use("/delete", requireOwnership(Todos), deleteTodo);
app.use("/reorder", requireOwnership(Todos), reorder);


test("a tulajdonos elolvashatja a saját listáját", async () => {
    const response = await request(app).post("/id")
        .set("Cookie", sessionCookieFor(OWNER))
        .send({id: OWNER_LIST._id});
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body.title, "Anna listája");
});

test("IDEGEN nem olvashatja el más listáját (403)", async () => {
    const response = await request(app).post("/id")
        .set("Cookie", sessionCookieFor(STRANGER))
        .send({id: OWNER_LIST._id});
    assert.strictEqual(response.status, 403);
});

test("IDEGEN nem törölheti más listáját (403)", async () => {
    const response = await request(app).post("/delete")
        .set("Cookie", sessionCookieFor(STRANGER))
        .send({id: OWNER_LIST._id});
    assert.strictEqual(response.status, 403);
});

test("a tulajdonos törölheti a sajátját", async () => {
    const response = await request(app).post("/delete")
        .set("Cookie", sessionCookieFor(OWNER))
        .send({id: OWNER_LIST._id});
    assert.strictEqual(response.status, 200);
});

test("nem létező listánál sem szivárog ki információ (403, nem 404)", async () => {
    // Szándékos: a 404 elárulná, hogy létezik-e az adott azonosító.
    const response = await request(app).post("/id")
        .set("Cookie", sessionCookieFor(OWNER))
        .send({id: MISSING_ID});
    assert.strictEqual(response.status, 403);
});

/* Az átsorolás (főoldali húzás) ugyanúgy más listáját is elérhetné, mint az
   olvasás vagy a törlés — a tulajdonos-ellenőrzésnek ott is állnia kell. */
test("IDEGEN nem sorolhatja át más listáját (403)", async () => {
    const response = await request(app).post("/reorder")
        .set("Cookie", sessionCookieFor(STRANGER))
        .send({id: OWNER_LIST._id, after: OWNER_SECOND._id, before: null});
    assert.strictEqual(response.status, 403);
});

test("a tulajdonos átsorolhatja a sajátját", async () => {
    const response = await request(app).post("/reorder")
        .set("Cookie", sessionCookieFor(OWNER))
        .send({id: OWNER_LIST._id, after: OWNER_SECOND._id, before: null});
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body, "Sorrend frissítve.");
});

test("a mostani helyére húzva nem csinál semmit", async () => {
    const response = await request(app).post("/reorder")
        .set("Cookie", sessionCookieFor(OWNER))
        .send({id: OWNER_LIST._id, after: null, before: OWNER_SECOND._id});
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body, "Sorrend változatlan.");
});
