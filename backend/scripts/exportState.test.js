/* A NAPI MENTÉS EMLÉKEZETÉNEK tesztjei — a döntés („mozdult-e a szekció?") és az
   állapotfájl kezelése. A döntés tiszta függvény, a fájl-kezelés egy ideiglenes
   könyvtárban fut.

   A közös szabály: minden kétes esetben a MENTÉS a helyes irány. Egy fölösleges
   mentés helyet foglal, egy elmaradt adatot veszít. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {STATE_FILE, readState, countsOf, sectionChanged, withSection, writeState} = require("./exportState");

const A = "507f1f77bcf86cd799439011";
const B = "507f1f77bcf86cd799439012";

const freshDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "export-state-"));

test("a számlálókat a felhasználókból olvassa; a HIÁNYZÓ számláló 0 (régebbi fiók)", () => {
    const users = [{_id: A, changes: {"quotes": 4, "to-dos": 9}}, {_id: B}];

    assert.deepStrictEqual(countsOf(users, "quotes"), {[A]: 4, [B]: 0});
});

test("állapot nélkül (első futás) minden szekció változottnak számít", () => {
    assert.strictEqual(sectionChanged(null, "quotes", {[A]: 0}), true);
});

test("a feljegyzés nélküli szekció változottnak számít (pl. egy új szekció első éjszakája)", () => {
    const state = withSection(null, "to-dos", {[A]: 3});

    assert.strictEqual(sectionChanged(state, "quotes", {[A]: 0}), true);
});

test("változatlan számláló: nincs változás", () => {
    const state = withSection(null, "quotes", {[A]: 4});

    assert.strictEqual(sectionChanged(state, "quotes", {[A]: 4}), false);
});

test("mozdult számláló: változás — és a KÜLÖNBSÉG dönt, nem a növekedés", () => {
    const state = withSection(null, "quotes", {[A]: 4});

    assert.strictEqual(sectionChanged(state, "quotes", {[A]: 5}), true);
    // Egy adatbázis-visszaállítás után a számláló VISSZAESHET — az is változás.
    assert.strictEqual(sectionChanged(state, "quotes", {[A]: 2}), true);
});

test("a hiányzó és a 0 egyenértékű — egy írás nélküli új fiók nem változás, az első írása igen", () => {
    const state = withSection(null, "quotes", {[A]: 4});

    assert.strictEqual(sectionChanged(state, "quotes", {[A]: 4, [B]: 0}), false, "új fiók, írás nélkül");
    assert.strictEqual(sectionChanged(state, "quotes", {[A]: 4, [B]: 1}), true, "az új fiók első írása");
});

test("a szekció feljegyzése a többiét érintetlenül hagyja", () => {
    const state = withSection(withSection(null, "to-dos", {[A]: 1}), "quotes", {[A]: 2});

    assert.deepStrictEqual(state.sections, {"to-dos": {[A]: 1}, "quotes": {[A]: 2}});
});

test("az állapot írása és visszaolvasása: ugyanaz, 0600, nem marad ideiglenes fájl", () => {
    const directory = freshDir();
    const state = withSection(null, "quotes", {[A]: 7});

    writeState(directory, state);

    assert.deepStrictEqual(readState(directory), {state, status: "ok"});
    assert.strictEqual(fs.statSync(path.join(directory, STATE_FILE)).mode & 0o777, 0o600);
    assert.deepStrictEqual(fs.readdirSync(directory), [STATE_FILE], "az ideiglenes fájl a helyére került");
});

test("nincs állapotfájl: \"missing\" (első futás, várt)", () => {
    assert.deepStrictEqual(readState(freshDir()), {state: null, status: "missing"});
});

test("olvashatatlan vagy nem a várt alakú állapot: \"corrupt\" — és minden mentődik", () => {
    const cases = [
        "nem JSON {",
        JSON.stringify({sections: {}}),                                    // nincs verzió
        JSON.stringify({version: 2, sections: {}}),                        // ismeretlen verzió
        JSON.stringify({version: 1, sections: {quotes: {[A]: "4"}}}),      // a szám szöveg
        JSON.stringify({version: 1, sections: {quotes: {[A]: -1}}}),       // negatív
        JSON.stringify({version: 1, sections: {quotes: {[A]: 1.5}}}),      // nem egész
        JSON.stringify({version: 1, sections: []}),                        // tömb
        JSON.stringify(null),
    ];
    for (const text of cases) {
        const directory = freshDir();
        fs.writeFileSync(path.join(directory, STATE_FILE), text);

        assert.deepStrictEqual(readState(directory), {state: null, status: "corrupt"}, `elfogadta: ${text}`);
        assert.strictEqual(sectionChanged(readState(directory).state, "quotes", {[A]: 4}), true);
    }
});

test("az állapotfájl neve nem illeszkedhet egy szekció retenciós mintájára", () => {
    /* A retenció (daily-export.js) a `<szekció>-*.json` fájlokat kezeli. Egy
       `.json`-ra végződő állapotot egy „export" nevű szekció a sajátjának hihetne, és
       letörölhetne — ezért az állapotnak nincs `.json` kiterjesztése. */
    assert.strictEqual(STATE_FILE.endsWith(".json"), false);
});
