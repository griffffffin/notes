/* AZ ÍRÁS-VÉGPONTOK SZERZŐDÉSE — három szabály, amit MINDEN szekciónak be kell
   tartania, és amelyek megszegése NÉMA: a végpont nem hibázik, a felület
   működni látszik, csak az eredmény rossz.

     (1) A tulajdonos a TOKENBŐL jön. A kérés törzsében küldött `user` mezőt a
         szerver figyelmen kívül hagyja. Ez a régi alkalmazás fő gyengesége
         volt: hitt a kliensnek. Ha valaha visszaszivárogna a body-ból olvasás,
         semmi nem jelezné — a saját böngészőnk sosem küld hamis user-t.
     (2) A módosítás FUTTATJA a séma-validátorokat. A Mongoose a
         findByIdAndUpdate-nél alapból NEM teszi (nem tölti be a dokumentumot,
         csak parancsot küld), tehát a `runValidators: true` elhagyásával a
         módosítás megkerülné a required-eket, amiket a létrehozás betart.
     (3) MINDEN írás — a TÖRLÉS is — lépteti a felhasználó szekciónkénti
         változás-számlálóját (changes.js). A napi mentés ebből dönti el, kell-e új
         fájl; egy kimaradt léptetés az írást hagyná ki a mentésből. (Korábban itt
         az updatedAt-bump állt: a mentés abból döntött, és a törlést nem látta.)

   A modelleket memóriabeli mockra cseréljük (mint az ordering.test.js), és a
   mentett dokumentumot, illetve a findByIdAndUpdate argumentumait rögzítjük —
   adatbázis nem kell. A két szekció ugyanazokat az állításokat kapja: egy
   jövőbeli szekció felvételekor a SECTIONS-be írt egyetlen sor elég. */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const {userStub, sessionCookieFor} = require("../test/authStub");
const mongoose = require("mongoose");
const request = require("supertest");

process.env.JWT_SECRET = "teszt-titok-csak-a-teszthez";

const newId = () => new mongoose.Types.ObjectId().toString();
const OWNER = newId();
const STRANGER = newId();

// Amit a controllerek mentettek, illetve módosítottak — a tesztek ezt vizsgálják.
const saved = [];
const updates = [];
// A változás-számláló léptetései: melyik felhasználó melyik szekció-kulcsa.
const bumps = [];

/* Egy szekció mockolt modellje. Konstruktor, mert a create `new Model(...).save()`-t
   hív; a többi metódus statikus rajta, ahogy a Mongoose-modelleknél is. */
function mockModel(existing, exportName) {
    function Model(data) { Object.assign(this, data); }
    // A változás-számláló kulcsa a szekció neve (l. changes.js sectionKey).
    Model.exportName = exportName;
    Model.findById = (id) => Promise.resolve(String(id) === existing._id ? existing : null);
    Model.findByIdAndDelete = () => Promise.resolve(existing);
    Model.findByIdAndUpdate = (id, payload, options) => {
        updates.push({id, payload, options});
        return Promise.resolve(existing);
    };
    Model.updateMany = () => Promise.resolve({});
    Model.find = () => ({sort: () => ({limit: () => Promise.resolve([existing])})});
    /* A `save()` a MENTETT dokumentumot adja vissza — ahogy a Mongoose is. A create
       ebből veszi az eltolásból kizárandó azonosítót (createOnce.js); egy üres
       promise itt nem a valóságot mintázná, és a végpont 500-zal válaszolna (ami
       addig rejtve maradt, amíg egy teszt sem nézte a create válaszát). */
    Model.prototype.save = function () { saved.push({...this}); return Promise.resolve(this); };
    return Model;
}

/* A két szekció: a mockolt modell útvonala, egy meglévő elem, és a KÉT kérés-törzs
   (létrehozás/módosítás), amit a controllerek várnak. A törzsekben SZÁNDÉKOSAN
   ott a hamis `user` — épp azt vizsgáljuk, hogy a szerver eldobja-e. */
const SECTIONS = [
    {
        name: "to-do",
        exportName: "to-dos",
        modelPath: require.resolve("../models/todos"),
        existing: {_id: newId(), user: OWNER, title: "Lista", order: 5},
        /* Az `id` a VALÓSÁGOT tükrözi: a létrehozás azonosítót is küld, mert azt a
           kliens gyártja (l. controllers/createOnce.js). Nélküle a fixtúra olyan
           kérést mintázna, amit a végpont ma már el sem fogad. */
        createBody: {id: newId(), user: STRANGER, title: "Új", category: "otthon", color: "warning",
            order: 1, tasks: {}, taskOrder: []},
    },
    {
        name: "idézet",
        exportName: "quotes",
        modelPath: require.resolve("../models/quotes"),
        // A tartalom titkosított boríték (E2EE); a szerver csak tárolja.
        existing: {_id: newId(), user: OWNER, ciphertext: "e2ee1.iv.ct", order: 5},
        createBody: {id: newId(), user: STRANGER, ciphertext: "e2ee1.iv.new", order: 1},
    },
];

const userModelPath = require.resolve("../models/users");
require.cache[userModelPath] = {
    id: userModelPath, filename: userModelPath, loaded: true,
    exports: {
        findById: async (id) => String(id) === OWNER ? userStub(id) : null,
        updateOne: (filter, update) => {
            bumps.push({user: String(filter._id), key: Object.keys(update.$inc)[0]});
            return Promise.resolve({matchedCount: 1});
        },
    },
};

for (const section of SECTIONS) {
    const Model = mockModel(section.existing, section.exportName);
    require.cache[section.modelPath] = {
        id: section.modelPath, filename: section.modelPath, loaded: true, exports: Model,
    };
}

// A controllereket a mockok BEÁLLÍTÁSA UTÁN töltjük be — így a mockolt modellt látják.
const auth = require("../middleware/auth");
const requireOwnership = require("../middleware/requireOwnership");
const controllers = {
    "to-do": {
        create: require("./Todos/create"),
        update: require("./Todos/update"),
        reorder: require("./Todos/reorder"),
        delete: require("./Todos/delete"),
    },
    "idézet": {
        create: require("./Quotes/create"),
        update: require("./Quotes/update"),
        reorder: require("./Quotes/reorder"),
        delete: require("./Quotes/delete"),
    },
};

const apps = {};
for (const section of SECTIONS) {
    // A fentebb require.cache-be tett mock modell; a tulajdon-ellenőrzés a
    // requireOwnership middleware-ébe költözött (a controllerek a request.item-ből
    // dolgoznak). A /create nem érintett.
    const Model = require(section.modelPath);
    const app = express();
    app.use(express.json());
    app.use(auth);
    app.use("/create", controllers[section.name].create);
    app.use("/update", requireOwnership(Model), controllers[section.name].update);
    app.use("/reorder", requireOwnership(Model), controllers[section.name].reorder);
    app.use("/delete", requireOwnership(Model), controllers[section.name].delete);
    apps[section.name] = app;
}

const token = sessionCookieFor(OWNER);
const post = (section, path, body) =>
    request(apps[section.name]).post(path).set("Cookie", token).send(body);

test.beforeEach(() => { saved.length = 0; updates.length = 0; bumps.length = 0; });

for (const section of SECTIONS) {
    // A módosítás törzse: a létrehozáséval azonos mezők + a szerkesztett elem id-ja.
    const updateBody = () => ({...section.createBody, id: section.existing._id});

    test(`${section.name} — létrehozás: a törzsben küldött user-t ELDOBJA, a tokenét menti`, async () => {
        await post(section, "/create", section.createBody);

        assert.strictEqual(saved.length, 1);
        assert.strictEqual(saved[0].user, OWNER, "a mentett tulajdonos a TOKENÉ");
        assert.notStrictEqual(saved[0].user, STRANGER);
    });

    test(`${section.name} — módosítás: a törzsben küldött user NEM írja át a tulajdonost`, async () => {
        await post(section, "/update", updateBody());

        assert.strictEqual(updates.length, 1);
        // A user mező meg sem jelenhet a módosításban: a tulajdonos nem átírható.
        assert.strictEqual(updates[0].payload.user, undefined);
    });

    test(`${section.name} — módosítás: futtatja a séma-validátorokat`, async () => {
        await post(section, "/update", updateBody());

        assert.strictEqual(updates[0].options?.runValidators, true);
    });

    /* Az átsorolás (húzás) is módosítás: a sorszámot írja — enélkül egy húzás
       érvénytelen sorszámot rögzíthetne. */
    test(`${section.name} — átsorolás: futtatja a séma-validátorokat`, async () => {
        await post(section, "/reorder", {id: section.existing._id, order: 2});

        assert.strictEqual(updates.length, 1);
        assert.strictEqual(updates[0].options?.runValidators, true);
    });

    /* (3) A VÁLTOZÁS-SZÁMLÁLÓ — mind a négy írás-végponton, a TOKEN tulajdonosáéra
       és a SZEKCIÓ kulcsára. A törlés a lényeg: azt a régi, időbélyeg-alapú
       mentés-döntés nem látta, ha senkit nem tolt el. */
    for (const [operation, body] of [
        ["létrehozás", () => ["/create", section.createBody]],
        ["módosítás", () => ["/update", updateBody()]],
        ["átsorolás", () => ["/reorder", {id: section.existing._id, order: 2}]],
        ["törlés", () => ["/delete", {id: section.existing._id}]],
    ]) {
        test(`${section.name} — ${operation}: lépteti a szekció változás-számlálóját`, async () => {
            const [path, payload] = body();

            const response = await post(section, path, payload);

            assert.strictEqual(response.status, 200);
            assert.ok(bumps.length >= 2, `előtte ÉS utána is léptet (léptetések: ${bumps.length})`);
            for (const bump of bumps) {
                assert.deepStrictEqual(bump, {user: OWNER, key: "changes." + section.exportName},
                    "a token tulajdonosáét és a saját szekcióét — nem a törzsben küldött idegenét");
            }
        });
    }
}
