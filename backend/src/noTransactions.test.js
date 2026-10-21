/* A TRANZAKCIÓS API TILOS — forrás-szken őr a backend termelő kódjára.

   MIÉRT. A FerretDB v2.7-ben a több-dokumentumos tranzakció nem létezik, de az API-ja nem is
   hibázik időben — MÉRVE (2026-10-05, eldobható adatbázisban): a „tranzakcióba" írt adat AZONNAL,
   tranzakció nélkül beíródik (kívülről a commit előtt is látszik), az abort NEM veszi vissza, és
   csak a `commitTransaction` bukik (`CommandNotFound`) — amikor az írások már megtörténtek. A
   `withTransaction` hibát dob, DE az írásai megmaradnak. Aki tehát atomitást várva használná, egy
   hibaüzenetet kapna, és újrapróbálna — miközben az első kísérlet minden írása már bent van.

   A több lépéses írásaink ezért tranzakció nélkül épülnek: sorrend-megtartó írási sorrend
   (ordering.js), a változás-számláló két léptetése (changes.js), a törlés szándék-naplója
   (deletions.js). Ez az őr azt zárja ki, hogy egy jövőbeli kód csendben a hamis biztonságot
   választhassa.

   A felismerő TISZTA (fs-mentes) függvény, kontrollal: a minta a tiltott alakokat felismeri, a
   bejárás pedig talál fájlokat — különben az őr üresen zöldülne (source-scanning-guards-two-shapes). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const TRANSACTION_API = /\b(?:startSession|startTransaction|withTransaction|commitTransaction|abortTransaction)\s*\(/;

function productionFiles(directory) {
    const out = [];
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) out.push(...productionFiles(full));
        else if (/\.[jt]s$/.test(entry.name) && !/\.test\.[jt]s$/.test(entry.name)) out.push(full);
    }
    return out;
}

test("a felismerő a tranzakciós hívásokat felismeri, a hasonló neveket nem (kontroll)", () => {
    for (const call of ["client.startSession()", "session.startTransaction()", "await session.withTransaction(async () => {})",
        "session.commitTransaction ()", "session.abortTransaction()"]) assert.ok(TRANSACTION_API.test(call), call);
    for (const other of ["const transaction = 1;", "// a commitTransaction nem létezik", "startSessionless()"]) {
        assert.ok(!TRANSACTION_API.test(other), other);
    }
});

test("a backend termelő kódja nem használ tranzakciós API-t", () => {
    const backend = path.join(__dirname, "..");
    const files = [...productionFiles(path.join(backend, "src")), ...productionFiles(path.join(backend, "scripts"))];
    assert.ok(files.length > 50, `csak ${files.length} fájlt találtam — elromlott a bejárás?`);
    const offenders = files.filter((file) => TRANSACTION_API.test(fs.readFileSync(file, "utf8")))
        .map((file) => path.relative(backend, file));
    assert.deepStrictEqual(offenders, [],
        "Tranzakciós API a kódban: a FerretDB-n ez csendben tranzakció NÉLKÜL ír, és csak a commit bukik — " +
        "l. ennek a fájlnak a fejlécét, és a több lépéses írásokat a sorrenddel / a szándék-naplóval védd.");
});
