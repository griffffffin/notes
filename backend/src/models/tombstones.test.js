/* A SÍRKŐ-MODELL szabályai — adatbázis nélkül (a séma és a validátor szintjén).

   A legfontosabb: az azonosító NEM hordozza a törlés idejét. A szerver időbélyeges ObjectId-ja
   első négy bájtjában a létrehozás másodpercét tárolná, vagyis a dump minden törlés idejét
   kiadná — ezért a séma alapértéke csupa véletlen (models/tombstones.js). */
const test = require("node:test");
const assert = require("node:assert");
const crypto = require("node:crypto");
const Tombstones = require("./tombstones");

const body = {user: "u1", section: "quotes", itemId: "507f1f77bcf86cd799439011", seq: 7};

test("az azonosító MIND a 12 bájtja a kriptográfiai véletlenforrásból jön — időbélyeg nincs benne", (context) => {
    context.mock.method(crypto, "randomBytes", (size) => Buffer.alloc(size, 0xab));

    assert.strictEqual(String(new Tombstones(body)._id), "ab".repeat(12));
});

test("a kötelező mezők és a seq szabálya", () => {
    assert.strictEqual(new Tombstones(body).validateSync(), undefined);
    for (const field of ["user", "section", "itemId", "seq"]) {
        assert.ok(new Tombstones({...body, [field]: undefined}).validateSync()?.errors[field], field);
    }
    for (const seq of [0, -1, 1.5]) assert.ok(new Tombstones({...body, seq}).validateSync()?.errors.seq, String(seq));
});

test("egy elemnek egy sírköve van: a {user, section, itemId} egyedi index", () => {
    const unique = Tombstones.schema.indexes().some(([fields, options]) =>
        JSON.stringify(fields) === JSON.stringify({user: 1, section: 1, itemId: 1}) && options?.unique === true);
    assert.ok(unique);
});

test("van {user, section, seq} index (a szinkron seq-ablakaihoz)", () => {
    assert.ok(Tombstones.schema.indexes().some(([fields]) =>
        JSON.stringify(fields) === JSON.stringify({user: 1, section: 1, seq: 1})));
});

test("ha valaha dokumentumként menne ki, csak az itemId és a seq hagyhatja el a szervert", () => {
    assert.deepStrictEqual(Object.keys(new Tombstones(body).toJSON()).sort(), ["itemId", "seq"]);
});
