/* A PG_CRON FUTÁSI NAPLÓJÁNAK MEGŐRZÉSE (deploy/pg-cron-run-log-retention.sql) - az őr.

   A fájl egy adatbázisban, a postgres felhasználó nevében, naponta lefutó TÖRLÉST ütemez. Egy későbbi
   szerkesztés (más tábla, elírt feltétel, hiányzó WHERE) a Notes adatát is törölhetné - és ez semmilyen
   futásidejű hibát nem okozna, csak csendben adat tűnne el. Ezért a teszt pontosan kimondja, mit szabad:
   egyetlen ütemezés, egyetlen DELETE, kizárólag a cron.job_run_details táblából, kizárólag a 90 napnál
   régebbi sorokra (a user döntése, 2026-11-05). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const SQL = fs.readFileSync(path.join(__dirname, "../../deploy/pg-cron-run-log-retention.sql"), "utf8");
/* A kommentek nélküli, végrehajtandó rész. */
const statements = SQL.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n").trim();

test("egyetlen ütemezés: a nevesített feladat, naponta egyszer", () => {
    const calls = statements.match(/cron\.schedule\s*\(/g) ?? [];
    assert.strictEqual(calls.length, 1, "pontosan egy cron.schedule hívás");
    assert.match(statements, /^SELECT cron\.schedule\(\s*'notes_cron_run_log_retention',\s*'17 3 \* \* \*',/);
    assert.strictEqual((statements.match(/;/g) ?? []).length, 1, "egyetlen utasítás");
});

test("a feladat CSAK a futási naplóból, CSAK a 90 napnál régebbi sorokat törli", () => {
    const commands = [...statements.matchAll(/\$\$([\s\S]*?)\$\$/g)].map((match) => match[1]);
    assert.deepStrictEqual(commands, [
        "DELETE FROM cron.job_run_details WHERE end_time < now() - interval '90 days'",
    ]);
});

test("pozitív kontroll: egy másik táblát törlő változatot a fenti minta nem fogadna el", () => {
    /* Ha az ellenőrzés valaha üresen zöldellne (pl. a $$-kiolvasás elromlik), ez bukna. */
    const tampered = statements.replace("cron.job_run_details", "documentdb_data.documents_1");
    const commands = [...tampered.matchAll(/\$\$([\s\S]*?)\$\$/g)].map((match) => match[1]);
    assert.notDeepStrictEqual(commands, [
        "DELETE FROM cron.job_run_details WHERE end_time < now() - interval '90 days'",
    ]);
});
