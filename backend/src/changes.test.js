/* A VÁLTOZÁS-SZÁMLÁLÓ tesztjei — adatbázis nélkül, a Users modellt egy lépéseket
   rögzítő pótlékra cserélve.

   Amit itt számon kérünk, az a protokoll: léptetés → írás → léptetés, és a három
   hibaág, amelyek mindegyike NÉMÁN rontana. Az ELSŐ léptetés nélkül egy sikeres
   írás, aminek a második léptetése elbukik, nyom nélkül maradna; a MÁSODIK nélkül
   egy épp a mentés közben célba érő írás maradna ki a következő mentésből is (az
   indoklás a changes.js elején). */
const test = require("node:test");
const assert = require("node:assert");

const steps = [];
/* A léptetés (findOneAndUpdate) viselkedése tesztenként állítható: sorban kapott eredmények —
   egy hiba, egy `null` (nem talált felhasználót), vagy egy kész dokumentum. Ha elfogynak,
   sikeres léptetés: a pótlék számol, és a felhasználó új állapotát adja vissza, ahogy a valódi
   parancs `{new: true}` mellett. */
let bumpResults = [];
let counter = 0;
const userModelPath = require.resolve("./models/users");
require.cache[userModelPath] = {
    id: userModelPath, filename: userModelPath, loaded: true,
    exports: {
        findOneAndUpdate: (filter, update) => {
            steps.push({bump: update.$inc, user: filter._id});
            const next = bumpResults.shift();
            if (next instanceof Error) return Promise.reject(next);
            if (next !== undefined) return Promise.resolve(next);
            const [path, amount] = Object.entries(update.$inc)[0];
            counter += amount;
            return Promise.resolve({_id: filter._id, changes: {[path.slice("changes.".length)]: counter}});
        },
    },
};
const {countChanges, sectionKey} = require("./changes");
const {isValidSeq} = require("./seq");

const USER = "507f1f77bcf86cd799439011";
const Quotes = {exportName: "quotes", modelName: "Quotes"};

/* A naplót elkapjuk: az utólagos léptetés hibája oda megy, és a teszt azt is
   állítja, hogy tényleg odament (nem nyelődött el némán). */
const capturedErrors = [];
const originalConsoleError = console.error;
test.beforeEach(() => {
    steps.length = 0;
    bumpResults = [];
    counter = 0;
    capturedErrors.length = 0;
    console.error = (...args) => capturedErrors.push(args.join(" "));
});
test.afterEach(() => { console.error = originalConsoleError; });

const work = (result = "kész") => () => { steps.push("írás"); return Promise.resolve(result); };

test("az írás ELŐTT és UTÁN is léptet, a szekció kulcsán, a tulajdonosra szűrve", async () => {
    const result = await countChanges(Quotes, USER, work());

    assert.strictEqual(result, "kész", "az írás eredménye a hívóé");
    assert.deepStrictEqual(steps, [
        {bump: {"changes.quotes": 1}, user: USER}, "írás", {bump: {"changes.quotes": 1}, user: USER},
    ]);
});

test("a kulcs a modell nyilatkozata a mentésnek (exportName) — a mentés ugyanott keresi", () => {
    assert.strictEqual(sectionKey({exportName: "to-dos"}), "to-dos");
});

test("nem-szekció modell (exportName null vagy hiányzik): hiba, és az írás el sem indul", async () => {
    for (const Model of [{exportName: null, modelName: "Users"}, {modelName: "Névtelen"}, {exportName: " "}]) {
        steps.length = 0;
        await assert.rejects(countChanges(Model, USER, work()), /nem szekció/);
        assert.deepStrictEqual(steps, [], "se léptetés, se írás");
    }
});

test("ha az ELŐZETES léptetés bukik, az írás el sem indul", async () => {
    /* Inkább maradjon el a mentés egy meg sem történt írásról, mint hogy egy írás
       nyom nélkül történjen meg. */
    bumpResults = [new Error("adatbázis")];

    await assert.rejects(countChanges(Quotes, USER, work()), {message: "adatbázis"});

    assert.deepStrictEqual(steps, [{bump: {"changes.quotes": 1}, user: USER}]);
});

test("ha a léptetés NEM TALÁL felhasználót, az HIBA (nem néma kimaradás), és nincs írás", async () => {
    // A findOneAndUpdate a nem létező dokumentumra hiba nélkül, SEMMIT nem csinál: null-t ad.
    bumpResults = [null];

    await assert.rejects(countChanges(Quotes, USER, work()), /nem talált felhasználót/);

    assert.strictEqual(steps.includes("írás"), false);
});

test("ha az ÍRÁS bukik, az utólagos léptetés akkor is lefut, és az EREDETI hiba megy tovább", async () => {
    /* Egy többlépéses írás félúton is elbukhat (az eltolás megtörtént, a többi nem),
       tehát a léptetés jár. A második léptetés hibája pedig nem takarhatja el azt,
       ami a bajt okozta. */
    bumpResults = [{_id: USER, changes: {quotes: 1}}, new Error("a léptetés is elszállt")];
    const failing = () => { steps.push("írás"); return Promise.reject(new Error("az igazi ok")); };

    await assert.rejects(countChanges(Quotes, USER, failing), {message: "az igazi ok"});

    assert.deepStrictEqual(steps, [
        {bump: {"changes.quotes": 1}, user: USER}, "írás", {bump: {"changes.quotes": 1}, user: USER},
    ]);
});

test("ha a SIKERES írás utáni léptetés bukik: az eredmény a hívóé, a hiba a naplóba megy", async () => {
    /* Az írás megtörtént, a nyomát az előzetes léptetés már rögzítette. Egy
       hibaválasz a klienst újrapróbálásra bírná — egy törlésnél a már törölt elemre. */
    bumpResults = [{_id: USER, changes: {quotes: 1}}, new Error("a második léptetés elszállt")];

    const result = await countChanges(Quotes, USER, work("megvan"));

    assert.strictEqual(result, "megvan");
    assert.strictEqual(capturedErrors.length, 1, "a hiba a naplóba került");
    assert.match(capturedErrors[0], /utólagos léptetés/);
});

/* A VÁLTOZÁS-JEL: az írás az ELSŐ léptetés értékét kapja seq-ként (ez kerül a dokumentumra),
   a reserve pedig egy blokkot foglal a több dokumentumot érintő íráshoz (újraosztás). */
test("az írás az ELSŐ léptetés értékét kapja seq-ként", async () => {
    counter = 41;
    let received;
    await countChanges(Quotes, USER, async ({seq}) => { received = seq; });

    assert.strictEqual(received, 42);
});

test("a reserve egy BLOKKOT foglal egyetlen léptetéssel, és a blokk első értékét adja", async () => {
    let block;
    await countChanges(Quotes, USER, async ({reserve}) => { block = await reserve(5); });

    // 1 (az írás seq-je), utána a blokk: 2..6, a második léptetés 7.
    assert.strictEqual(block, 2);
    assert.deepStrictEqual(steps.map((step) => step.bump?.["changes.quotes"]), [1, 5, 1]);
});

test("a reserve csak pozitív egész darabot fogad el (a hívói hiba hangos)", async () => {
    for (const count of [0, -1, 2.5, NaN, "3"]) {
        await assert.rejects(countChanges(Quotes, USER, async ({reserve}) => reserve(count)), /Érvénytelen seq-foglalás/,
            String(count));
    }
});

test("érvénytelen számláló-érték (nem pozitív egész) HIBA — nem kerülhet seq-ként dokumentumra", async () => {
    for (const value of [undefined, "7", 0, 2.5]) {
        steps.length = 0;
        bumpResults = [{_id: USER, changes: {quotes: value}}];
        await assert.rejects(countChanges(Quotes, USER, work()), /értéke érvénytelen/, String(value));
        assert.strictEqual(steps.includes("írás"), false, "az írás el sem indul");
    }
});

test("az isValidSeq: pozitív biztonságos egész", () => {
    for (const value of [1, 2, Number.MAX_SAFE_INTEGER]) assert.strictEqual(isValidSeq(value), true, String(value));
    for (const value of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "1", null, undefined, NaN])
        assert.strictEqual(isValidSeq(value), false, String(value));
});
