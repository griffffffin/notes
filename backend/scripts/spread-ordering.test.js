/* AZ ÁTÁLLÍTÓ SZKRIPT tesztjei — adatbázis nélkül, a végrehajtó memóriamodellen
   (src/test/memoryModel.js).

   A szkript két ígéretet tesz, és mindkettő itt kap próbát: (1) a RANG alapján számoz
   újra, tehát többször futtatva sem ront (a második futás semmit nem ír); (2) a
   sorrend-megtartó írási sorrend miatt egy félbeszakadás után is rendezett a lista, és
   egy újabb futtatás befejezi. A valódi FerretDB-n ugyanez a repón kívüli ellenőrző
   szkripttel fut (E2EE.md 6.6 F3-0). */
const test = require("node:test");
const assert = require("node:assert");

/* A változás-számláló (src/changes.js) a felhasználón él: a Users-pótlék a léptetéseket
   jegyzi, MIELŐTT a szkript (és vele a changes.js) betöltődne. */
const bumps = [];
const userModelPath = require.resolve("../src/models/users");
require.cache[userModelPath] = {
    id: userModelPath, filename: userModelPath, loaded: true,
    exports: {updateOne: async (filter) => { bumps.push(String(filter._id)); return {matchedCount: 1}; }},
};
const {spreadPlan, runSpread} = require("./spread-ordering");
const {GAP} = require("../src/ordering");
const {memoryModel, listOf} = require("../src/test/memoryModel");

const id = (number) => number.toString(16).padStart(24, "0");
const items = (orders, user = "u1", base = 0) =>
    orders.map((order, index) => ({_id: id(base + index + 1), user, order}));
const ordersOf = (Model, user = "u1") => listOf(Model, user)
    .map((itemId) => Model.state.find((item) => item._id === itemId).order);
const quiet = {log: () => undefined, warn: () => undefined};

test.beforeEach(() => { bumps.length = 0; });

test("a sűrű lista a rang szerinti GAP-többszörösökre áll át — a sorrend nem változik", async () => {
    const Model = memoryModel(items([1, 2, 3, 4, 5]));
    const before = listOf(Model, "u1");

    await runSpread({sections: [{name: "quotes", model: Model}], write: true, ...quiet});

    assert.deepStrictEqual(listOf(Model, "u1"), before);
    assert.deepStrictEqual(ordersOf(Model), [1, 2, 3, 4, 5].map((rank) => rank * GAP));
});

test("MÁSODSZOR futtatva nincs írnivaló — a rangból ugyanaz az érték jön ki", async () => {
    const Model = memoryModel(items([1, 2, 3]));
    await runSpread({sections: [{name: "quotes", model: Model}], write: true, ...quiet});
    bumps.length = 0;

    const {writes} = await runSpread({sections: [{name: "quotes", model: Model}], write: true, ...quiet});

    assert.strictEqual(writes, 0);
    assert.deepStrictEqual(bumps, [], "írás nélkül a számláló sem lép");
});

test("hézagos, holtversenyes, negatív sorszámú lista: a rang dönt, (order, _id) szerint", () => {
    const list = [{_id: id(3), order: 7}, {_id: id(1), order: 7}, {_id: id(2), order: -40}, {_id: id(4), order: 9000}];

    const plan = spreadPlan(list);

    const targets = Object.fromEntries(plan.map((change) => [change._id, change.to]));
    // Rangsor: id(2) (−40), id(1) (7, kisebb azonosító), id(3) (7), id(4) (9000).
    assert.deepStrictEqual([targets[id(2)], targets[id(1)], targets[id(3)], targets[id(4)]],
        [GAP, 2 * GAP, 3 * GAP, 4 * GAP]);
});

test("FÉLBESZAKADT átállítás: minden ponton rendezett — és az újabb futtatás befejezi", async () => {
    const dense = [1, 2, 3, 4, 5, 6, 7, 8];
    for (let failAfter = 0; failAfter < dense.length; failAfter++) {
        const Model = memoryModel(items(dense));
        const expected = listOf(Model, "u1");
        Model.failAfter = failAfter;

        await assert.rejects(runSpread({sections: [{name: "quotes", model: Model}], write: true, ...quiet}));
        assert.deepStrictEqual(listOf(Model, "u1"), expected, `${failAfter} írás után megszakítva`);

        Model.failAfter = null;
        await runSpread({sections: [{name: "quotes", model: Model}], write: true, ...quiet});
        assert.deepStrictEqual(listOf(Model, "u1"), expected);
        assert.deepStrictEqual(ordersOf(Model), dense.map((rank) => rank * GAP), "a folytatás befejezte");
    }
});

test("SZÁRAZ futás: kiírja, mit tenne, de nem ír és nem léptet", async () => {
    const Model = memoryModel(items([1, 2, 3]));
    const lines = [];

    await runSpread({sections: [{name: "quotes", model: Model}], write: false,
        log: (line) => lines.push(line), warn: () => undefined});

    assert.deepStrictEqual(ordersOf(Model), [1, 2, 3]);
    assert.deepStrictEqual(bumps, []);
    assert.match(lines.join("\n"), /3 elem, 3 írás \(száraz futás, nem írt\)/);
});

test("sorszám NÉLKÜLI elem: azt a listát kihagyja és megnevezi — a többit átállítja", async () => {
    const Model = memoryModel([
        ...items([1, 2], "rossz", 0), {_id: id(9), user: "rossz"},
        ...items([1, 2], "jó", 20),
    ]);
    const warnings = [];

    const {skipped} = await runSpread({sections: [{name: "quotes", model: Model}], write: true,
        log: () => undefined, warn: (line) => warnings.push(line)});

    assert.strictEqual(skipped, 1);
    assert.match(warnings.join("\n"), new RegExp(id(9)));
    assert.deepStrictEqual(ordersOf(Model, "rossz").filter((order) => order !== undefined), [1, 2], "érintetlen");
    assert.deepStrictEqual(ordersOf(Model, "jó"), [GAP, 2 * GAP]);
});

test("a változás-számláló ott lép, ahol a szkript írt — előtte és utána", async () => {
    const Model = memoryModel([...items([1, 2], "régi", 0), ...items([GAP, 2 * GAP], "kész", 20)]);

    await runSpread({sections: [{name: "quotes", model: Model}], write: true, ...quiet});

    assert.deepStrictEqual(bumps, ["régi", "régi"], "a már átállított lista felhasználója nem lép");
});
