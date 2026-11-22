/* AZ ÉLETJEL (/health) tesztjei, álkapcsolattal (a kezelő paraméterként kapja a kapcsolatot, l.
   health.js). */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const request = require("supertest");
const {ConnectionStates} = require("mongoose");

const {healthHandler} = require("./health");

const DEGRADED = {status: "degraded", database: "unreachable"};

/* Álkapcsolat: a valódi Mongoose-kapcsolatból csak a `readyState` és a `db.admin().ping()` kell. A
   pingeket számolja. */
function fakeConnection({state, ping = async () => ({ok: 1})}) {
    const connection = {readyState: state, pings: 0};
    connection.db = {admin: () => ({ping: () => { connection.pings += 1; return ping(); }})};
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
