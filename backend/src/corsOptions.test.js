/* A FEJLESZTŐI CORS a szinkron fejlécét is kiteszi (corsOptions.js): egy kereszt-originű válasz
   egyedi fejlécét a böngésző csak az `Access-Control-Expose-Headers`-ben felsoroltnál mutatja meg
   a JavaScriptnek. A próba a VALÓDI `cors` csomagon megy át, nem a beállítás alakját nézi. */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const cors = require("cors");
const request = require("supertest");
const {corsOptions} = require("./corsOptions");
const {SYNC_NEXT_HEADER} = require("./syncCursor");

test("a dev-originnek a szinkron fejléce LÁTHATÓ, a süti átmegy — idegen originnek semmi", async () => {
    const app = express();
    app.use(cors(corsOptions(["http://dev.example:5173"])));
    app.post("/", (request_, response) => response.set(SYNC_NEXT_HEADER, "x").json("ok"));

    const allowed = await request(app).post("/").set("Origin", "http://dev.example:5173");
    assert.match(allowed.headers["access-control-expose-headers"] ?? "", new RegExp(SYNC_NEXT_HEADER));
    assert.strictEqual(allowed.headers["access-control-allow-credentials"], "true");

    const foreign = await request(app).post("/").set("Origin", "http://idegen.example");
    assert.strictEqual(foreign.headers["access-control-allow-origin"], undefined);
});
