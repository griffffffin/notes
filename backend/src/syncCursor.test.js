/* A SZINKRON KURZORÁNAK tesztjei (syncCursor.js) — az alak szigora és a döntés, honnan
   folytatódjon a szinkron. Tiszta függvények, adatbázis nélkül. */
const test = require("node:test");
const assert = require("node:assert");
const {parseCursor, formatCursor, resolveCursor} = require("./syncCursor");

const GEN = "A".repeat(11) + "b-c_d" + "0123Z9";   // 22 base64url-karakter
const OTHER = "Z".repeat(22);

test("a kurzor visszabontható: formatCursor → parseCursor", () => {
    for (const seq of [0, 1, 42, Number.MAX_SAFE_INTEGER]) {
        assert.deepStrictEqual(parseCursor(formatCursor(GEN, seq)), {generation: GEN, seq});
    }
});

test("csak a PONTOS alakot fogadja el", () => {
    for (const text of [
        `${GEN}.01`, `${GEN}.-1`, `${GEN}.+1`, `${GEN}. 1`, `${GEN}.1 `, `${GEN}.1.5`, `${GEN}.1e3`,
        `${GEN}.${"9".repeat(17)}`, `${GEN}.9007199254740993`, `${GEN}.`, GEN, `.${1}`,
        `${GEN.slice(1)}.1`, `${GEN}A.1`, `${GEN.slice(0, 21)}=.1`, `${GEN.slice(0, 21)}+.1`, "",
    ]) assert.strictEqual(parseCursor(text), null, JSON.stringify(text));
    for (const value of [undefined, null, 42, {}, [formatCursor(GEN, 1)]]) assert.strictEqual(parseCursor(value), null);
});

const state = {generation: GEN, counter: 100, floor: 0};

test("nincs kurzor (új eszköz): teljes szinkron az elejéről", () => {
    assert.deepStrictEqual(resolveCursor(null, state), {from: 0, reset: true, regressed: false});
});

test("a kurzortól folytat, ha a generáció egyezik, és a kurzor a számlálón belül van", () => {
    assert.deepStrictEqual(resolveCursor({generation: GEN, seq: 40}, state), {from: 40, reset: false, regressed: false});
    assert.deepStrictEqual(resolveCursor({generation: GEN, seq: 100}, state), {from: 100, reset: false, regressed: false},
        "a számlálóval EGYENLŐ kurzor a naprakész kliensé");
    assert.deepStrictEqual(resolveCursor({generation: GEN, seq: 0}, state), {from: 0, reset: false, regressed: false},
        "a 0-s kurzor az üres fiókon szinkronizált kliensé — nem újraszinkron");
});

test("más generáció: teljes újraszinkron (visszaállítás után forgott)", () => {
    assert.deepStrictEqual(resolveCursor({generation: OTHER, seq: 40}, state), {from: 0, reset: true, regressed: false});
});

test("a számlálónál NAGYOBB kurzor visszaesés jele: újraszinkron, és a hívónak forgatnia kell", () => {
    assert.deepStrictEqual(resolveCursor({generation: GEN, seq: 101}, state), {from: 0, reset: true, regressed: true});
});

test("a sírkő-padló ALATTI kurzor: újraszinkron (a közben törölt elemek sírköve már hiányozhat) — a padlón még nem", () => {
    const floored = {...state, floor: 50};
    assert.deepStrictEqual(resolveCursor({generation: GEN, seq: 49}, floored), {from: 0, reset: true, regressed: false});
    assert.deepStrictEqual(resolveCursor({generation: GEN, seq: 50}, floored), {from: 50, reset: false, regressed: false});
});
