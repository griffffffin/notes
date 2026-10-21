/* A TÖRLÉS KÖNYVELÉSÉNEK tesztjei — sírkő, szándék-napló, feltámadás-őr, a sírkövek korlátja.
   Adatbázis nélkül: a felhasználó a közös számláló-pótlék (test/userCounterStub.js), a sírkő és a
   szekció a végrehajtó memóriamodell (test/memoryModel.js). Ugyanez a valódi FerretDB-n is lefut
   (a repón kívüli ellenőrző szkripttel).

   A LÉNYEG A MEGSZAKADÁS. Tranzakció nincs (MÉRVE, FerretDB v2.7), tehát a törlés két írása
   (az elem, a sírkő) között félbeszakadhat. A tesztek minden pontot végigpróbálnak, és mindegyik
   után azt kérik számon, hogy a felhasználó KÖVETKEZŐ írása a szekcióban befejezi a törlést: az
   elem nincs, a sírköve megvan — friss seq-kel —, és a szándék-napló üres. */
const test = require("node:test");
const assert = require("node:assert");
const {userCounterStub} = require("./test/userCounterStub");
const {memoryModel, stubTombstones} = require("./test/memoryModel");

const steps = [];
const counter = userCounterStub({onBump: ({set, unset}) => steps.push({bump: true, set, unset})});
const userModelPath = require.resolve("./models/users");
require.cache[userModelPath] = {id: userModelPath, filename: userModelPath, loaded: true, exports: counter};
const Tombstones = stubTombstones();

const {writeItem, deleteItem} = require("./itemWrite");
const {createOnce} = require("./controllers/createOnce");
const {TOMBSTONE_MAX, TOMBSTONE_KEEP} = require("./deletions");
const {GAP} = require("./ordering");

const id = (number) => number.toString(16).padStart(24, "0");
let nextUser = 0x100;
const freshUser = () => id(nextUser++);
const counterOf = (user, section = "quotes") => counter.counters.get(user)?.[section] ?? 0;
const pendingOf = (user) => Object.keys(counter.pending.get(user) ?? {});
const tombstoneOf = (user, itemId, section = "quotes") =>
    Tombstones.state.find((item) => item.user === user && item.section === section && item.itemId === itemId);

function section(items, exportName = "quotes") {
    return memoryModel(items, {exportName, modelName: exportName});
}

test.beforeEach(() => {
    steps.length = 0;
    Tombstones.state.length = 0;
});

test("a törlés: az elem eltűnik, a sírköve a törlés seq-jével megszületik, a szándék-napló üres", async () => {
    const user = freshUser();
    const Quotes = section([{_id: id(1), user, order: GAP}]);

    await deleteItem(Quotes, user, id(1));

    assert.deepStrictEqual(Quotes.state, []);
    assert.strictEqual(tombstoneOf(user, id(1))?.seq, 1, "az első léptetés értéke");
    assert.deepStrictEqual(pendingOf(user), []);
});

test("a szándék az ELSŐ léptetéssel kerül fel, és a MÁSODIKKAL kerül le — ugyanabban a parancsban", async () => {
    const user = freshUser();
    await deleteItem(section([{_id: id(1), user, order: GAP}]), user, id(1));

    assert.deepStrictEqual(steps.map(({set, unset}) => ({set, unset})), [
        {set: [`quotes:${id(1)}`], unset: []},
        {set: [], unset: [`quotes:${id(1)}`]},
    ]);
});

test("ELŐBB az elem, AZTÁN a sírkő — fordítva egy félbeszakadás „zombit” hagyna", async () => {
    const user = freshUser();
    const Quotes = section([{_id: id(1), user, order: GAP}]);
    const order = [];
    const deleteOne = Quotes.deleteOne;
    Quotes.deleteOne = (filter) => { order.push("elem"); return deleteOne(filter); };
    const upsert = Tombstones.updateOne;
    Tombstones.updateOne = (...args) => { order.push("sírkő"); return upsert(...args); };
    try {
        await deleteItem(Quotes, user, id(1));
    } finally {
        Tombstones.updateOne = upsert;
    }

    assert.deepStrictEqual(order, ["elem", "sírkő"]);
});

/* A MEGSZAKADÁS PONTJAI — mindegyik után a következő írás fejezi be. */
async function interruptedThenRecovered(breakIt) {
    const user = freshUser();
    const Quotes = section([{_id: id(1), user, order: GAP}, {_id: id(2), user, order: 2 * GAP}]);
    const restore = breakIt(Quotes);
    await assert.rejects(deleteItem(Quotes, user, id(1)));
    restore();
    assert.deepStrictEqual(pendingOf(user), [`quotes:${id(1)}`], "a félbemaradt törlés szándéka bent marad");
    const counterBefore = counterOf(user);

    // A következő írás ugyanebben a szekcióban — egy MÁSIK elem módosítása.
    await writeItem(Quotes, user, id(2), {ciphertext: "e2ee1.x"});

    assert.strictEqual(Quotes.state.some((item) => item._id === id(1)), false, "az elem törölve");
    const tombstone = tombstoneOf(user, id(1));
    assert.ok(tombstone, "a sírkő megszületett");
    assert.ok(tombstone.seq > counterBefore, `friss seq (${tombstone.seq} > ${counterBefore}): az is megkapja, akinek a kurzora túlment`);
    /* SAJÁT seq: nem az épp futó írásé — két rekord seq-je sosem egyezhet (a szinkron kurzora). */
    assert.notStrictEqual(tombstone.seq, Quotes.state.find((item) => item._id === id(2)).seq);
    assert.deepStrictEqual(pendingOf(user), [], "a szándék-napló kiürült");
}

test("megszakad a SÍRKŐ írásánál (az elem már törölve): a következő írás befejezi", async () => {
    await interruptedThenRecovered(() => {
        const upsert = Tombstones.updateOne;
        Tombstones.updateOne = async () => { throw new Error("a sírkő írása elszállt"); };
        return () => { Tombstones.updateOne = upsert; };
    });
});

test("megszakad az ELEM törlésénél: a következő írás befejezi", async () => {
    await interruptedThenRecovered((Quotes) => {
        const deleteOne = Quotes.deleteOne;
        Quotes.deleteOne = async () => { throw new Error("a törlés elszállt"); };
        return () => { Quotes.deleteOne = deleteOne; };
    });
});

test("„összeomlás” a szándék feljegyzése UTÁN, a munka előtt: a következő írás törli az elemet és sírkövet ír", async () => {
    const user = freshUser();
    const Quotes = section([{_id: id(1), user, order: GAP}, {_id: id(2), user, order: 2 * GAP}]);
    // A szándék fent van, az elem és a sírkő érintetlen — mintha a folyamat itt halt volna meg.
    counter.pending.set(user, {[`quotes:${id(1)}`]: true});

    await writeItem(Quotes, user, id(2), {ciphertext: "e2ee1.x"});

    assert.strictEqual(Quotes.state.some((item) => item._id === id(1)), false);
    assert.ok(tombstoneOf(user, id(1)));
    assert.deepStrictEqual(pendingOf(user), []);
});

test("a befejezés csak a SAJÁT elemet törli: a szűrő a tulajdonosra szűkít (több-bérlős védőháló)", async () => {
    /* A normál úton ilyen bejegyzés nem keletkezhet (a törlés előtt a requireOwnership áll), de a
       befejezés előtt nincs tulajdon-ellenőrzés — a szűrőnek magának kell a kérőre szűkítenie. */
    const user = freshUser(), stranger = freshUser();
    const Quotes = section([{_id: id(1), user, order: GAP}, {_id: id(3), user: stranger, order: GAP}]);
    counter.pending.set(user, {[`quotes:${id(3)}`]: true});

    await writeItem(Quotes, user, id(1), {ciphertext: "e2ee1.x"});

    assert.ok(Quotes.state.some((item) => item._id === id(3) && item.user === stranger), "az idegen elem megmaradt");
});

test("MÁS szekció félbemaradt törléséhez nem nyúl (annak a modelljét nem ismeri)", async () => {
    const user = freshUser();
    counter.pending.set(user, {[`to-dos:${id(7)}`]: true});

    await writeItem(section([{_id: id(1), user, order: GAP}]), user, id(1), {ciphertext: "e2ee1.x"});

    assert.deepStrictEqual(pendingOf(user), [`to-dos:${id(7)}`]);
    assert.strictEqual(tombstoneOf(user, id(7), "to-dos"), undefined);
});

/* A FELTÁMADÁS-ŐR (controllers/createOnce.js). */
const createQuote = (Quotes, user, itemId) => createOnce({
    Model: Quotes, userId: user, document: {_id: itemId, user, ciphertext: "e2ee1.x"}, placement: {after: null, before: null},
});

test("a már törölt azonosító létrehozás-ismétlése NEM hozza vissza — és nem is léptet", async () => {
    const user = freshUser();
    const Quotes = section([{_id: id(1), user, order: GAP}]);
    await deleteItem(Quotes, user, id(1));
    const counterBefore = counterOf(user);

    const created = await createQuote(Quotes, user, id(1));

    assert.strictEqual(created, false);
    assert.deepStrictEqual(Quotes.state, [], "nem támadt fel");
    assert.strictEqual(counterOf(user), counterBefore, "a gyors út írás és léptetés nélkül dönt");
});

test("a nagybetűs alakkal ismételt létrehozás sem kerüli meg az őrt (kanonikus azonosító)", async () => {
    const user = freshUser();
    const Quotes = section([{_id: id(0xabc), user, order: GAP}]);
    await deleteItem(Quotes, user, id(0xabc));

    assert.strictEqual(await createQuote(Quotes, user, id(0xabc).toUpperCase()), false);
});

test("ha épp ennek az azonosítónak a törlése maradt félbe, a létrehozás a befejezés UTÁN dönt: nem hozza vissza", async () => {
    const user = freshUser();
    const Quotes = section([]);
    // Az elem már törölve, a sírköve még nincs — a szándék fent maradt.
    counter.pending.set(user, {[`quotes:${id(5)}`]: true});

    const created = await createQuote(Quotes, user, id(5));

    assert.strictEqual(created, false);
    assert.deepStrictEqual(Quotes.state, []);
    assert.ok(tombstoneOf(user, id(5)), "a befejezés megírta a sírkövet");
});

test("egy MÁSIK felhasználó sírköve nem blokkolja az azonos azonosítójú létrehozást", async () => {
    const owner = freshUser(), other = freshUser();
    const Quotes = section([{_id: id(9), user: owner, order: GAP}]);
    await deleteItem(Quotes, owner, id(9));

    assert.strictEqual(await createQuote(Quotes, other, id(9)), true);
});

/* A SÍRKÖVEK KORLÁTJA (deletions.js). */
function seededTombstones(user, count) {
    for (let index = 1; index <= count; index++) {
        Tombstones.state.push({_id: id(0x100000 + index), user, section: "quotes", itemId: id(0x200000 + index), seq: index * 2});
    }
}

test(`legfeljebb ${TOMBSTONE_MAX} sírkő marad: fölötte a legrégebbiek törlődnek, ${TOMBSTONE_KEEP} marad, és a padló emelkedik`, async () => {
    const user = freshUser();
    seededTombstones(user, TOMBSTONE_MAX);
    counter.counters.set(user, {quotes: TOMBSTONE_MAX * 2});
    const Quotes = section([{_id: id(1), user, order: GAP}]);

    await deleteItem(Quotes, user, id(1));   // az 1001. sírkő

    const left = Tombstones.state.filter((item) => item.user === user).map((item) => item.seq).sort((a, b) => a - b);
    assert.strictEqual(left.length, TOMBSTONE_KEEP);
    const floor = counter.floors.get(user)?.quotes;
    assert.ok(floor !== undefined, "a padló megszületett");
    assert.ok(left.every((seq) => seq > floor), "minden megmaradt sírkő a padló fölött van");
    assert.ok(left.includes(tombstoneOf(user, id(1)).seq), "a legfrissebb (az épp most írt) megmaradt");
});

test(`${TOMBSTONE_MAX} sírkőig semmi nem törlődik, és padló sincs`, async () => {
    const user = freshUser();
    seededTombstones(user, TOMBSTONE_MAX - 1);
    counter.counters.set(user, {quotes: TOMBSTONE_MAX * 2});

    await deleteItem(section([{_id: id(1), user, order: GAP}]), user, id(1));

    assert.strictEqual(Tombstones.state.filter((item) => item.user === user).length, TOMBSTONE_MAX);
    assert.strictEqual(counter.floors.get(user), undefined);
});

test("a PADLÓ a sírkövek törlése ELŐTT íródik (fordítva egy félbeszakadás után a lemaradt eszköz némán kihagyná a törléseket)", async () => {
    const user = freshUser();
    seededTombstones(user, TOMBSTONE_MAX);
    counter.counters.set(user, {quotes: TOMBSTONE_MAX * 2});
    const order = [];
    const raise = counter.updateOne;
    counter.updateOne = (...args) => { order.push("padló"); return raise(...args); };
    const sweep = Tombstones.deleteMany;
    Tombstones.deleteMany = (...args) => { order.push("törlés"); return sweep(...args); };
    try {
        await deleteItem(section([{_id: id(1), user, order: GAP}]), user, id(1));
    } finally {
        counter.updateOne = raise;
        Tombstones.deleteMany = sweep;
    }

    assert.deepStrictEqual(order, ["padló", "törlés"]);
});

test("a padló csak emelkedhet (`$max`): egy későbbi, alacsonyabb érték nem írja felül", async () => {
    const user = freshUser();
    counter.floors.set(user, {quotes: 1e9});
    seededTombstones(user, TOMBSTONE_MAX);
    counter.counters.set(user, {quotes: TOMBSTONE_MAX * 2});

    await deleteItem(section([{_id: id(1), user, order: GAP}]), user, id(1));

    assert.strictEqual(counter.floors.get(user).quotes, 1e9);
});

test("ha a padló emelése nem talál felhasználót, a sírkövek NEM törlődnek (különben némán elvesznének)", async () => {
    const user = freshUser();
    seededTombstones(user, TOMBSTONE_MAX);
    counter.counters.set(user, {quotes: TOMBSTONE_MAX * 2});
    const raise = counter.updateOne;
    counter.updateOne = async () => ({matchedCount: 0});
    try {
        await assert.rejects(deleteItem(section([{_id: id(1), user, order: GAP}]), user, id(1)), /padló/);
    } finally {
        counter.updateOne = raise;
    }

    assert.strictEqual(Tombstones.state.filter((item) => item.user === user).length, TOMBSTONE_MAX + 1);
});
