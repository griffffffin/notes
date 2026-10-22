/* AZ AUTH VETÍTÉSE (auth.js AUTH_FIELDS) NEM VÁLTOZTATHAT AZON, AMIT AZ AUTH TOVÁBBAD.

   A vetítés a kérésenkénti olvasást szűkíti: az auth csak a nevet, a munkamenet-verziót és a beiratkozást
   tölti be — a jelszó-hasht, a piszkozat-kulcsot és az eszköz-titkokat nem. A kockázata egy ELFELEJTETT
   mező: ha az auth (vagy a projectEnrollment) egyszer új mezőt kezd olvasni, és az nem kerül a listába, a
   vetített dokumentumból hiányozna. A többi teszt pótléka viszont a vetítést figyelmen kívül hagyja — ott
   semmi nem bukna, élesben pedig csendben hiányozna egy érték.

   EZÉRT ÖSSZEHASONLÍTÓ. Ugyanazt a kérést kétszer futtatja a valódi auth-on át: egyszer a TELJES
   dokumentummal (mintha nem volna vetítés), egyszer VETÍTVE, a Mongo és a Mongoose szabálya szerint (a
   kért mezők és az `_id`; a kiválasztott mezőkre a séma alapértéke — test/userStore.js). Amit az auth a
   kérésre tett, annak MINDEN kulcsában egyeznie kell. Egy jövőbeli `request.x = user.x` így magától a
   teszt alá kerül, név szerinti felsorolás nélkül. */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const express = require("express");
const request = require("supertest");
const {userStore} = require("../test/userStore");

process.env.JWT_SECRET = "teszt-titok-csak-a-teszthez";
process.env.E2EE_PEPPER = Buffer.alloc(32, 7).toString("base64");

const store = userStore();
let projected = true;        // hamis: a pótlék a vetítést figyelmen kívül hagyja (a „teljes" futás)
const loaded = [];           // amit a pótlék az auth-nak visszaadott, olvasásonként
const modelPath = require.resolve("../models/users");
require.cache[modelPath] = {id: modelPath, filename: modelPath, loaded: true, path: path.dirname(modelPath), exports: {
    findById: async (id, projection) => {
        const document = await store.Users.findById(id, projected ? projection : undefined);
        loaded.push(document);
        return document;
    },
}};

const {sessionCookieFor} = require("../test/authStub");
const {sealWithPepper} = require("../e2ee/pepper");
const GOLDEN = require("../test/goldenVector.fixture");
const auth = require("./auth");

/* A teszt-app azt adja vissza, amit az auth a kérésre TETT: a kulcsokat KÖZVETLENÜL előtte és utána
   pillanatfelvételezzük, a különbség az auth műve. (A második felvétel nem a végső kezelőben készül: az
   Express az útvonal illesztésekor maga is tesz a kérésre — `route` —, az nem az auth-é.) */
const before = new WeakMap();
const addedByAuth = new WeakMap();
const app = express();
app.use((request_, response, next) => { before.set(request_, new Set(Object.keys(request_))); next(); });
app.use(auth);
app.use((request_, response, next) => {
    addedByAuth.set(request_, Object.fromEntries(Object.keys(request_)
        .filter((key) => !before.get(request_).has(key)).map((key) => [key, request_[key]])));
    next();
});
app.post("/", (request_, response) => response.json(addedByAuth.get(request_)));

let nextUser = 0;
function addUser(fields) {
    const id = (++nextUser).toString(16).padStart(24, "0");
    store.documents.set(id, {_id: id, ...fields});
    return id;
}

// Egy beiratkozott fiók a TELJES alakjában: minden, ami a dokumentumon élhet — a titkokkal együtt.
const enrolledUser = () => addUser({
    name: "anna", password: "$2b$11$" + "h".repeat(53), tokenVersion: 3, createdAt: "2026-01-01T00:00:00.000Z",
    draftKey: "D".repeat(43) + "=", wrappedMk: sealWithPepper(GOLDEN.wrappedMk), kdfSalt: GOLDEN.kdfSalt, kdf: GOLDEN.kdf,
    changes: {quotes: 12}, syncGenerations: {quotes: "G".repeat(22)},
    deviceSecrets: {["A".repeat(21) + "A"]: {secret: "pepper1.titok", expiresDay: 20750}},
});

async function handedOn(user, tokenVersion, asProjected) {
    projected = asProjected;
    try {
        const response = await request(app).post("/").set("Cookie", sessionCookieFor(user, tokenVersion)).send({});
        return {status: response.status, body: response.body};
    } finally {
        projected = true;
    }
}

test.beforeEach(() => { store.reset(); loaded.length = 0; });

test("beiratkozott fiók: a vetített olvasás UGYANAZT adja tovább, mint a teljes — a kérés minden kulcsában", async () => {
    const user = enrolledUser();

    const full = await handedOn(user, 3, false);
    const narrowed = await handedOn(user, 3, true);

    // KONTROLL: a teljes futás tényleg továbbad valamit — üres összehasonlítás hamisan zöld volna.
    assert.strictEqual(full.status, 200);
    assert.deepStrictEqual(Object.keys(full.body).sort(), ["tokenVersion", "userEnrollment", "userId", "userName"]);
    assert.notStrictEqual(full.body.userEnrollment, null, "A kontroll-fiók nincs beiratkozva — a teszt a beiratkozást nem nézné.");

    assert.deepStrictEqual(narrowed, full,
        "A vetítés megváltoztatta, amit az auth továbbad: valamelyik mező, amit az auth (vagy a projectEnrollment) " +
        "olvas, kimaradt az AUTH_FIELDS-ből (auth.js), illetve az ENROLLMENT_FIELDS-ből (e2ee/enrollment.js).");
});

test("nem beiratkozott fiók: ugyanaz — a beiratkozás mindkét olvasással null", async () => {
    const user = addUser({name: "régi", password: "$2b$11$" + "h".repeat(53), tokenVersion: 0});

    const full = await handedOn(user, 0, false);
    const narrowed = await handedOn(user, 0, true);

    assert.strictEqual(full.body.userEnrollment, null);
    assert.deepStrictEqual(narrowed, full);
});

test("a tokenVersion mező NÉLKÜLI régi fiók 0-s tokenje a vetítéssel is érvényes", async () => {
    const user = addUser({name: "régi", password: "$2b$11$" + "h".repeat(53)});

    const narrowed = await handedOn(user, 0, true);

    assert.strictEqual(narrowed.status, 200,
        "A vetítéssel a régi fiók kiesett: a tokenVersion nem kiválasztott mező lett, és így a séma alapértéke sem érvényes rá.");
    assert.strictEqual(narrowed.body.tokenVersion, 0);
});

/* A LISTA PONTOSAN EZ — bővíteni csak tudatosan szabad (mint az authBoundary PUBLIC_ROUTES-át): aki ide új
   mezőt vesz fel, az a forró út minden kérésén betölti. */
test("az auth pontosan a nevet, a verziót és a beiratkozást tölti be — a jelszó-hasht, a piszkozat-kulcsot és az eszköz-titkokat nem", async () => {
    const user = enrolledUser();

    await handedOn(user, 3, true);

    assert.strictEqual(loaded.length, 1);
    assert.deepStrictEqual(Object.keys(loaded[0]).sort(), ["_id", "kdf", "kdfSalt", "name", "tokenVersion", "wrappedMk"],
        "Az auth a szükségesnél többet (vagy kevesebbet) olvas be.");
});
