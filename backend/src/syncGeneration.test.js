/* A SZINKRON-GENERÁCIÓ tesztjei (syncGeneration.js) — születés, megtartás, forgatás, eldobás.
   A felhasználó-modell egy kicsi, a valódi hívás-alakot tükröző pótlék (findById().lean(),
   updateOne $set, updateMany $unset): más alakra hibát dob. */
const test = require("node:test");
const assert = require("node:assert");

const users = new Map();
const clone = (value) => structuredClone(value);
const Users = {
    findById: (id, projection) => {
        assert.deepStrictEqual(projection, {syncGenerations: 1}, "csak a generációkat olvassa");
        return {lean: async () => (users.has(String(id)) ? clone(users.get(String(id))) : null)};
    },
    updateOne: async (filter, update) => {
        const user = users.get(String(filter._id));
        if (!user) return {matchedCount: 0};
        for (const [path, value] of Object.entries(update.$set ?? {})) {
            const [field, section] = path.split(".");
            assert.strictEqual(field, "syncGenerations");
            user.syncGenerations = {...user.syncGenerations, [section]: value};
        }
        return {matchedCount: 1};
    },
    updateMany: async (filter, update) => {
        assert.deepStrictEqual(update, {$unset: {syncGenerations: ""}});
        let modifiedCount = 0;
        for (const user of users.values()) if (user.syncGenerations) { delete user.syncGenerations; modifiedCount++; }
        return {modifiedCount};
    },
};
const userModelPath = require.resolve("./models/users");
require.cache[userModelPath] = {id: userModelPath, filename: userModelPath, loaded: true, exports: Users};
const {generationOf, rotateGeneration, dropAllGenerations} = require("./syncGeneration");
const {GENERATION_PATTERN} = require("./syncCursor");

test.beforeEach(() => {
    users.clear();
    users.set("u1", {_id: "u1"});
    users.set("u2", {_id: "u2"});
});

test("az első kérdésre megszületik — 22 base64url-karakter —, és utána ugyanaz marad", async () => {
    const first = await generationOf("u1", "quotes");
    assert.match(first, GENERATION_PATTERN);
    assert.strictEqual(await generationOf("u1", "quotes"), first);
});

test("szekciónként és felhasználónként külön generáció", async () => {
    const quotes = await generationOf("u1", "quotes");
    assert.notStrictEqual(await generationOf("u1", "to-dos"), quotes);
    assert.notStrictEqual(await generationOf("u2", "quotes"), quotes);
});

test("a forgatás új értéket ad — a régi kurzorok érvénytelenek", async () => {
    const before = await generationOf("u1", "quotes");
    const rotated = await rotateGeneration("u1", "quotes");
    assert.notStrictEqual(rotated, before);
    assert.strictEqual(await generationOf("u1", "quotes"), rotated);
});

test("a sérült (nem a várt alakú) tárolt generáció helyett új születik — a biztonságos irány", async () => {
    users.get("u1").syncGenerations = {quotes: "rövid"};
    const generation = await generationOf("u1", "quotes");
    assert.match(generation, GENERATION_PATTERN);
    assert.notStrictEqual(generation, "rövid");
});

test("az eldobás után mindenki új generációt kap", async () => {
    const before = [await generationOf("u1", "quotes"), await generationOf("u2", "quotes")];
    await dropAllGenerations();
    const after = [await generationOf("u1", "quotes"), await generationOf("u2", "quotes")];
    assert.ok(after.every((generation, index) => generation !== before[index]));
});

test("nem létező felhasználó: hiba, nem néma kitalált generáció", async () => {
    await assert.rejects(generationOf("nincs", "quotes"), /nem talált felhasználót/);
    await assert.rejects(rotateGeneration("nincs", "quotes"), /nem talált felhasználót/);
});
