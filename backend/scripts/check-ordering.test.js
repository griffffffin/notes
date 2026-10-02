/* A SORSZÁM-ELLENŐRZÉS SZABÁLYA — adatbázis nélkül.

   A szkript maga csak olvas és jelent; a döntés, hogy MI a lelet, ebben az egy tiszta
   függvényben él. Két különböző súlyú dolgot kell megkülönböztetnie: a HIBÁS sorszám
   (hiányzó, nem egész, határon kívüli) a rendezést teszi kiszámíthatatlanná, a
   HOLTVERSENY viszont legális — az (order, _id) kulcs feloldja —, csak tájékoztatás. A
   ritka sorszámozás óta a HÉZAG nem lelet. */
const test = require("node:test");
const assert = require("node:assert");
const {problemsFor} = require("./check-ordering");
const {GAP, ORDER_LIMIT} = require("../src/ordering");

const items = (...orders) => orders.map((order, index) => ({_id: "id" + index, order}));

test("ritka, hézagos lista: nincs lelet", () => {
    assert.deepStrictEqual(problemsFor(items(GAP, 2 * GAP, 2 * GAP + 7, 9 * GAP)), {invalid: [], ties: []});
});

test("a régi, sűrű lista is ép (az átállítás előtti adat) — és a 0, a negatív is", () => {
    assert.deepStrictEqual(problemsFor(items(1, 2, 3, 4)), {invalid: [], ties: []});
    assert.deepStrictEqual(problemsFor(items(-GAP, 0, GAP)), {invalid: [], ties: []});
});

test("a sorrend nem számít — a HALMAZ számít", () => {
    assert.deepStrictEqual(problemsFor(items(3 * GAP, GAP, 2 * GAP)), {invalid: [], ties: []});
});

test("üres lista ép (új felhasználó)", () => {
    assert.deepStrictEqual(problemsFor([]), {invalid: [], ties: []});
});

test("a HIBÁS sorszámú elemeket azonosítóval megnevezi", () => {
    const list = [
        {_id: "jó", order: GAP},
        {_id: "hiányzik"},
        {_id: "szöveg", order: "5"},
        {_id: "tört", order: 1.5},
        {_id: "túl-nagy", order: ORDER_LIMIT + 1},
        {_id: "nem-szám", order: NaN},
    ];

    assert.deepStrictEqual(problemsFor(list).invalid, ["hiányzik", "szöveg", "tört", "túl-nagy", "nem-szám"]);
});

test("a HOLTVERSENY nem hiba, csak tájékoztatás — sorszámonként egyszer", () => {
    const {invalid, ties} = problemsFor(items(GAP, GAP, GAP, 2 * GAP, 5 * GAP, 5 * GAP));

    assert.deepStrictEqual(invalid, []);
    assert.deepStrictEqual(ties, [GAP, 5 * GAP]);
});
