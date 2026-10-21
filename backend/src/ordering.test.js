/* A RITKA SORSZÁMOZÁS tesztjei — adatbázis nélkül, egy VÉGREHAJTÓ memóriamodellen
   (test/memoryModel.js): a lekérdezések tényleg lefutnak, és a teszt az EREDMÉNYT, a
   lista sorrendjét kéri számon, nem a lekérdezések alakját.

   Négy réteg:
     (1) a tiszta számtan (felezőpont, a lista széle, a határ);
     (2) a sorrend-megtartó írási sorrend — MINDEN félbeszakadási pontra;
     (3) a hely megkeresésének szabályai (a kliens szándéka, elavult és idegen horgony,
         holtverseny, nagy hézag, változatlan hely);
     (4) egy hosszú, véletlen (de rögzített magú, tehát megismételhető) műveletsor,
         aminek az eredményét egy egyszerű tömb-modellel vetjük össze — ugyanazzal a
         szándékkal („X után", „Y előtt"), sorszámok nélkül.

   A memóriamodell az én művem, tehát tévedhet: ugyanez a műveletsor valódi FerretDB-n
   is lefut, eldobható adatbázisban (a repón kívüli ellenőrző szkripttel). */
const test = require("node:test");
const assert = require("node:assert");
const {
    GAP, ORDER_LIMIT, MIN_SPACING, isValidOrder, compareItems,
    orderBetween, spreadOrders, orderPreservingSequence, resolveSlot, orderForSlot,
} = require("./ordering");
const {memoryModel, listOf} = require("./test/memoryModel");

const USER = "u1";
const OTHER = "u2";
// 24 hexás, rendezhető azonosítók: a szöveg-sorrendjük a számuké.
const id = (number) => number.toString(16).padStart(24, "0");
const items = (orders, user = USER, base = 0) => orders.map((order, index) => ({_id: id(base + index + 1), user, order}));
const orderOf = (Model, itemId) => Model.state.find((item) => String(item._id) === itemId).order;

/* A seq-FOGLALÁS pótléka (a valódi a changes.js countChanges-é): egy számláló, ami a foglalt
   blokk ELSŐ értékét adja, és megjegyzi a kért darabszámokat. */
function seqReserve(start = 1) {
    let next = start;
    const reserve = async (count) => {
        reserve.calls.push(count);
        const first = next;
        next += count;
        return first;
    };
    reserve.calls = [];
    return reserve;
}

/* Determinisztikus álvéletlen (mulberry32): egy bukás ugyanazzal a maggal megismételhető. */
function seeded(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// (1) A TISZTA SZÁMTAN ---------------------------------------------------------------

test("üres listában az első elem GAP-et kap", () => {
    assert.strictEqual(orderBetween(null, null), GAP);
});

test("a lista végére a szélső + GAP, az elejére a szélső − GAP (a 0 és a negatív is érvényes)", () => {
    assert.strictEqual(orderBetween(5 * GAP, null), 6 * GAP);
    assert.strictEqual(orderBetween(null, GAP), 0);
    assert.strictEqual(orderBetween(null, 0), -GAP);
});

test("két szomszéd közé a felezőpont — egész számon", () => {
    assert.strictEqual(orderBetween(GAP, 2 * GAP), GAP + GAP / 2);
    assert.strictEqual(orderBetween(10, 13), 11);
});

test("ha nincs köztük egész (szomszédos értékek, holtverseny), NINCS hely — újra kell osztani", () => {
    assert.strictEqual(orderBetween(10, 11), null);
    assert.strictEqual(orderBetween(10, 10), null);
});

test("a határon túl nincs hely, és a felezés a határon belül is pontos", () => {
    assert.strictEqual(orderBetween(ORDER_LIMIT - 1, null), null);
    assert.strictEqual(orderBetween(null, -ORDER_LIMIT + 1), null);
    // A különbséges alak (bal + (jobb − bal) / 2) a két szélső értékre is pontos marad.
    assert.strictEqual(orderBetween(-ORDER_LIMIT, ORDER_LIMIT), 0);
});

test("érvényes sorszám: biztonságos egész a határon belül", () => {
    for (const valid of [0, -GAP, GAP, ORDER_LIMIT, -ORDER_LIMIT]) assert.strictEqual(isValidOrder(valid), true, valid);
    for (const invalid of [ORDER_LIMIT + 1, 1.5, "1", NaN, null, undefined, Infinity]) {
        assert.strictEqual(isValidOrder(invalid), false, String(invalid));
    }
});

test("a rendezési kulcs (order, _id): a sorszám dönt, holtversenyben az azonosító", () => {
    assert.ok(compareItems({order: 1, _id: id(9)}, {order: 2, _id: id(1)}) < 0);
    assert.ok(compareItems({order: 2, _id: id(1)}, {order: 2, _id: id(9)}) < 0);
    assert.strictEqual(compareItems({order: 2, _id: id(1)}, {order: 2, _id: id(1)}), 0);
});

test("egyenletes elosztás: szigorúan a határokon BELÜL, növekvően, legalább MIN_SPACING közzel", () => {
    const values = spreadOrders(0, 100 * MIN_SPACING, 9);

    assert.strictEqual(values.length, 9);
    assert.ok(values[0] > 0 && values.at(-1) < 100 * MIN_SPACING);
    for (let index = 1; index < values.length; index++) {
        assert.ok(values[index] - values[index - 1] >= MIN_SPACING);
    }
});

test("ha a térköz MIN_SPACING alá esne, az elosztás null (tágabb ablak kell)", () => {
    assert.strictEqual(spreadOrders(0, 10 * MIN_SPACING, 10), null);
});

// (2) A SORREND-MEGTARTÓ ÍRÁSI SORREND ------------------------------------------------

/* Egy írás-sorozat MINDEN előtagját alkalmazzuk (mintha ott szakadt volna félbe), és
   minden állapotban ellenőrizzük, hogy a lista a kulcs szerint szigorúan rendezett, a
   RANGSOR szerinti sorrendben. */
function everyPrefixKeepsOrder(rows, sequence) {
    const values = new Map(rows.map((row) => [String(row._id), row.order]));
    const rankOrder = rows.map((row) => String(row._id));
    const sortedOk = () => rankOrder.every((current, index) => index === 0
        || compareItems({order: values.get(rankOrder[index - 1]), _id: rankOrder[index - 1]},
            {order: values.get(current), _id: current}) < 0);
    if (!sortedOk()) return false;
    for (const change of sequence) {
        values.set(String(change._id), change.to);
        if (!sortedOk()) return false;
    }
    return true;
}

test("KONTROLL: a naiv (rangsor szerinti) írás egy félbeszakadásnál elrontja a sorrendet", () => {
    /* Enélkül a lenti tulajdonság-próba üresen is zöld lehetne: ez mutatja, hogy az
       ellenőrző tényleg észreveszi a rossz sorrendet. */
    const rows = items([1, 2, 3]);
    const naive = rows.map((row, index) => ({_id: row._id, from: row.order, to: (index + 1) * 10}));

    assert.strictEqual(everyPrefixKeepsOrder(rows, naive), false);
});

test("a sorrend-megtartó írási sorrend MINDEN félbeszakadási pontban rendezett listát hagy", () => {
    const random = seeded(20261002);
    for (let round = 0; round < 400; round++) {
        const count = 1 + Math.floor(random() * 12);
        // Kiinduló értékek a kulcs szerint rendezve — holtversennyel is (régi adat).
        const starts = Array.from({length: count}, () => Math.floor(random() * 40) - 20).sort((a, b) => a - b);
        const rows = items(starts);
        // Szigorúan növekvő célértékek, a kiindulókkal összevissza keveredve.
        const targets = [...new Set(Array.from({length: count * 3}, () => Math.floor(random() * 60) - 30))]
            .sort((a, b) => a - b).slice(0, count);
        if (targets.length < count) continue;
        const changes = rows.map((row, index) => ({_id: row._id, from: row.order, to: targets[index]}));

        assert.ok(everyPrefixKeepsOrder(rows, orderPreservingSequence(changes)),
            `elrontotta: ${JSON.stringify(changes)}`);
    }
});

test("a változatlan értékű elem nem kerül az írások közé", () => {
    const changes = [{_id: "a", from: 1, to: 1}, {_id: "b", from: 5, to: 2}, {_id: "c", from: 6, to: 9}];

    assert.deepStrictEqual(orderPreservingSequence(changes).map((change) => change._id), ["b", "c"]);
});

// (3) A HELY MEGKERESÉSE ---------------------------------------------------------------

const placeNew = async (Model, placement) => {
    const slot = await resolveSlot(Model, USER, placement);
    return orderForSlot(Model, USER, slot, null, seqReserve());
};

test("„X után”: közvetlenül X mögé — a jobb szomszédot a szerver keresi meg", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: id(1), before: null});

    assert.deepStrictEqual([String(slot.left._id), String(slot.right._id)], [id(1), id(2)]);
    assert.strictEqual(await orderForSlot(Model, USER, slot, null, seqReserve()), GAP + GAP / 2);
});

test("„Y előtt”: közvetlenül Y elé — a bal szomszédot a szerver keresi meg", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: null, before: id(3)});

    assert.deepStrictEqual([String(slot.left._id), String(slot.right._id)], [id(2), id(3)]);
});

test("az első elé és az utolsó mögé: a lista széle ± GAP", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP]));

    assert.strictEqual(await placeNew(Model, {after: null, before: id(1)}), 0);
    assert.strictEqual(await placeNew(Model, {after: id(2), before: null}), 3 * GAP);
});

test("ha mindkét szomszéd adott, az „after” dönt — a „before”-t el sem olvassuk", async () => {
    /* Az elavult nézetben a kettő már nem feltétlenül szomszéd: a szerver a valódi
       szomszédot keresi meg, így holtverseny sem keletkezik. */
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: id(1), before: id(3)});

    assert.strictEqual(String(slot.right._id), id(2), "a valódi jobb szomszéd, nem a kliens elavult hite");
});

test("eltűnt „after” + meglévő „before”: közvetlenül a „before” elé", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: id(99), before: id(3)});

    assert.deepStrictEqual([String(slot.left._id), String(slot.right._id)], [id(2), id(3)]);
});

test("csak eltűnt „after”: a lista VÉGÉRE (a szándék „X után” volt)", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: id(99), before: null});

    assert.deepStrictEqual([String(slot.left._id), slot.right], [id(2), null]);
});

test("csak eltűnt „before”, vagy semmi: a lista ELEJÉRE — üres listában GAP", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP]));
    const stale = await resolveSlot(Model, USER, {after: null, before: id(99)});
    const none = await resolveSlot(Model, USER, {after: null, before: null});

    assert.deepStrictEqual([stale.left, String(stale.right._id)], [null, id(1)]);
    assert.deepStrictEqual([none.left, String(none.right._id)], [null, id(1)]);
    assert.strictEqual(await placeNew(memoryModel(), {after: null, before: null}), GAP);
});

test("IDEGEN horgony olyan, mintha nem létezne — egy más elemének helye nem szivárog", async () => {
    const Model = memoryModel([...items([GAP, 2 * GAP]), ...items([GAP + 7], OTHER, 50)]);

    const slot = await resolveSlot(Model, USER, {after: id(51), before: null});

    assert.deepStrictEqual([String(slot.left._id), slot.right], [id(2), null], "eltűntként kezelve: a végére");
});

test("a szomszéd-keresés MÁS felhasználó elemeit nem látja", async () => {
    // A másik felhasználó eleme épp a két szomszéd közé esne sorszámra.
    const Model = memoryModel([...items([GAP, 2 * GAP]), ...items([GAP + 5], OTHER, 50)]);

    const slot = await resolveSlot(Model, USER, {after: id(1), before: null});

    assert.strictEqual(String(slot.right._id), id(2));
});

test("holtversenyben a nagyobb azonosítójú a következő", async () => {
    const Model = memoryModel(items([GAP, GAP, 2 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: id(1), before: null});

    assert.strictEqual(String(slot.right._id), id(2));
});

test("nagy hézag (sok törlés után): az ablak duplázódik, amíg meg nem találja a szomszédot", async () => {
    const Model = memoryModel(items([GAP, 900 * GAP]));

    const slot = await resolveSlot(Model, USER, {after: id(1), before: null});

    assert.strictEqual(String(slot.right._id), id(2));
});

test("a mozgatott elem kimarad a saját szomszédai közül", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));
    const moving = Model.state[1];

    const slot = await resolveSlot(Model, USER, {after: id(1), before: null}, {...moving, order: -GAP * 9});

    assert.strictEqual(String(slot.right._id), id(3), "a mozgatott (2) nem lehet a saját szomszédja");
});

test("ha az elem MÁR ott áll, a hely változatlan — nincs írás", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));
    const moving = Model.state[1];

    assert.strictEqual((await resolveSlot(Model, USER, {after: id(1), before: id(3)}, moving)).unchanged, true);
    assert.strictEqual((await resolveSlot(Model, USER, {after: null, before: id(3)}, moving)).unchanged, true);
    assert.strictEqual((await resolveSlot(Model, USER, {after: id(3), before: null}, moving)).unchanged, false);
});

test("a közös út NEM rendez az adatbázisban (a FerretDB-n a rendezett lekérdezés drága)", async () => {
    /* Mérve: a `sort + limit` a horgonytól a lista széléig mindent rendez. A rendezett
       lekérdezés csak a ritka utakon (eltűnt horgony, üres lista) megengedett. */
    const Model = memoryModel(items(Array.from({length: 50}, (unused, index) => (index + 1) * GAP)));

    await placeNew(Model, {after: id(10), before: null});
    await placeNew(Model, {after: null, before: id(30)});
    await placeNew(Model, {after: id(50), before: null});

    assert.deepStrictEqual(Model.queries.filter((query) => query.sort), []);
});

test("a lista VÉGÉRE: egy ablak és egy „van-e túl?” kérdés — nem duplázza az ablakot a határig", async () => {
    /* Az utolsó elem mögött nincs szomszéd: a „van-e túl?” kérdés (üres eredménynél
       mérve 5 ms) ezt egy lépésben kimondja. Nélküle az ablak ~37-szer duplázódna a
       ±2^52 határig — helyes eredménnyel, de 50 000 elemnél ~egy másodperc pluszban. */
    const Model = memoryModel(items(Array.from({length: 20}, (unused, index) => (index + 1) * GAP)));

    await resolveSlot(Model, USER, {after: id(20), before: null});

    assert.ok(Model.queries.length <= 3, `${Model.queries.length} lekérdezés a lista végéhez`);
});

test("ha a MOZGATOTT elem áll a szomszéd helyén, egyetlen (széles) ablak elég", async () => {
    /* A mozgatott elem a saját szomszédai közül kimarad — ha épp a horgony mögött áll, egy
       keskeny ablak üresnek látszana, és a drága „van-e túl?” kérdés jönne (mérve: 50 000
       elemnél 82–119 ms). A széles első ablak ugyanannyiba kerül, és átlát rajta. */
    const Model = memoryModel(items([GAP, 2 * GAP, 3 * GAP]));
    const moving = Model.state[1];

    const slot = await resolveSlot(Model, USER, {after: id(1), before: null}, moving);

    assert.strictEqual(slot.unchanged, true);
    assert.strictEqual(Model.queries.length, 1, `${Model.queries.length} lekérdezés`);
});

// AZ ÚJRAOSZTÁS -------------------------------------------------------------------------

test("ha elfogy a hely, egy ablakot újraoszt: a hely a két szomszéd közé esik, a sorrend ép", async () => {
    const Model = memoryModel(items([GAP, GAP + 1, GAP + 2, 5 * GAP]));
    const before = listOf(Model);

    const slot = await resolveSlot(Model, USER, {after: id(2), before: null});
    const order = await orderForSlot(Model, USER, slot, null, seqReserve());

    assert.deepStrictEqual(listOf(Model), before, "az újraosztás a sorrendet nem változtatja");
    assert.ok(orderOf(Model, id(2)) < order && order < orderOf(Model, id(3)), "a hely a két szomszéd közé esik");
});

test("az újraosztás minden átírt elemnek SAJÁT seq-et ad, egyetlen blokkból", async () => {
    /* A szinkron kurzora egyetlen szám (E2EE.md 6.4): két dokumentum seq-je sosem egyezhet. A
       blokk pontosan annyi értéket foglal, ahány elemet átír, és mindegyik pontosan egyet kap. */
    const Model = memoryModel(items([GAP, GAP + 1, GAP + 2, GAP + 3, 5 * GAP]));
    const reserve = seqReserve(100);

    await orderForSlot(Model, USER, await resolveSlot(Model, USER, {after: id(2), before: null}), null, reserve);

    const rewritten = Model.state.filter((item) => item.seq !== undefined);
    assert.strictEqual(reserve.calls.length, 1, "egyetlen foglalás");
    assert.strictEqual(rewritten.length, reserve.calls[0], "annyi seq, ahány átírt elem");
    assert.deepStrictEqual(rewritten.map((item) => item.seq).sort((a, b) => a - b),
        Array.from({length: rewritten.length}, (unused, index) => 100 + index));
});

test("újraosztás nélkül (van hely) nincs seq-foglalás", async () => {
    const Model = memoryModel(items([GAP, 2 * GAP]));
    const reserve = seqReserve();

    await orderForSlot(Model, USER, await resolveSlot(Model, USER, {after: id(1), before: null}), null, reserve);

    assert.deepStrictEqual(reserve.calls, []);
});

test("az újraosztás az ablakon kívüli elemekhez nem nyúl", async () => {
    const far = 1000 * GAP;
    const Model = memoryModel(items([GAP, GAP + 1, far]));

    await orderForSlot(Model, USER, await resolveSlot(Model, USER, {after: id(1), before: null}), null, seqReserve());

    assert.strictEqual(orderOf(Model, id(3)), far);
});

test("FÉLBESZAKADT újraosztás után is rendezett a lista (minden lehetséges ponton)", async () => {
    /* A bulkWrite rendezett: a műveletek sorban futnak, egy hiba után a többi elmarad.
       A sorrend-megtartó írási sorrend miatt bármelyik ponton megállva rendezett marad. */
    const crowded = [GAP, GAP + 1, GAP + 2, GAP + 3, GAP + 4, 2 * GAP];
    for (let failAfter = 0; failAfter <= crowded.length; failAfter++) {
        const Model = memoryModel(items(crowded));
        const expected = listOf(Model);
        Model.failAfter = failAfter;

        await orderForSlot(Model, USER, await resolveSlot(Model, USER, {after: id(3), before: null}), null, seqReserve())
            .catch(() => undefined);

        assert.deepStrictEqual(listOf(Model), expected, `${failAfter} írás után megszakítva`);
    }
});

// (4) VÉLETLEN MŰVELETSOR, TÖMB-MODELLEL ÖSSZEVETVE -----------------------------------

/* A SZÁNDÉK egy sima tömbön, sorszámok nélkül — ugyanaz a szabály, mint a resolveSlot-é. */
function referencePlace(list, itemId, {after, before}) {
    const others = list.filter((current) => current !== itemId);
    let index;
    if (after !== null && others.includes(after)) index = others.indexOf(after) + 1;
    else if (before !== null && others.includes(before)) index = others.indexOf(before);
    else if (after !== null) index = others.length;
    else index = 0;
    others.splice(index, 0, itemId);
    return others;
}

test("hosszú véletlen műveletsor: a lista MINDEN lépés után a szándék szerinti sorrendben áll", async () => {
    const random = seeded(4242);
    const pick = (array) => array[Math.floor(random() * array.length)];
    // A másik felhasználó elemei ugyanabban a sorszám-tartományban — nem keveredhetnek bele.
    const Model = memoryModel(items(Array.from({length: 20}, (unused, index) => (index + 1) * GAP), OTHER, 5000));
    let reference = [];
    const gone = [];
    let next = 1;
    let rebalances = 0;
    const originalBulkWrite = Model.bulkWrite;
    Model.bulkWrite = (operations) => { rebalances++; return originalBulkWrite(operations); };

    for (let step = 0; step < 1500; step++) {
        const roll = random();
        if (roll < 0.30 || reference.length < 2) {
            // Létrehozás a szerkesztő léptetőjével: mindkét szomszéd ismert.
            const position = Math.floor(random() * (reference.length + 1));
            const placement = {after: reference[position - 1] ?? null, before: reference[position] ?? null};
            const newId = id(next++);
            Model.state.push({_id: newId, user: USER, order: await placeNew(Model, placement)});
            reference = referencePlace(reference, newId, placement);
        } else if (roll < 0.45) {
            // Létrehozás UGYANODA (a 2. elem elé) — ez fogyasztja el a helyet, újraosztást kényszerít.
            const placement = {after: reference[0], before: reference[1]};
            const newId = id(next++);
            Model.state.push({_id: newId, user: USER, order: await placeNew(Model, placement)});
            reference = referencePlace(reference, newId, placement);
        } else if (roll < 0.65) {
            // Húzás: csak a célkártya — lefelé „utána", felfelé „elé" (szűrt nézetben is így).
            const moving = pick(reference), target = pick(reference);
            if (moving === target) continue;
            const placement = reference.indexOf(moving) < reference.indexOf(target)
                ? {after: target, before: null} : {after: null, before: target};
            await move(Model, moving, placement);
            reference = referencePlace(reference, moving, placement);
        } else if (roll < 0.80) {
            // A szerkesztő léptetője: mindkét szomszéd, a mozgatott nélküli listából.
            const moving = pick(reference);
            const others = reference.filter((current) => current !== moving);
            const position = Math.floor(random() * (others.length + 1));
            const placement = {after: others[position - 1] ?? null, before: others[position] ?? null};
            await move(Model, moving, placement);
            reference = referencePlace(reference, moving, placement);
        } else if (roll < 0.90) {
            const victim = pick(reference);
            Model.state.splice(Model.state.findIndex((item) => item._id === victim), 1);
            reference = reference.filter((current) => current !== victim);
            gone.push(victim);
        } else if (gone.length > 0) {
            // ELAVULT nézet: egy azóta törölt elemre hivatkozik.
            const moving = pick(reference);
            const placement = random() < 0.5
                ? {after: pick(gone), before: random() < 0.5 ? null : pick(reference.filter((x) => x !== moving)) ?? null}
                : {after: null, before: pick(gone)};
            await move(Model, moving, placement);
            reference = referencePlace(reference, moving, placement);
        }

        assert.deepStrictEqual(listOf(Model, USER), reference, `eltérés a(z) ${step}. lépésben`);
        assert.ok(Model.state.every((item) => isValidOrder(item.order)), `érvénytelen sorszám a(z) ${step}. lépésben`);
    }
    assert.ok(rebalances > 0, "a műveletsornak újraosztást is ki kellett kényszerítenie");
    assert.deepStrictEqual(listOf(Model, OTHER).length, 20, "a másik felhasználó elemei érintetlenek");
});

/* Egy elem áthelyezése úgy, ahogy az írás-segéd teszi (itemWrite.js writeItem): a hely,
   és ha nem változatlan, az új érték — a mozgatott elemet a saját ablakából kihagyva. */
async function move(Model, itemId, placement, reserve = seqReserve()) {
    const moving = Model.state.find((item) => item._id === itemId);
    const slot = await resolveSlot(Model, USER, placement, moving);
    if (slot.unchanged) return;
    moving.order = await orderForSlot(Model, USER, slot, moving._id, reserve);
}
