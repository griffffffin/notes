/* A minden szekcióban KÖZÖS bemenet-ellenőrzés tesztjei. Korábban az azonosító
   ellenőrzését a to-do és az idézet tesztfájlja külön-külön vizsgálta (ugyanazt a
   kódot kétszer); mióta egy middleware szolgálja ki mindkettőt, egy helyen van a
   helye — egy új szekció pedig ingyen kapja ezt a hálót.

   A HELY-middleware (validatePlacement) is itt: a kliens nem sorszámot küld, hanem a
   két szomszéd azonosítóját ({after, before}) — ez zárja ki, hogy egy kérés
   operátor-objektumot, fél helyet vagy önmagára mutató szomszédot vigyen a
   hely-számításba. */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const mongoose = require("mongoose");
const request = require("supertest");

const {validateObjectId, validatePlacement, placementOf} = require("./validators");

const app = express();
app.use(express.json());
app.post("/id", validateObjectId, (request_, response) => response.json({ok: true}));
app.post("/required", validatePlacement({required: true}), (request_, response) => response.json({ok: true}));
app.post("/optional", validatePlacement({required: false}), (request_, response) => response.json({ok: true}));

const postId = (body) => request(app).post("/id").send(body);
const postRequired = (body) => request(app).post("/required").send(body);
const postOptional = (body) => request(app).post("/optional").send(body);

const SELF = "507f1f77bcf86cd799439011";
const A = "507f1f77bcf86cd7994390aa";
const B = "507f1f77bcf86cd7994390bb";

test("érvényes ObjectId-t átenged", async () => {
    assert.strictEqual((await postId({id: new mongoose.Types.ObjectId().toString()})).status, 200);
});

test("formailag hibás vagy hiányzó azonosítót elutasít (400)", async () => {
    // Enélkül a Mongoose CastError-t dobna a lekérdezésnél — csúf 500 lenne belőle.
    assert.strictEqual((await postId({id: "nem-id"})).status, 400);
    assert.strictEqual((await postId({})).status, 400);
});

test("azonosító helyett küldött OPERÁTORT elutasít — NoSQL-injekció ellen (400)", async () => {
    assert.strictEqual((await postId({id: {$ne: null}})).status, 400);
});

/* A SZÁM: a mongoose.isValidObjectId ELFOGADTA volna.

   MÉRVE (2026-08-21, a Pi mongoose-ával): `isValidObjectId(12345)` → true. Amíg
   az azonosító mindig a szerverről jött vissza, ez elméleti maradt; a
   LÉTREHOZÁS azonosítóját viszont a kliens adja, tehát ez valódi bemeneti
   felület. A saját, szigorú alak-ellenőrzés (pontosan 24 hexa) ezt a rést zárja
   — és ha valaki egyszer visszatérne a könyvtár tágabb vizsgálatához, ez a teszt
   szól érte. */
test("SZÁMKÉNT küldött azonosítót elutasít (400)", async () => {
    assert.strictEqual((await postId({id: 12345})).status, 400);
});

test("rossz HOSSZÚSÁGÚ és nem hexa azonosítót elutasít (400)", async () => {
    assert.strictEqual((await postId({id: "507f1f77bcf86cd79943901"})).status, 400, "23 karakter");
    assert.strictEqual((await postId({id: "507f1f77bcf86cd7994390111"})).status, 400, "25 karakter");
    assert.strictEqual((await postId({id: "507f1f77bcf86cd79943901z"})).status, 400, "nem hexa karakter");
    assert.strictEqual((await postId({id: "123456789012"})).status, 400, "12 bájtos szöveg");
});

test("NAGYBETŰS hexát átenged (ugyanaz az azonosító)", async () => {
    assert.strictEqual((await postId({id: "507F1F77BCF86CD799439011"})).status, 200);
});

test("a kért hely: két azonosító, egy azonosító + null, vagy két null (üres lista)", async () => {
    for (const placement of [{after: A, before: B}, {after: A, before: null}, {after: null, before: B},
        {after: null, before: null}]) {
        assert.strictEqual((await postRequired({id: SELF, ...placement})).status, 200, JSON.stringify(placement));
    }
});

test("ahol a hely KÖTELEZŐ (létrehozás, átsorolás), a hiánya és a FÉL hely is 400", async () => {
    // A félig megadott hely nem „alapértelmezés", hanem hibás kérés — nem találgatjuk ki.
    assert.strictEqual((await postRequired({id: SELF})).status, 400);
    assert.strictEqual((await postRequired({id: SELF, after: A})).status, 400);
    assert.strictEqual((await postRequired({id: SELF, before: B})).status, 400);
});

test("ahol ELHAGYHATÓ (módosítás), a hely nélküli kérés átmegy — de a fél hely ott is 400", async () => {
    assert.strictEqual((await postOptional({id: SELF})).status, 200);
    assert.strictEqual((await postOptional({id: SELF, after: A})).status, 400);
    assert.strictEqual((await postOptional({id: SELF, after: A, before: null})).status, 200);
});

test("a szomszéd helyén csak azonosító vagy null állhat — szám, szöveg, OPERÁTOR nem (400)", async () => {
    for (const bad of [12345, "nem-id", "", {$ne: null}, {$gt: ""}, [A], undefined]) {
        assert.strictEqual((await postRequired({id: SELF, after: bad, before: null})).status, 400, JSON.stringify(bad));
        assert.strictEqual((await postRequired({id: SELF, after: null, before: bad})).status, 400, JSON.stringify(bad));
    }
});

test("ÖNMAGÁRA mutató szomszéd, vagy kétszer ugyanaz: értelmetlen hely, 400 — nagybetűvel is", async () => {
    assert.strictEqual((await postRequired({id: SELF, after: SELF, before: null})).status, 400);
    assert.strictEqual((await postRequired({id: SELF, after: null, before: SELF})).status, 400);
    assert.strictEqual((await postRequired({id: SELF, after: A, before: A})).status, 400);
    // Az azonosító-alak a nagybetűset is elfogadja — az összevetés sem lehet kisbetű-érzékeny.
    assert.strictEqual((await postRequired({id: SELF, after: SELF.toUpperCase(), before: null})).status, 400);
    assert.strictEqual((await postRequired({id: SELF, after: A, before: A.toUpperCase()})).status, 400);
});

test("a validált hely kiolvasása: a két szomszéd, vagy null, ha a kérés nem kér helyet", () => {
    assert.deepStrictEqual(placementOf({id: SELF, after: A, before: null}), {after: A, before: null});
    assert.strictEqual(placementOf({id: SELF}), null);
    assert.strictEqual(placementOf(undefined), null);
});
