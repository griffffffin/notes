/* A VÁLTOZÁS-JEL (`seq`) SÉMA-ŐRE — MINDEN szekció-modellben, a modellek mappájából
   felderítve (derived), nem kézi listából.

   MIÉRT KELL. A `seq` a szinkron alapja (E2EE.md 6.4): a kliens azt kérdezi, „mi változott X
   óta", és a szerver a seq-ablakából válaszol. Egy szekció-modell, amelynek a sémájából
   hiányzik a `seq`, NEM hibázna: a Mongoose a sémában nem szereplő mezőt íráskor CSENDBEN
   eldobja (MÉRVE 2026-10-05, mongoose 8.24: létrehozáskor és módosításkor is), tehát a
   szekció elemei seq nélkül íródnának, és a szinkron SOHA nem adná ki őket — üres, de hibátlan
   válaszokkal. Ez az őr ezt a néma kimaradást teszi hangossá, a commitnál.

   A szekció-lista a modellek nyilatkozatából jön (exportName szöveg = szekció), a fájl-
   felderítés a napi exportéval közös (isModelFile) — mint az itemQuota.test.js-ben. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {isModelFile} = require("../../scripts/exportSections");

const sections = fs.readdirSync(__dirname).filter(isModelFile).sort()
    .map((file) => [file, require(path.join(__dirname, file))])
    .filter(([, Model]) => typeof Model.exportName === "string" && Model.exportName.trim() !== "");

test("van legalább két szekció-modell (különben az őr üresen zöldülne)", () => {
    assert.ok(sections.length >= 2, `csak ${sections.length} szekció-modellt találtam`);
});

for (const [file, Model] of sections) {
    test(`${file}: a seq kötelező szám-mező a sémában`, () => {
        const seq = Model.schema.path("seq");
        assert.ok(seq, "nincs seq a sémában — a Mongoose íráskor csendben eldobná, és a szinkron sosem adná ki az elemet");
        assert.strictEqual(seq.instance, "Number");
        assert.strictEqual(seq.isRequired, true);
    });

    test(`${file}: a seq csak pozitív biztonságos egész lehet`, () => {
        // Csak a seq hibáját nézzük: a többi kötelező mező hiánya itt nem számít.
        for (const valid of [1, 2, Number.MAX_SAFE_INTEGER]) {
            assert.strictEqual(new Model({seq: valid}).validateSync()?.errors.seq, undefined, String(valid));
        }
        for (const invalid of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
            assert.ok(new Model({seq: invalid}).validateSync()?.errors.seq, String(invalid));
        }
    });

    test(`${file}: van {user, seq} index (a szinkron seq-ablakaihoz)`, () => {
        /* Index nélkül minden szinkron-lap a teljes collection átfésülése volna. A mezősorrend
           számít: a {user, seq} szolgálja ki a „felhasználó + seq-tartomány" kérdést. */
        const indexed = Model.schema.indexes().some(([fields]) => JSON.stringify(fields) === JSON.stringify({user: 1, seq: 1}));
        assert.ok(indexed, "hiányzik a {user: 1, seq: 1} index");
    });
}
