/* AZ EGYIDEJŰSÉGI PLAFON tesztjei (concurrencyLimit.js) — kérés-pótlékkal, amin a válasz vége
   (`finish`) és a megszakadt kapcsolat (`close`) kézzel süthető el. */
const test = require("node:test");
const assert = require("node:assert");
const {EventEmitter} = require("node:events");
const concurrencyLimit = require("./concurrencyLimit");

function fakeResponse() {
    const response = new EventEmitter();
    response.headers = {};
    response.set = (name, value) => { response.headers[name] = value; return response; };
    response.status = (code) => { response.statusCode = code; return response; };
    response.json = (body) => { response.body = body; return response; };
    return response;
}
const limiter = () => concurrencyLimit({max: 2, message: "sok", keyOf: (request) => request.userId});
function call(middleware, userId) {
    const response = fakeResponse();
    let passed = false;
    middleware({userId}, response, () => { passed = true; });
    return {response, passed};
}

test("a plafonig átenged, fölötte 429 + Retry-After — és a túlcsorduló kérés nem jut tovább", () => {
    const middleware = limiter();
    assert.ok(call(middleware, "u1").passed);
    assert.ok(call(middleware, "u1").passed);
    const third = call(middleware, "u1");
    assert.strictEqual(third.passed, false);
    assert.strictEqual(third.response.statusCode, 429);
    assert.strictEqual(third.response.headers["Retry-After"], "1");
});

test("fiókonként külön: egy fiók telítettsége a másikat nem érinti", () => {
    const middleware = limiter();
    call(middleware, "u1");
    call(middleware, "u1");
    assert.ok(call(middleware, "u2").passed);
});

test("a válasz végén (finish) és a megszakadt kapcsolatnál (close) is felszabadul — egyszer", () => {
    const middleware = limiter();
    const first = call(middleware, "u1");
    const second = call(middleware, "u1");
    first.response.emit("finish");
    first.response.emit("close");   // ugyanannak a kérésnek a második jelzése: nem enged el még egyet
    assert.ok(call(middleware, "u1").passed);
    assert.strictEqual(call(middleware, "u1").passed, false, "a dupla jelzés nem szabadított fel két helyet");
    second.response.emit("close");
    assert.ok(call(middleware, "u1").passed);
});

test("a térkép nem nő: a nullára fogyó hívó bejegyzése törlődik", () => {
    const middleware = limiter();
    const {response} = call(middleware, "u1");
    assert.strictEqual(middleware.activeCallers(), 1);
    response.emit("finish");
    assert.strictEqual(middleware.activeCallers(), 0);
});

test("érvénytelen beállítás hangos hiba", () => {
    for (const max of [0, -1, 1.5, undefined]) assert.throws(() => concurrencyLimit({max, message: "x", keyOf: () => "k"}));
});
