/* A SZÁMLÁLÓK VÍZJELÉNEK tesztjei (counterWatermark.js) - valódi ideiglenes könyvtárral.

   A vízjel a DB-n KÍVÜL jegyzi a valaha látott legnagyobb számláló-értékeket, és ha egy
   számláló alájuk esik (egy adatbázis-visszaállítás jele), a szekció szinkron-generációját
   forgatja. A tesztek a „restartot" két példánnyal utánozzák: az első ír, a második ugyanabból a
   könyvtárból tölt be. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {createWatermark, flushOnShutdown, FILE} = require("./counterWatermark");
const {fileTempDirs} = require("./test/tempDirs");

const freshDir = fileTempDirs("watermark-");

function setup({seed} = {}) {
    const stateDir = freshDir();
    if (seed !== undefined) fs.writeFileSync(path.join(stateDir, FILE), typeof seed === "string" ? seed : JSON.stringify(seed));
    const rotations = [];
    const lines = {info: [], problem: []};
    const make = () => createWatermark({
        stateDir, delayMs: 5,
        rotate: async (user, section) => { rotations.push(`${user}/${section}`); },
        log: {info: (line) => lines.info.push(line), problem: (line) => lines.problem.push(line)},
    });
    return {stateDir, rotations, lines, make};
}
const seeded = (users) => ({version: 1, users});

test("könyvtár nélkül CSENDBEN kikapcsol (extra réteg): semmit nem forgat, semmit nem ír", async () => {
    const watermark = createWatermark({stateDir: null, rotate: async () => { throw new Error("nem hívható"); }, log: {}});
    assert.strictEqual(watermark.enabled, false);
    assert.strictEqual(await watermark.observe("u1", "quotes", 1, {written: true}), undefined);
});

test("HIÁNYZÓ fájl (ismeretlen múlt): minden felhasználó-szekció az ELSŐ megfigyelésekor egyszer forog - utána nem", async () => {
    const {rotations, lines, make} = setup();
    const watermark = make();

    await watermark.observe("u1", "quotes", 5, {written: true});
    await watermark.observe("u1", "quotes", 6, {written: true});
    await watermark.observe("u1", "to-dos", 1, {written: true});
    await watermark.observe("u2", "quotes", 3, {written: false});

    assert.deepStrictEqual(rotations, ["u1/quotes", "u1/to-dos", "u2/quotes"]);
    assert.strictEqual(lines.info.length, 1, "egy sor a hiányzó fájlról, betöltéskor");
});

test("ismert múlt: az írás utáni értéknek SZIGORÚAN nagyobbnak kell lennie - az egyenlő is visszaesés", async () => {
    const {rotations, lines, make} = setup({seed: seeded({u1: {quotes: 100}})});
    const watermark = make();

    assert.strictEqual(await watermark.observe("u1", "quotes", 101, {written: true}), false);
    assert.deepStrictEqual(rotations, []);
    assert.strictEqual(await watermark.observe("u1", "quotes", 101, {written: true}), true, "egyenlő érték írás után");
    assert.deepStrictEqual(rotations, ["u1/quotes"]);
    assert.strictEqual(lines.problem.length, 1, "a visszaesés a hibakövetőbe megy");
});

test("ismert múlt: OLVASÁSNÁL az egyenlő érték rendben van, a kisebb visszaesés", async () => {
    const {rotations, make} = setup({seed: seeded({u1: {quotes: 100}})});
    const watermark = make();

    assert.strictEqual(await watermark.observe("u1", "quotes", 100, {written: false}), false);
    assert.strictEqual(await watermark.observe("u1", "quotes", 99, {written: false}), true);
    assert.deepStrictEqual(rotations, ["u1/quotes"]);
});

test("visszaesés UTÁN a jel az új értékre áll: a következő lépések NEM forgatnak újra", async () => {
    /* Különben amíg a számláló túl nem nő a régi maximumon, minden lépés újra forgatna - és a
       kliensek minden szinkronnál teljes újraszinkront kapnának. */
    const {rotations, make} = setup({seed: seeded({u1: {quotes: 1000}})});
    const watermark = make();

    await watermark.observe("u1", "quotes", 900, {written: true});
    await watermark.observe("u1", "quotes", 901, {written: true});
    await watermark.observe("u1", "quotes", 901, {written: false});

    assert.deepStrictEqual(rotations, ["u1/quotes"]);
});

test("RESTART: amit az előző példány látott és kiírt, azt a következő betölti - és a visszaesést felismeri", async () => {
    const {stateDir, rotations, make} = setup({seed: seeded({})});
    const first = make();
    await first.observe("u1", "quotes", 500, {written: true});
    first.flushSync();

    // Az adatbázist visszaállították: a számláló 400-ról lép tovább.
    const second = make();
    await second.observe("u1", "quotes", 401, {written: true});

    assert.deepStrictEqual(rotations, ["u1/quotes"]);
    const stat = fs.statSync(path.join(stateDir, FILE));
    assert.strictEqual(stat.mode & 0o777, 0o600, "csak a szolgáltatás olvashatja");
});

test("a kötegelt írás magától is lemezre kerül (leállás nélkül is)", async () => {
    const {stateDir, make} = setup({seed: seeded({})});
    const watermark = make();
    await watermark.observe("u1", "quotes", 7, {written: true});

    await new Promise((resolve) => setTimeout(resolve, 50));

    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(stateDir, FILE), "utf8")), {version: 1, users: {u1: {quotes: 7}}});
});

test("SÉRÜLT fájl (rossz JSON vagy rossz alak): ismeretlen múlt - egyszer forog, és a hibakövetőbe jelez", async () => {
    for (const seed of ["{nem json", JSON.stringify({version: 2, users: {}}), JSON.stringify(seeded({u1: {quotes: -1}})),
        JSON.stringify(seeded({u1: {quotes: 1.5}})), JSON.stringify(seeded({u1: []})), JSON.stringify(seeded([]))]) {
        const {rotations, lines, make} = setup({seed});
        const watermark = make();
        await watermark.observe("u1", "quotes", 5, {written: true});
        assert.deepStrictEqual(rotations, ["u1/quotes"], seed);
        assert.strictEqual(lines.problem.length, 1, seed);
    }
});

test("leálláskor (SIGTERM, SIGINT) a vízjel a lemezre kerül, és a folyamat kilép - az írás hibája nem tartja vissza", () => {
    for (const signal of ["SIGTERM", "SIGINT"]) {
        const handlers = new Map();
        const exits = [];
        const proc = {once: (name, handler) => handlers.set(name, handler), exit: (code) => exits.push(code)};
        const flushed = [];
        const errors = [];
        flushOnShutdown({flushSync: () => flushed.push(signal)}, {proc, onError: (error) => errors.push(error)});
        handlers.get(signal)();
        assert.deepStrictEqual([flushed, exits, errors], [[signal], [0], []], signal);

        const failing = new Map();
        flushOnShutdown({flushSync: () => { throw new Error("tele a lemez"); }},
            {proc: {once: (name, handler) => failing.set(name, handler), exit: (code) => exits.push(code)}, onError: (error) => errors.push(error)});
        failing.get(signal)();
        assert.strictEqual(errors.length, 1, "a hiba a naplóba megy");
        assert.deepStrictEqual(exits, [0, 0], "és a folyamat így is kilép");
    }
});
