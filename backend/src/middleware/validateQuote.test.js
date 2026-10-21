/* Az idézet-bemenet ellenőrzésének tesztjei. A böngészőnk sosem küldene rossz
   adatot — de az írás-végpontok bárkinek nyitva állnak, aki tokent szerzett,
   ezért a szerver nem bízhat a kliens jólneveltségében.

   VÉGPONTOK KÖZÖTTI TITKOSÍTÁS (E2EE) UTÁN a validátor csak a titkosított boríték
   ALAKJÁT nézi: pontosan a kliens `e2ee1` formátumát (a közös értelmezővel, e2ee/envelope.js
   — az alak-szabályok részletes tesztje az envelope.test.js-ben), józan felső korláttal. A
   tartalom valódi szabályai (kötelező-e a szöveg, milyen hosszú a szerző) a kliensé, a
   titkosítás előtt — a szerver azokat nem is látja. */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const request = require("supertest");

const {validateQuoteBody} = require("./validateQuote");
const GOLDEN = require("../test/goldenVector.fixture");

const app = express();
// A törzs-méretkorlát TÜKRÖZZE az éles app.js-ét (1mb) — különben a nagy boríték a
// parse-nál (413) esne el, nem a validátornál (400), és a hossz-tesztet nem a
// validátor döntené el (l. app.js express.json({limit: "1mb"})).
app.use(express.json({limit: "1mb"}));
app.post("/quote", validateQuoteBody, (request_, response) => response.json(request_.body));

/* Érvényes alap, amiből a tesztek egy-egy mezőt rontanak el: a VALÓDI frontend-kóddal
   gyártott boríték (arany-vektor) — a validátor a TARTALMÁT nem nyitja ki, csak az alakját
   nézi, de az alakot a valódi kimeneten kell elfogadnia, nem egy kitalált mintán. */
const VALID = {ciphertext: GOLDEN.ciphertext};
const post = (body) => request(app).post("/quote").send(body);

test("érvényes borítékot átenged", async () => {
    assert.strictEqual((await post(VALID)).status, 200);
});

test("üres vagy hiányzó borítékot elutasít (400)", async () => {
    assert.strictEqual((await post({...VALID, ciphertext: ""})).status, 400);
    assert.strictEqual((await post({...VALID, ciphertext: undefined})).status, 400);
});

test("nem a kliens formátumú borítékot elutasít, ÁLTALÁNOS üzenettel (400)", async () => {
    /* Egy-egy jellemző eset az alak minden szabályára — a teljes esetkör az envelope.test.js-
       ben. A válasz mindre UGYANAZ: nem árulja el, melyik része nem stimmelt. */
    const [format, iv, blob] = GOLDEN.ciphertext.split(".");
    const invalid = {
        "más jelölő": ["e2ee2", iv, blob].join("."),
        "két tag": [format, blob].join("."),
        "rövid IV": [format, iv.slice(0, 12), blob].join("."),
        "a címkénél rövidebb titkos rész": [format, iv, Buffer.alloc(15).toString("base64")].join("."),
        "laza base64 (szóköz)": [format, iv, blob.slice(0, 8) + " " + blob.slice(8)].join("."),
        "laza base64 (padding nélkül)": [format, iv, blob.replace(/=+$/, "")].join("."),
        "tetszőleges szöveg": "nem boríték",
    };
    const messages = new Set();
    for (const [name, ciphertext] of Object.entries(invalid)) {
        const response = await post({...VALID, ciphertext});
        assert.strictEqual(response.status, 400, `${name}: ${response.status}`);
        messages.add(response.body);
    }
    assert.deepStrictEqual([...messages], ["Érvénytelen titkosított tartalom."]);
});

test("túl hosszú borítékot elutasít (400)", async () => {
    assert.strictEqual((await post({...VALID, ciphertext: "a".repeat(1000001)})).status, 400);
});

test("objektumot string helyett elutasít — NoSQL-injekció ellen (400)", async () => {
    /* Ha ez átmenne, a {$ne: null} nem ÉRTÉKKÉNT, hanem lekérdezés-OPERÁTORKÉNT
       jutna le a mentésbe, és megváltoztatná a jelentését. A titkosított boríték
       mindig szöveg — bármi más gyanús. */
    assert.strictEqual((await post({...VALID, ciphertext: {$ne: null}})).status, 400);
});

/* A SORSZÁM nem része a törzsnek: a kliens a helyet szomszédokkal kéri (közös
   hely-validátor, validators.test.js), a sorszámot a szerver számolja — a mégis küldött
   `order` mezőt figyelmen kívül hagyja (controllers/placement.test.js). */

// Az azonosító ellenőrzése minden szekcióban közös — a tesztje a validators.test.js-ben.
