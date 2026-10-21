/* A RITKA SORSZÁM a modellek szintjén — második védvonal a kódunk mögött.

   A sorszámot a szerver számolja (ordering.js), tehát a kódunk mindig érvényeset ír.
   Egy szkript vagy egy jövőbeli végpont viszont megkerülhetné: a modell validátora
   akkor is elutasítja a nem biztonságos egészet és a határon kívülit. A 0 és a negatív
   viszont ÉRVÉNYES (a lista eleje elé mindig fér egy GAP) — a korábbi `min: 1` épp ezt
   tiltotta volna. Új szekció felvételekor a modelljét ide kell írni. */
const test = require("node:test");
const assert = require("node:assert");
const Todos = require("./todos");
const Quotes = require("./quotes");
const {GAP, ORDER_LIMIT} = require("../ordering");

// A törzsek a séma minden kötelező mezőjét kielégítik — a változás-jelet (seq) is.
const MODELS = [
    ["Todos", Todos, {user: "u1", title: "Cím", category: "otthon", color: "warning", percentage: 0, seq: 1}],
    ["Quotes", Quotes, {user: "u1", ciphertext: "e2ee1.iv.ct", seq: 1}],
];

for (const [name, Model, body] of MODELS) {
    test(`${name}: a ritka sorszám — a 0 és a negatív is — érvényes`, () => {
        for (const order of [GAP, 0, -GAP, ORDER_LIMIT, -ORDER_LIMIT]) {
            assert.strictEqual(new Model({...body, order}).validateSync(), undefined, String(order));
        }
    });

    test(`${name}: a nem egész és a határon kívüli sorszámot a modell elutasítja`, () => {
        for (const order of [1.5, ORDER_LIMIT + 1, -ORDER_LIMIT - 1]) {
            assert.ok(new Model({...body, order}).validateSync()?.errors.order, String(order));
        }
    });
}
