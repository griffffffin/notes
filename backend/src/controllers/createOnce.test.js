/* AZ IDEMPOTENS LÉTREHOZÁS tesztjei — adatbázis nélkül, egy végrehajtó memóriamodellen
   (test/memoryModel.js), a léptetéseket és az írásokat EGY lépés-listába jegyezve.

   Amit itt számon kérünk, az a LÉPÉSEK SORRENDJE és az ütközés kétágú kezelése:
   tranzakció nincs (mérve: a FerretDB v2 `commitTransaction` parancsot sem ismer), tehát
   az egyedi `_id`-index az EGYETLEN atomi kapunk arra, hogy egy megismételt kérés ne
   hozzon létre másodpéldányt — az előzetes kérdés csak arra jó, hogy az ismétlés
   SEMMIT ne írjon. Ha a sorrend megfordul, a hiba néma: minden zöld marad, csak épp
   duplikálódnak az elemek, vagy egy ismétlés újraosztást és mentést indít. */
const test = require("node:test");
const assert = require("node:assert");
const {memoryModel, listOf, stubTombstones} = require("../test/memoryModel");
const {userCounterStub} = require("../test/userCounterStub");
const {GAP} = require("../ordering");

/* A változás-számláló (changes.js) a felhasználó dokumentumán él: a Users modellt egy
   pótlékra cseréljük, ami a léptetést ugyanabba a lépés-listába jegyzi, mint a modell
   az írásait — így a léptetések helye is a vizsgált sorrend része. */
const steps = [];
const counter = userCounterStub({onBump: () => steps.push("léptetés")});
// A feltámadás-őr a sírköveket kérdezi (src/deletions.js) — memóriában.
stubTombstones();
const userModelPath = require.resolve("../models/users");
require.cache[userModelPath] = {
    id: userModelPath, filename: userModelPath, loaded: true,
    exports: counter,
};
const {createOnce} = require("./createOnce");

const USER = "user-1";
const OTHER_USER = "user-2";
const id = (number) => number.toString(16).padStart(24, "0");
const NEW_ID = id(99);

const duplicateKeyError = () => Object.assign(new Error("E11000 duplicate key"), {code: 11000});

/* A memóriamodell, a saját írásait (beszúrás, újraosztás) a lépések közé jegyezve. */
function trackedModel(documents = []) {
    const Model = memoryModel(documents, {exportName: "to-dos"});
    const save = Model.prototype.save;
    Model.prototype.save = function () { steps.push("beszúrás"); return save.call(this); };
    const bulkWrite = Model.bulkWrite;
    Model.bulkWrite = (operations) => { steps.push("újraosztás"); return bulkWrite(operations); };
    return Model;
}

const create = (Model, placement = {after: null, before: null}) => createOnce({
    Model, userId: USER, placement,
    document: {_id: NEW_ID, user: USER, title: "Új"},
});

test.beforeEach(() => { steps.length = 0; });

test("új elem: a kért helyre kerül, a beszúrás a számláló két léptetése között", async () => {
    const Model = trackedModel([{_id: id(1), user: USER, order: GAP}, {_id: id(2), user: USER, order: 2 * GAP}]);

    const created = await create(Model, {after: id(1), before: id(2)});

    assert.strictEqual(created, true);
    assert.deepStrictEqual(listOf(Model, USER), [id(1), NEW_ID, id(2)]);
    assert.deepStrictEqual(steps, ["léptetés", "beszúrás", "léptetés"]);
});

test("az új elem a számláló ELSŐ léptetésének értékét kapja változás-jelként (seq)", async () => {
    /* A létrehozás is írás, amit a szinkronnak ki kell adnia (E2EE.md 6.4): seq nélkül az elem
       a szinkron számára láthatatlan volna. */
    const Model = trackedModel([]);
    const before = counter.counters.get(USER)?.["to-dos"] ?? 0;

    await create(Model);

    assert.strictEqual(Model.state.find((item) => item._id === NEW_ID).seq, before + 1);
});

test("ha nincs hely, az ÚJRAOSZTÁS is a számláló zárójelén BELÜL fut", async () => {
    /* Az újraosztás más elemeket ír — az is változás, amiről a mentésnek tudnia kell —, és
       előtte a saját seq-blokkját is lefoglalja (a második léptetés): minden átírt elemnek
       saját változás-jel jár. */
    const Model = trackedModel([{_id: id(1), user: USER, order: GAP}, {_id: id(2), user: USER, order: GAP + 1}]);

    await create(Model, {after: id(1), before: id(2)});

    assert.deepStrictEqual(steps, ["léptetés", "léptetés", "újraosztás", "beszúrás", "léptetés"]);
    assert.deepStrictEqual(listOf(Model, USER), [id(1), NEW_ID, id(2)]);
});

test("a MEGISMÉTELT kérés nem hoz létre újat — és SEMMIT nem ír (se hely, se számláló)", async () => {
    /* A válasz veszett el, a létrehozás megtörtént. Az ismétlésnek nincs dolga: egy
       újraosztás vagy egy léptetés fölösleges mentést és írást okozna. */
    const Model = trackedModel([{_id: NEW_ID, user: USER, order: GAP}]);

    const created = await create(Model);

    assert.strictEqual(created, false, "nem MOST jött létre");
    assert.deepStrictEqual(steps, []);
    assert.deepStrictEqual(listOf(Model, USER), [NEW_ID]);
});

test("IDEGEN elemmel ütköző azonosító NEM számít sikernek — és nem árulja el, hogy létezik", async () => {
    /* Az azonosítót a kliens adja, tehát kitalálhat olyat is, ami már valaki másé. A
       hívó általános szerverhibát kap; a napló megkapja az esetet. */
    const Model = trackedModel([{_id: NEW_ID, user: OTHER_USER, order: GAP}]);

    await assert.rejects(create(Model), (error) => error.code === 11000);
    assert.deepStrictEqual(listOf(Model, OTHER_USER), [NEW_ID], "az idegen elem érintetlen");
});

test("az előzetes kérdés ÓTA létrejött SAJÁT elem (verseny): siker, nem hiba", async () => {
    /* Tranzakció nincs: az előzetes kérdés és a beszúrás között a sajátunk is
       létrejöhetett. Ilyenkor az egyedi index fog meg, és a döntés ugyanaz, mint fent. */
    const Model = trackedModel();
    const findById = Model.findById;
    let calls = 0;
    Model.findById = async (itemId) => (++calls === 1 ? null : findById(itemId));
    Model.prototype.save = function () {
        Model.state.push({_id: NEW_ID, user: USER, order: GAP});
        return Promise.reject(duplicateKeyError());
    };

    assert.strictEqual(await create(Model), false);
});

test("NEM duplikált hibát változatlanul továbbenged", async () => {
    const Model = trackedModel();
    Model.prototype.save = () => Promise.reject(Object.assign(new Error("hálózat"), {code: 42}));

    await assert.rejects(create(Model), (error) => error.code === 42);
});
