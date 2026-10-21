/* Az IDŐBÉLYEGEK szabálya a szekció-modelleken.

   UPDATEDAT NINCS (E2EE.md 6.3/D7). Korábban minden modellnek kötelező, magától beálló
   `updatedAt`-je volt: a napi mentés ebből döntötte el, volt-e változás. Azóta a mentés a
   felhasználó változás-számlálójából dönt (src/changes.js), a szinkron pedig a dokumentumok
   változás-jeléből (`seq`, l. models/seq.test.js) — óra nélkül, és úgy, hogy az adatbázis-
   dumpból nem olvasható ki, MIKOR szerkesztettek egy elemet, csak az írások egymáshoz képesti
   sorrendje. Ez az őr derived (a modellek mappájából): egy új szekció se hozhassa vissza a
   mezőt, és vele az elemenkénti szerkesztési időt.

   A CREATEDAT NEM EGYSÉGES: a to-dónál nyílt, KÖTELEZŐ oszlop, az idézetnél az E2EE-átállással
   a TITKOSÍTOTT tartalmi blobba költözött (a kliens állítja, l. models/quotes.js) — a szervernek
   nincs is createdAt oszlopa. Ezért a createdAt-ellenőrzés modellenkénti.

   A validáció adatbázis NÉLKÜL fut (validateSync), tehát ez a teszt gyors és független a
   kapcsolattól. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {isModelFile} = require("../../scripts/exportSections");
const Todos = require("./todos");

const sections = fs.readdirSync(__dirname).filter(isModelFile).sort()
    .map((file) => [file, require(path.join(__dirname, file))])
    .filter(([, Model]) => typeof Model.exportName === "string" && Model.exportName.trim() !== "");

test("van legalább két szekció-modell (különben az őr üresen zöldülne)", () => {
    assert.ok(sections.length >= 2, `csak ${sections.length} szekció-modellt találtam`);
});

for (const [file, Model] of sections) {
    test(`${file}: nincs updatedAt — az elemenkénti szerkesztési idő nem kerül a tárba`, () => {
        assert.strictEqual(Model.schema.path("updatedAt"), undefined,
            "updatedAt a sémában: a változás-jel a seq (D7) — az időbélyeg a dumpból a szerkesztés idejét adná ki");
    });
}

// A to-do törzse — csak annyi mező, amennyi a séma required-jeit kielégíti.
const TODO_BODY = {user: "u1", title: "Cím", category: "otthon", color: "warning", order: 1, percentage: 0, seq: 1};

test("to-do: a createdAt magától beáll, ha nem adjuk meg", () => {
    const document = new Todos(TODO_BODY);

    assert.strictEqual(document.validateSync(), undefined);
    assert.ok(document.createdAt instanceof Date);
});

test("to-do: a createdAt kiürítése érvénytelen (a mező nem hazudhat üresen)", () => {
    assert.ok(new Todos({...TODO_BODY, createdAt: null}).validateSync()?.errors.createdAt);
});
