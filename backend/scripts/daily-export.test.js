/* A NAPI MENTÉS DÖNTÉSE a teljes útján - adatbázis nélkül, ideiglenes könyvtárba.

   A kérdés mindig ugyanaz: kap-e egy szekció új fájlt? A válasz a felhasználók
   változás-számlálóján áll (src/changes.js), a legutóbb mentett értéket pedig az
   állapotfájl őrzi (exportState.js). Itt a runExport-ot hívjuk - ugyanazt, amit az
   éjféli futás -, kitalált modellekkel, és a FÁJLOKAT nézzük: mi született, mi nem.

   A FŐ ÚT a fájl végén áll: a VALÓDI törlés-végpont (Quotes/delete.js) lépteti a
   számlálót, és a következő mentés emiatt fut le - a lista UTOLSÓ elemének törlésére
   is, amit a régi, időbélyeg-alapú döntés nem látott (semmit nem tolt el). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const request = require("supertest");
const {sessionCookieFor} = require("../src/test/authStub");

process.env.JWT_SECRET = "teszt-titok-csak-a-teszthez";

const A = "507f1f77bcf86cd799439011";
const B = "507f1f77bcf86cd799439012";
const LABEL = new Date(2026, 9, 1);   // 2026-10-01, helyi idő
const fileFor = (section) => `${section}-2026-10-01.json`;

/* A felhasználók memóriában: a számlálójukat a findOneAndUpdate lépteti (ahogy a
   changes.js teszi - {new: true}-val, az új állapotot visszaadva), a mentés a find-dal
   olvassa, az auth a findById-dal. A teszt saját léptetése (bumpOf) ugyanezt hívja. */
const people = new Map();
const Users = {
    find: (filter) => ({
        lean: async () => [...people.values()]
            .filter((user) => !filter._id || user._id === filter._id)
            .map((user) => structuredClone(user)),
    }),
    findById: (id) => {
        const user = people.get(String(id)) ?? null;
        const result = Promise.resolve(user && structuredClone(user));
        result.lean = () => Promise.resolve(user && structuredClone(user));
        return result;
    },
    findOneAndUpdate: async (filter, update) => {
        const user = people.get(String(filter._id));
        if (!user) return null;
        for (const [field, amount] of Object.entries(update.$inc)) {
            const key = field.replace(/^changes\./, "");
            user.changes = {...user.changes, [key]: (user.changes?.[key] ?? 0) + amount};
        }
        return {_id: user._id, changes: {...user.changes}};
    },
};
const bumpOf = (user, section) => Users.findOneAndUpdate({_id: user}, {$inc: {["changes." + section]: 1}});

const userModelPath = require.resolve("../src/models/users");
require.cache[userModelPath] = {id: userModelPath, filename: userModelPath, loaded: true, exports: Users};
// A törlés sírkövet is ír (src/deletions.js) - memóriában, mielőtt a router betöltődne.
require("../src/test/memoryModel").stubTombstones();

/* Egy szekció modellje: elemek memóriában; a mentés `find(scope).sort().lean()`-nel
   olvas. A `duringDump` horog a lementés KÖZBEN fut - egy éppen célba érő írást mintáz. */
function sectionModel(exportName, items) {
    const model = {
        exportName,
        items,
        duringDump: null,
        failDump: false,
        find: (scope) => ({
            sort: () => ({
                lean: async () => {
                    if (model.failDump) throw new Error("adatbázis");
                    if (model.duringDump) await model.duringDump();
                    return model.items.filter((item) => !scope.user || item.user === scope.user);
                },
            }),
        }),
    };
    return model;
}

const {runExport, LAST_SUCCESS_FILE} = require("./daily-export");

const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "daily-export-"));
const jsonFiles = (directory) => fs.readdirSync(directory).filter((name) => name.endsWith(".json")).sort();

/* Minden teszt tiszta lappal: két felhasználó, két szekció, egy-egy elemmel. A
   konzol-kimenetet elnyeljük (a futás naplóz), hogy a teszt kimenete olvasható maradjon. */
let quotes, todos, sections;
const quiet = {log: console.log, error: console.error};
test.beforeEach(() => {
    people.clear();
    people.set(A, {_id: A, name: "a", tokenVersion: 0, changes: {quotes: 2, "to-dos": 5}});
    people.set(B, {_id: B, name: "b", tokenVersion: 0});
    quotes = sectionModel("quotes", [{_id: "q1", user: A, ciphertext: "e2ee1.iv.ct", order: 1}]);
    todos = sectionModel("to-dos", [{_id: "t1", user: A, title: "Lista", order: 1}]);
    sections = [{name: "quotes", model: quotes}, {name: "to-dos", model: todos}];
    console.log = () => undefined;
    console.error = () => undefined;
});
test.afterEach(() => { console.log = quiet.log; console.error = quiet.error; });

const run = (directory, exportUserId = A, discoveryErrors = []) =>
    runExport({sections, discoveryErrors, Users, exportDir: directory, exportUserId, labelDate: LABEL});

test("első futás (nincs állapot): minden szekció új fájlt kap", async () => {
    const directory = freshDir();

    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), [fileFor("quotes"), fileFor("to-dos")]);
});

test("változatlan számlálóval a következő futás NEM ír új fájlt", async () => {
    const directory = freshDir();
    await run(directory);
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));

    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), []);
});

test("csak a MOZDULT szekció kap új fájlt", async () => {
    const directory = freshDir();
    await run(directory);
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));

    await bumpOf(A, "to-dos");
    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), [fileFor("to-dos")]);
});

test("a számláló a lementés ELŐTT olvasódik: a lementés közben célba érő írást a KÖVETKEZŐ futás viszi", async () => {
    /* Az írás utáni léptetés (changes.js) épp a lementés közben fut le. Ha a mentés a
       lementés UTÁN olvasná a számlálót, ezt a léptetést „lenyelné", és egy olyan
       pillanatképet rögzítene, amiből az írás esetleg kimaradt. */
    const directory = freshDir();
    quotes.duringDump = async () => { quotes.duringDump = null; await bumpOf(A, "quotes"); };
    await run(directory);
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));

    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), [fileFor("quotes")]);
});

test("ha egy szekció lementése elszáll, az állapot NEM rögzíti - a következő futás pótolja", async () => {
    const directory = freshDir();
    todos.failDump = true;

    await assert.rejects(run(directory), {message: "adatbázis"});
    assert.deepStrictEqual(jsonFiles(directory), [fileFor("quotes")], "ami előtte sikerült, megvan");
    assert.ok(!fs.existsSync(path.join(directory, LAST_SUCCESS_FILE)), "az elszállt futás nem jelez sikert");

    todos.failDump = false;
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));
    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), [fileFor("to-dos")], "csak az elszállt szekció fut újra");
});

test("a szűkítés a DÖNTÉSBEN is érvényes: egy MÁSIK fiók írása nem indít mentést", async () => {
    const directory = freshDir();
    await run(directory);
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));

    await bumpOf(B, "quotes");
    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), []);
});

test("sérült állapotfájl: minden szekció új fájlt kap (a biztonságos irány)", async () => {
    const directory = freshDir();
    await run(directory);
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));
    fs.writeFileSync(path.join(directory, ".export-state"), "nem JSON {");

    await run(directory);

    assert.deepStrictEqual(jsonFiles(directory), [fileFor("quotes"), fileFor("to-dos")]);
});

/* A FŐ ÚT: a valódi törlés-végpont → számláló → mentés. A modell a végpont minden
   lépését kiszolgálja (tulajdon-ellenőrzés, törlés), és a mentés is ebből olvas -
   tehát az is látszik, hogy a fájlban már NINCS benne a törölt elem.

   A ritka sorszámozás óta a törlés SENKIT nem tol el: az `updateMany` itt HIBÁT dob,
   ha bárki hívná. Épp ezért nem maradhat semmi nyoma a törlésnek az elemeken - a
   mentés egyedül a számlálóból tudhat róla. */
function quotesEndpointModel(items) {
    const model = sectionModel("quotes", items);
    model.findById = async (id) => model.items.find((item) => item._id === String(id)) ?? null;
    model.deleteOne = async (filter) => {
        model.items = model.items.filter((item) => !(item._id === String(filter._id) && item.user === filter.user));
    };
    model.updateMany = async () => { throw new Error("a törlés nem tolhat el senkit"); };
    return model;
}

test("a TÖRLÉS - a lista utolsó eleméé és egy középsőé is - új mentést indít", async () => {
    /* A régi, időbélyeg-alapú döntés az utolsó elem törlését nem látta (az senkit nem
       tolt el); a ritka sorszámozással egyik törlés sem tol el senkit. */
    const [FIRST, MIDDLE, LAST] = ["507f1f77bcf86cd7994390a1", "507f1f77bcf86cd7994390a2", "507f1f77bcf86cd7994390a3"];
    const items = [FIRST, MIDDLE, LAST].map((_id, index) => ({_id, user: A, ciphertext: "e2ee1.iv.ct", order: (index + 1) * 65536}));
    const model = quotesEndpointModel(items);
    sections = [{name: "quotes", model}];
    const quotesPath = require.resolve("../src/models/quotes");
    require.cache[quotesPath] = {id: quotesPath, filename: quotesPath, loaded: true, exports: model};
    const app = express();
    app.use(express.json());
    app.use(require("../src/middleware/auth"));
    app.use("/delete", require("../src/middleware/requireOwnership")(model), require("../src/controllers/Quotes/delete"));
    const directory = freshDir();
    await run(directory);

    for (const [victim, remaining] of [[LAST, [FIRST, MIDDLE]], [MIDDLE, [FIRST]]]) {
        fs.unlinkSync(path.join(directory, fileFor("quotes")));
        const response = await request(app).post("/delete").set("Cookie", sessionCookieFor(A)).send({id: victim});
        assert.strictEqual(response.status, 200);

        await run(directory);

        assert.deepStrictEqual(jsonFiles(directory), [fileFor("quotes")], "a törlés után a mentés lefutott");
        const saved = JSON.parse(fs.readFileSync(path.join(directory, fileFor("quotes")), "utf8"));
        assert.deepStrictEqual(saved.map((item) => item._id), remaining, "a mentésben már nincs benne a törölt elem");
    }
});

/* A NAPI MENTÉS CSAK A TULAJDONOSÉ (2026-11-05). A mentés titkosítatlanul hagyja el a szervert,
   tehát egy hiányzó vagy elírt EXPORT_USER_ID nem eshet vissza „mindenki"-re (régen ez volt a
   viselkedés): a futás hangosan leáll, és semmit nem ír. */
test("tulajdonos nélkül (vagy rossz alakú azonosítóval) a mentés semmit nem ír, és hibával áll le", async () => {
    for (const owner of [null, undefined, "", "nem-objectid", A.toUpperCase(), A + "0"]) {
        const directory = freshDir();
        // Közvetlenül, nem a `run` segéddel: annak alapértelmezett paramétere az `undefined`-ot A-ra cserélné.
        await assert.rejects(runExport({sections, discoveryErrors: [], Users, exportDir: directory, exportUserId: owner, labelDate: LABEL}),
            /tulajdonos fiókja kell/);
        assert.deepStrictEqual(fs.readdirSync(directory), [], `semmi nem íródott (${String(owner)})`);
    }
});

test("a parancssori futás EXPORT_USER_ID nélkül az adatbázis ELŐTT leáll, és nem ír semmit", () => {
    const {spawnSync} = require("node:child_process");
    for (const owner of [undefined, "abc"]) {
        const directory = freshDir();
        const env = {...process.env, EXPORT_DIR: directory, DATABASE: "mongodb://127.0.0.1:1/nincs-ilyen"};
        delete env.EXPORT_USER_ID;
        if (owner !== undefined) env.EXPORT_USER_ID = owner;
        const result = spawnSync(process.execPath, [path.join(__dirname, "daily-export.js")], {env, encoding: "utf8", timeout: 20000});
        assert.strictEqual(result.status, 1, `kilépési kód (${String(owner)}): ${result.stderr}`);
        assert.match(result.stderr, /EXPORT_USER_ID/);
        assert.deepStrictEqual(fs.readdirSync(directory), []);
    }
});

/* A SIKERES FUTÁS JELE (2026-11-05). A napi mentés csak változáskor ír fájlt, ezért a frissességet
   a jel mutatja, nem a fájlok kora (a fájl-kor változás nélküli hetek után téves riasztást adott). A
   jel CSAK a teljes, hibátlan futás végén frissül. */
const markerOf = (directory) => path.join(directory, LAST_SUCCESS_FILE);

test("a sikeres futás változás nélkül is kiírja a sikeres-futás jelét, a futás idejével", async () => {
    const directory = freshDir();
    await run(directory);
    fs.unlinkSync(markerOf(directory));
    for (const name of jsonFiles(directory)) fs.unlinkSync(path.join(directory, name));

    const before = Date.now();
    await run(directory);   // a legutóbbi mentés óta semmi nem változott

    assert.deepStrictEqual(jsonFiles(directory), [], "változás nélkül nincs új mentés-fájl");
    const stamp = Date.parse(fs.readFileSync(markerOf(directory), "utf8").trim());
    assert.ok(stamp >= before - 1000 && stamp <= Date.now() + 1000, "a jel a mostani futás ideje");
});

test("hibás szekció-nyilatkozatnál a többi szekció mentődik, de a sikeres-futás jele NEM frissül", async () => {
    const directory = freshDir();
    await run(directory, A, ["a(z) valami.js modell nem nyilatkozott"]);
    assert.deepStrictEqual(jsonFiles(directory), [fileFor("quotes"), fileFor("to-dos")], "a nyilatkozó szekciók mentve");
    assert.ok(!fs.existsSync(markerOf(directory)), "a hiányos mentés nem jelez sikert");
});

test("a tulajdonos fiókja nincs az adatbázisban: hiba, és semmi nem íródik", async () => {
    const directory = freshDir();
    await assert.rejects(run(directory, "507f1f77bcf86cd799439099"), /nincs az adatbázisban/);
    assert.deepStrictEqual(fs.readdirSync(directory), []);
});

test("a discoveryErrors kötelező: nélküle a futás el sem indul, tehát nem jelezhet sikert", async () => {
    const directory = freshDir();
    await assert.rejects(runExport({sections, Users, exportDir: directory, exportUserId: A, labelDate: LABEL}), TypeError);
    assert.deepStrictEqual(fs.readdirSync(directory), []);
});
