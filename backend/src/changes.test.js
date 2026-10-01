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
/* Az updateOne viselkedése tesztenként állítható: sorban kapott eredmények (egy
   hiba vagy egy {matchedCount}) — ha elfogynak, sikeres léptetés. */
let bumpResults = [];
const userModelPath = require.resolve("./models/users");
require.cache[userModelPath] = {
    id: userModelPath, filename: userModelPath, loaded: true,
    exports: {
        updateOne: (filter, update) => {
            steps.push({bump: update.$inc, user: filter._id});
            const next = bumpResults.shift() ?? {matchedCount: 1};
            return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
        },
    },
};
const {countChanges, sectionKey} = require("./changes");

const USER = "507f1f77bcf86cd799439011";
const Quotes = {exportName: "quotes", modelName: "Quotes"};

/* A naplót elkapjuk: az utólagos léptetés hibája oda megy, és a teszt azt is
   állítja, hogy tényleg odament (nem nyelődött el némán). */
const capturedErrors = [];
const originalConsoleError = console.error;
test.beforeEach(() => {
    steps.length = 0;
    bumpResults = [];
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
    // Az updateOne a nem létező dokumentumra hiba nélkül, SEMMIT nem csinál.
    bumpResults = [{matchedCount: 0}];

    await assert.rejects(countChanges(Quotes, USER, work()), /nem talált felhasználót/);

    assert.strictEqual(steps.includes("írás"), false);
});

test("ha az ÍRÁS bukik, az utólagos léptetés akkor is lefut, és az EREDETI hiba megy tovább", async () => {
    /* Egy többlépéses írás félúton is elbukhat (az eltolás megtörtént, a többi nem),
       tehát a léptetés jár. A második léptetés hibája pedig nem takarhatja el azt,
       ami a bajt okozta. */
    bumpResults = [{matchedCount: 1}, new Error("a léptetés is elszállt")];
    const failing = () => { steps.push("írás"); return Promise.reject(new Error("az igazi ok")); };

    await assert.rejects(countChanges(Quotes, USER, failing), {message: "az igazi ok"});

    assert.deepStrictEqual(steps, [
        {bump: {"changes.quotes": 1}, user: USER}, "írás", {bump: {"changes.quotes": 1}, user: USER},
    ]);
});

test("ha a SIKERES írás utáni léptetés bukik: az eredmény a hívóé, a hiba a naplóba megy", async () => {
    /* Az írás megtörtént, a nyomát az előzetes léptetés már rögzítette. Egy
       hibaválasz a klienst újrapróbálásra bírná — egy törlésnél a már törölt elemre. */
    bumpResults = [{matchedCount: 1}, new Error("a második léptetés elszállt")];

    const result = await countChanges(Quotes, USER, work("megvan"));

    assert.strictEqual(result, "megvan");
    assert.strictEqual(capturedErrors.length, 1, "a hiba a naplóba került");
    assert.match(capturedErrors[0], /utólagos léptetés/);
});
