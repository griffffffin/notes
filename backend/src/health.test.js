/* AZ ÉLETJEL (/health) tesztjei, álkapcsolattal (a kezelő paraméterként kapja a kapcsolatot, l.
   health.js).

   A NAPLÓSORT IS NÉZZÜK, nem csak a státuszkódot: a kapcsolat nélküli 503 a régi kóddal is kijött (a
   TypeError a catch-be futott) - a hiba épp az volt, hogy a napló programhibát mutatott a valódi ok
   helyett. A státuszkód magában tehát nem fogná meg, ha az állapot-ellenőrzés kiesne. */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const request = require("supertest");
const {ConnectionStates} = require("mongoose");

const {healthHandler} = require("./health");
const {STDERR_PRIORITY} = require("./log");

const DEGRADED = {status: "degraded", database: "unreachable"};

/* Álkapcsolat: a valódi Mongoose-kapcsolatból csak a `readyState` és a `db.admin().ping()` kell. A
   `db` az első kapcsolódás előtt NEM létezik (a valódi kapcsolaton sem), egy megszakadt kapcsolat után
   viszont megvan - ezért külön állítható. A pingeket számolja. */
function fakeConnection({state, hasDb = state === ConnectionStates.connected, ping = async () => ({ok: 1})}) {
    const connection = {readyState: state, pings: 0};
    if (hasDb) connection.db = {admin: () => ({ping: () => { connection.pings += 1; return ping(); }})};
    return connection;
}

/* Egy kérés a kezelőnek, a hibacsatorna soraival együtt. A console.error egy gyűjtőre cserélve, és
   `finally`-ben vissza, hogy egy bukott állítás után se maradjon kicserélve (a minta:
   controllers/clientError.test.js). */
async function probe(connection) {
    const app = express();
    app.get("/health", healthHandler(connection));
    const original = console.error;
    const errors = [];
    console.error = (...args) => errors.push(args.join(" "));
    try {
        const response = await request(app).get("/health");
        return {response, errors};
    } finally {
        console.error = original;
    }
}

test("induláskor (még nincs kapcsolat, a db sem létezik): 503, és a napló az állapotot nevezi meg, nem TypeError-t", async () => {
    const {response, errors} = await probe(fakeConnection({state: ConnectionStates.connecting}));

    assert.strictEqual(response.status, 503);
    assert.deepStrictEqual(response.body, DEGRADED);
    assert.strictEqual(errors.length, 1, "pontosan egy naplósor várt");
    assert.ok(errors[0].startsWith(STDERR_PRIORITY), "a sor a hibacsatornára megy (err-prefix)");
    assert.match(errors[0], /Health: nincs adatbázis-kapcsolat \(connecting\)$/);
    assert.doesNotMatch(errors[0], /TypeError/);
});

test("megszakadt kapcsolaton (a db megvan) sem pingel: azonnal 503, az állapot nevével", async () => {
    const connection = fakeConnection({state: ConnectionStates.disconnected, hasDb: true});
    const {response, errors} = await probe(connection);

    assert.strictEqual(response.status, 503);
    assert.deepStrictEqual(response.body, DEGRADED);
    assert.strictEqual(connection.pings, 0, "halott kapcsolaton nem pingelünk");
    assert.strictEqual(errors.length, 1, "pontosan egy naplósor várt");
    assert.match(errors[0], /Health: nincs adatbázis-kapcsolat \(disconnected\)$/);
});

test("élő kapcsolaton pingel, és 200-at ad \"ok\"-kal, napló nélkül", async () => {
    const connection = fakeConnection({state: ConnectionStates.connected});
    const {response, errors} = await probe(connection);

    assert.strictEqual(response.status, 200);
    assert.deepStrictEqual(response.body, {status: "ok", database: "ok"});
    assert.strictEqual(connection.pings, 1);
    assert.deepStrictEqual(errors, []);
});

test("élő kapcsolaton a bukott ping 503, és a hiba a naplóba kerül", async () => {
    const connection = fakeConnection({state: ConnectionStates.connected,
        ping: async () => { throw new Error("a ping lejárt"); }});
    const {response, errors} = await probe(connection);

    assert.strictEqual(response.status, 503);
    assert.deepStrictEqual(response.body, DEGRADED);
    assert.strictEqual(errors.length, 1, "pontosan egy naplósor várt");
    assert.match(errors[0], /Health: az adatbázis nem válaszol: Error: a ping lejárt/);
});
