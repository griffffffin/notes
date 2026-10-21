/* AZ ÁTHELYEZÉS MINDEN ÚTJA a végpontokon át — mindkét szekcióban, a VALÓDI
   útvonal-táblán (routes.js: validátorok, zár, tulajdon-ellenőrzés, elem-kvóta), a
   modellek helyén egy végrehajtó memóriamodellel (test/memoryModel.js).

   A user feltétele a ritka sorszámozáshoz (E2EE.md 6.3/D1): az áthelyezés minden mai
   útja megmarad, és mindegyikre teszt kell —
     - a HÚZÁS (lefelé: a célkártya UTÁN, felfelé: ELÉ — csak a célkártyát küldi),
     - a szerkesztő SORSZÁM-LÉPTETŐJE (létrehozásnál és módosításnál: mindkét szomszéd),
     - húzás SZŰRT vagy TALÁLATI nézetben: a célkártya GLOBÁLIS helyére (a kliens a
       globális szomszédot nem ismeri — a szerver keresi meg),
     - a lista ELEJE és VÉGE.
   A teszt a lista SORRENDJÉT nézi (a tárolt kulcs szerint), nem a lekérdezések alakját.

   A kliens oldala (mit küld a húzás és a léptető) a frontend tesztjeiben él
   (CardList/placement.test.ts, a szerkesztők tesztjei). */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const request = require("supertest");
const {userStub, sessionCookieFor} = require("../test/authStub");
const {memoryModel, listOf, stubTombstones} = require("../test/memoryModel");
const {userCounterStub} = require("../test/userCounterStub");
const {GAP} = require("../ordering");

process.env.JWT_SECRET = "teszt-titok-csak-a-teszthez";

const id = (number) => number.toString(16).padStart(24, "0");

/* A modellek a VALÓDI routes.js mögé kerülnek: a require-gyorsítótárba tesszük őket,
   MIELŐTT a routes betöltődik. A Users-pótlék bármely azonosítóra ad felhasználót (a
   tesztek fiókonként külön vödörben futnak — a kérés-korlát fiók-alapú), és jegyzi a
   változás-számláló léptetéseit. */
const Todos = memoryModel([], {exportName: "to-dos", modelName: "Todos"});
const Quotes = memoryModel([], {exportName: "quotes", modelName: "Quotes"});
const bumps = [];
const Users = {
    // A pótlék ELŐBB, a saját findById UTÁNA: az auth ennek a tesztnek a felhasználóit lássa.
    ...userCounterStub({onBump: ({user, key}) => bumps.push({user, key})}),
    findById: async (userId) => userStub(userId),
};
for (const [file, exports] of [["../models/todos", Todos], ["../models/quotes", Quotes], ["../models/users", Users]]) {
    const resolved = require.resolve(file);
    require.cache[resolved] = {id: resolved, filename: resolved, loaded: true, exports};
}
// A létrehozás a sírköveket is kérdezi, a törlés írja (src/deletions.js) — memóriában.
stubTombstones();
const routes = require("../routes");
const GOLDEN = require("../test/goldenVector.fixture");
const app = express();
app.use(express.json());
app.use(routes);

const SECTIONS = [
    {name: "to-dos", Model: Todos,
        content: () => ({title: "Lista", category: "otthon", color: "warning", tasks: {}, taskOrder: []})},
    /* A borítéknak valódi alakúnak kell lennie: a szigorú validátor (validateQuote.js) a
       kitalált "e2ee1.iv.ct"-t már elutasítaná — a valódi frontend-kimenet (arany-vektor) megy. */
    {name: "quotes", Model: Quotes, content: () => ({ciphertext: GOLDEN.ciphertext})},
];

/* Minden teszt SAJÁT felhasználóval: így a kérés-korlát vödrei és a listák sem
   keverednek, és egy másik felhasználó eleme mindig „idegen". */
let nextUser = 0x1000;
let nextItem = 1;
function freshList(Model, count) {
    const user = id(nextUser++);
    const ids = Array.from({length: count}, () => id(nextItem++));
    ids.forEach((itemId, index) => Model.state.push({_id: itemId, user, order: (index + 1) * GAP}));
    return {user, ids, post: (path, body) => request(app).post(path).set("Cookie", sessionCookieFor(user)).send(body)};
}
const newId = () => id(nextItem++);
const orderOf = (Model, itemId) => Model.state.find((item) => item._id === itemId)?.order;

test.beforeEach(() => { bumps.length = 0; });

for (const {name, Model, content} of SECTIONS) {
    const base = `/${name}`;

    // ——— LÉTREHOZÁS: a szerkesztő léptetője (mindkét szomszéd) ———

    test(`${name} — létrehozás a lista ELEJÉRE (a szerkesztő alapértelmezése)`, async () => {
        const {user, ids: [a, b], post} = freshList(Model, 2);
        const created = newId();

        const response = await post(`${base}/create`, {id: created, ...content(), after: null, before: a});

        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(listOf(Model, user), [created, a, b]);
    });

    test(`${name} — létrehozás a lista VÉGÉRE és KÉT ELEM KÖZÉ`, async () => {
        const {user, ids: [a, b], post} = freshList(Model, 2);
        const last = newId(), middle = newId();

        await post(`${base}/create`, {id: last, ...content(), after: b, before: null});
        await post(`${base}/create`, {id: middle, ...content(), after: a, before: b});

        assert.deepStrictEqual(listOf(Model, user), [a, middle, b, last]);
    });

    test(`${name} — létrehozás ÜRES listába: GAP`, async () => {
        const {user, post} = freshList(Model, 0);
        const created = newId();

        await post(`${base}/create`, {id: created, ...content(), after: null, before: null});

        assert.deepStrictEqual(listOf(Model, user), [created]);
        assert.strictEqual(orderOf(Model, created), GAP);
    });

    test(`${name} — a kliens által küldött SORSZÁMOT a szerver figyelmen kívül hagyja`, async () => {
        // A sorszám a szerveré (a zár alatt számolt): a kliens csak a helyet kérheti.
        const {post} = freshList(Model, 0);
        const created = newId();

        await post(`${base}/create`, {id: created, ...content(), order: -123456, after: null, before: null});

        assert.strictEqual(orderOf(Model, created), GAP);
    });

    test(`${name} — létrehozás hely nélkül: 400 (a hely-validátor a láncban)`, async () => {
        const {post} = freshList(Model, 1);

        assert.strictEqual((await post(`${base}/create`, {id: newId(), ...content()})).status, 400);
    });

    test(`${name} — az ISMÉTELT létrehozás nem hoz létre újat, és nem is lépteti a számlálót`, async () => {
        const {user, ids: [a], post} = freshList(Model, 1);
        const created = newId();
        const body = {id: created, ...content(), after: null, before: a};

        await post(`${base}/create`, body);
        const bumpsAfterFirst = bumps.length;
        const again = await post(`${base}/create`, body);

        assert.strictEqual(again.status, 200);
        assert.deepStrictEqual(listOf(Model, user), [created, a]);
        assert.strictEqual(bumps.length, bumpsAfterFirst, "az ismétlés semmit nem ír");
    });

    test(`${name} — ugyanoda sok létrehozás: újraosztással is mind a helyére kerül`, async () => {
        // Mindig az első és a második közé: ~16 után elfogy a hely, újra kell osztani.
        const {user, ids: [a, b], post} = freshList(Model, 2);
        const expected = [a];
        for (let round = 0; round < 24; round++) {
            const created = newId();
            const response = await post(`${base}/create`, {id: created, ...content(), after: expected.at(-1), before: b});
            assert.strictEqual(response.status, 200);
            expected.push(created);
        }

        assert.deepStrictEqual(listOf(Model, user), [...expected, b]);
    });

    // ——— MÓDOSÍTÁS: a szerkesztő léptetője ———

    test(`${name} — módosítás HELY-VÁLTÁSSAL (léptető): a tartalom és a hely is íródik`, async () => {
        const {user, ids: [a, b, c], post} = freshList(Model, 3);

        const response = await post(`${base}/update`, {id: c, ...content(), after: null, before: a});

        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(listOf(Model, user), [c, a, b]);
    });

    test(`${name} — módosítás hely NÉLKÜL: a sorszám változatlan`, async () => {
        const {ids: [, b], post} = freshList(Model, 3);
        const before = orderOf(Model, b);

        assert.strictEqual((await post(`${base}/update`, {id: b, ...content()})).status, 200);

        assert.strictEqual(orderOf(Model, b), before);
    });

    test(`${name} — módosítás a JELENLEGI helyére: a sorszám változatlan`, async () => {
        const {ids: [a, b, c], post} = freshList(Model, 3);
        /* A b SZÁNDÉKOSAN nem a két szomszéd felezőpontján áll: ott egy fölösleges
           újraszámolás véletlenül ugyanazt az értéket adná, és a teszt nem látná. */
        Model.state.find((item) => item._id === b).order = orderOf(Model, a) + 10;
        const before = orderOf(Model, b);

        await post(`${base}/update`, {id: b, ...content(), after: a, before: c});

        assert.strictEqual(orderOf(Model, b), before);
    });

    // ——— ÁTSOROLÁS: a húzás (csak a célkártya) ———

    test(`${name} — húzás LEFELÉ: a célkártya UTÁN`, async () => {
        const {user, ids: [a, b, c], post} = freshList(Model, 3);

        const response = await post(`${base}/reorder`, {id: a, after: c, before: null});

        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(listOf(Model, user), [b, c, a]);
    });

    test(`${name} — húzás FELFELÉ: a célkártya ELÉ`, async () => {
        const {user, ids: [a, b, c], post} = freshList(Model, 3);

        await post(`${base}/reorder`, {id: c, after: null, before: b});

        assert.deepStrictEqual(listOf(Model, user), [a, c, b]);
    });

    test(`${name} — húzás SZŰRT nézetben: a célkártya GLOBÁLIS helyére`, async () => {
        /* A szűrt nézet [a, b, c]-t mutatja; az x és az y nem látszik. A kliens csak a
           célkártyát ismeri — a globális szomszédot a szerver keresi meg. */
        const {user, ids: [a, x, b, y, c], post} = freshList(Model, 5);

        await post(`${base}/reorder`, {id: c, after: null, before: b});
        assert.deepStrictEqual(listOf(Model, user), [a, x, c, b, y], "felfelé: KÖZVETLENÜL b elé");

        await post(`${base}/reorder`, {id: a, after: b, before: null});
        assert.deepStrictEqual(listOf(Model, user), [x, c, b, a, y], "lefelé: KÖZVETLENÜL b után");
    });

    test(`${name} — húzás a lista ELEJÉRE és VÉGÉRE (az első / az utolsó kártyára)`, async () => {
        const {user, ids: [a, b, c], post} = freshList(Model, 3);

        await post(`${base}/reorder`, {id: b, after: null, before: a});
        assert.deepStrictEqual(listOf(Model, user), [b, a, c]);

        await post(`${base}/reorder`, {id: b, after: c, before: null});
        assert.deepStrictEqual(listOf(Model, user), [a, c, b]);
    });

    test(`${name} — átsorolás UGYANODA: „Sorrend változatlan.", írás és léptetés nélkül`, async () => {
        const {ids: [a, b], post} = freshList(Model, 3);
        const before = orderOf(Model, b);

        const response = await post(`${base}/reorder`, {id: b, after: a, before: null});

        assert.strictEqual(response.body, "Sorrend változatlan.");
        assert.strictEqual(orderOf(Model, b), before);
        assert.strictEqual(bumps.length, 0);
    });

    test(`${name} — elavult nézet: az azóta törölt célkártya UTÁN → a lista végére`, async () => {
        const {user, ids: [a, b, c], post} = freshList(Model, 3);
        await post(`${base}/delete`, {id: c});

        await post(`${base}/reorder`, {id: a, after: c, before: null});

        assert.deepStrictEqual(listOf(Model, user), [b, a]);
    });

    test(`${name} — IDEGEN horgony: mintha nem létezne (más elemének helye nem szivárog)`, async () => {
        const stranger = freshList(Model, 1);
        const {user, ids: [a, b], post} = freshList(Model, 2);

        await post(`${base}/reorder`, {id: a, after: null, before: stranger.ids[0]});

        assert.deepStrictEqual(listOf(Model, user), [a, b], "eltűntként kezelve: a lista elejére");
        assert.deepStrictEqual(listOf(Model, stranger.user), stranger.ids, "az idegen lista érintetlen");
    });

    test(`${name} — önmagára mutató szomszéd: 400`, async () => {
        const {ids: [a], post} = freshList(Model, 2);

        assert.strictEqual((await post(`${base}/reorder`, {id: a, after: a, before: null})).status, 400);
    });

    // ——— TÖRLÉS ———

    test(`${name} — törlés: senki más sorszáma nem mozdul, a számláló lép`, async () => {
        const {user, ids: [a, b, c], post} = freshList(Model, 3);
        const orders = [orderOf(Model, a), orderOf(Model, c)];

        assert.strictEqual((await post(`${base}/delete`, {id: b})).status, 200);

        assert.deepStrictEqual(listOf(Model, user), [a, c]);
        assert.deepStrictEqual([orderOf(Model, a), orderOf(Model, c)], orders);
        assert.ok(bumps.some((bump) => bump.user === user && bump.key === "changes." + name));
    });

    // ——— A SZERKESZTŐ FORRÁSA ———

    test(`${name} — /order: a saját azonosítók a lista sorrendjében (holtversenyben az azonosító dönt)`, async () => {
        const stranger = freshList(Model, 2);
        const {user, ids: [a, b, c], post} = freshList(Model, 3);
        /* Egy KÉSŐBB tárolt, de KISEBB azonosítójú elem holtversenyben a b-vel: a
           tárolási sorrend és az azonosító-sorrend itt SZÁNDÉKOSAN eltér — csak az
           (order, _id) kulcs teszi a b ELÉ. */
        const early = id(0);   // ilyet a freshList soha nem gyárt (1-től számoz), és ez a legkisebb
        Model.state.push({_id: early, user, order: orderOf(Model, b)});

        const response = await post(`${base}/order`, {});

        assert.strictEqual(response.status, 200);
        assert.deepStrictEqual(response.body, [a, early, b, c]);
        assert.ok(!response.body.some((itemId) => stranger.ids.includes(itemId)), "idegen elem nem szivárog");
    });
}
