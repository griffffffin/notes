/* A KÖZÖS OLVASÁSI HELYEK tesztjei (readSlots.js) — plafon, FIFO-sorrend, átadás, és a hely
   elengedése hibánál is. */
const test = require("node:test");
const assert = require("node:assert");
const {createSlots} = require("./readSlots");

const deferred = () => {
    let resolve, reject;
    const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
    return {promise, resolve, reject};
};
const tick = () => new Promise((resolve) => setImmediate(resolve));

test("egyszerre legfeljebb `max` feladat fut — a többi vár", async () => {
    const run = createSlots(2);
    const gates = [deferred(), deferred(), deferred()];
    const started = [];
    const all = gates.map((gate, index) => run(() => { started.push(index); return gate.promise; }));
    await tick();
    assert.deepStrictEqual(started, [0, 1]);
    assert.deepStrictEqual(run.state(), {active: 2, waiting: 1});
    gates[0].resolve();
    await tick();
    assert.deepStrictEqual(started, [0, 1, 2]);
    gates[1].resolve();
    gates[2].resolve();
    await Promise.all(all);
    assert.deepStrictEqual(run.state(), {active: 0, waiting: 0});
});

test("FIFO, átadással: a felszabaduló helyet a sor ELSŐ várakozója kapja — a pont akkor érkező friss kérés nem csúszik be mellé", async () => {
    const run = createSlots(1);
    const first = deferred(), second = deferred();
    const started = [];
    const running = run(() => { started.push("első"); return first.promise; });
    const waiting = run(() => { started.push("várakozó"); return second.promise; });
    /* A friss kérés PONT a hely felszabadulásakor érkezik: az első futás lezárultára fűzve. Ha a
       hely előbb „szabad" lenne (active--), és a várakozó csak utána ébredne, ez a kérés szabad
       helyet találna, és a várakozóval EGYÜTT futna — a plafon fölött. */
    const latecomer = running.then(() => run(async () => { started.push("új"); }));
    await tick();
    first.resolve();
    await tick();
    await tick();
    assert.deepStrictEqual(started, ["első", "várakozó"], "a friss kérés vár");
    assert.deepStrictEqual(run.state(), {active: 1, waiting: 1});
    second.resolve();
    await Promise.all([waiting, latecomer]);
    assert.deepStrictEqual(started, ["első", "várakozó", "új"]);
});

test("a hiba a hívóé, a hely akkor is felszabadul", async () => {
    const run = createSlots(1);
    await assert.rejects(run(async () => { throw new Error("elszállt"); }), /elszállt/);
    assert.strictEqual(await run(async () => "megy"), "megy");
    assert.deepStrictEqual(run.state(), {active: 0, waiting: 0});
});

test("érvénytelen plafon hangos hiba", () => {
    for (const max of [0, -1, 2.5, undefined]) assert.throws(() => createSlots(max));
});
