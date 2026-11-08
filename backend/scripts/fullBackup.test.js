/* A NAPI TELJES MENTÉS (deploy/full-backup.sh) TESZTJE - a VALÓDI szkript, álcázott környezetben.

   A szkript élesben a `postgres` felhasználóként, naponta 01:00-kor fut (notes-backup.timer): pg_dump →
   gzip → ép-ellenőrzés → a helyére tétel → 30 napos megőrzés. A teszt a szkript egy MÁSOLATÁT futtatja,
   amelyben a BACKUP_DIR egy ideiglenes könyvtárra mutat; a `pg_dump` egy álca a PATH elején (a
   kimenetét és a kilépési kódját környezeti változók adják).

   Amit őriz - mind olyan hiba, amitől a mentés NÉMÁN rossz lenne:
     - a félbeszakadt dump (a pg_dump hibával áll le, vagy a vége hiányzik) nem kerül a helyére, és
       miatta a régi mentés sem törlődik (korábban a gzip sikere elfedte a pg_dump hibáját);
     - a fájlnév a lezárt nap (tegnap) dátuma, mint a napi JSON-exportnál;
     - meglévő mentést nem ír felül (az egy mentés törlése volna);
     - a megőrzés csak a 30 napnál régebbit viszi, és csak sikeres mentés után. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync, execFileSync} = require("node:child_process");
const {fileTempDirs} = require("../src/test/tempDirs");

const SCRIPT = path.join(__dirname, "../../deploy/full-backup.sh");
/* Az álca-dump tömöríthetetlen tartalommal: a szkript a 1 KB alatti gzip-fájlt „gyanúsan apró"-nak veszi. */
const COMPLETE = "-- PostgreSQL database dump\nCREATE TABLE x ();\n" + require("node:crypto").randomBytes(3000).toString("base64") +
    "\n-- PostgreSQL database dump complete\n";

const freshDir = fileTempDirs("full-backup-");

function environment() {
    const dir = freshDir();
    const bin = path.join(dir, "bin");
    const backups = path.join(dir, "full");
    fs.mkdirSync(bin);
    fs.mkdirSync(backups);
    const source = fs.readFileSync(SCRIPT, "utf8");
    assert.match(source, /^BACKUP_DIR=\/opt\/backups\/notes\/full$/m, "a szkript mentés-könyvtára");
    fs.writeFileSync(path.join(dir, "full-backup.sh"), source.replace(/^BACKUP_DIR=.*$/m, `BACKUP_DIR=${backups}`));
    /* Az álca a kapott argumentumokat is feljegyzi (soronként egyet), hogy a pg_dump hívása ellenőrizhető legyen. */
    fs.writeFileSync(path.join(bin, "pg_dump"),
        '#!/bin/bash\nprintf "%s\\n" "$@" > "$FAKE_DUMP_ARGS"\nprintf "%s" "$FAKE_DUMP"\nexit "${FAKE_DUMP_RC:-0}"\n', {mode: 0o755});
    return {dir, bin, backups, args: path.join(dir, "pg_dump-args")};
}

function run(env, {dump = COMPLETE, rc = 0} = {}) {
    const result = spawnSync("bash", [path.join(env.dir, "full-backup.sh")], {
        encoding: "utf8",
        env: {PATH: `${env.bin}:${process.env.PATH}`, HOME: env.dir, FAKE_DUMP: dump, FAKE_DUMP_RC: String(rc), FAKE_DUMP_ARGS: env.args},
    });
    return {status: result.status, output: result.stdout + result.stderr, files: fs.readdirSync(env.backups).sort()};
}

test("a pg_dump a teljes adatbázist menti, csak a pg_cron futási naplójának ADATA marad ki", () => {
    const env = environment();
    const outcome = run(env);
    assert.strictEqual(outcome.status, 0, outcome.output);
    const args = fs.readFileSync(env.args, "utf8").split("\n").filter(Boolean);
    /* A kizárás pontosan erre az egy táblára szól, és csak az ADATÁRA (a --exclude-table a szerkezetét is
       kivenné); más kizárás, szűkítés (pl. --schema, --table, --data-only) nincs. */
    assert.deepStrictEqual(args, ["-d", "postgres", "--exclude-table-data=cron.job_run_details"]);
});

const yesterday = () => execFileSync("date", ["-d", `${execFileSync("date", ["+%F"]).toString().trim()} 12:00 1 day ago`, "+%F"]).toString().trim();
const ageFile = (file, days) => { const t = Date.now() / 1000 - days * 86400; fs.utimesSync(file, t, t); };

test("ép dump: a lezárt nap (tegnap) nevével, 640-es joggal kerül a helyére, félkész fájl nem marad", () => {
    const env = environment();
    const outcome = run(env);
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.deepStrictEqual(outcome.files, [`postgres-${yesterday()}.sql.gz`]);
    const file = path.join(env.backups, outcome.files[0]);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o640);
    assert.strictEqual(execFileSync("gzip", ["-dc", file]).toString(), COMPLETE);
});

test("ha a pg_dump hibával áll le: nincs új mentés, nincs félkész fájl, a szkript hibával lép ki", () => {
    const env = environment();
    const outcome = run(env, {dump: COMPLETE.slice(0, 2000), rc: 1});
    assert.notStrictEqual(outcome.status, 0);
    assert.deepStrictEqual(outcome.files, []);
});

test("ha a dump vége hiányzik (a pg_dump nem jutott el a lezáró sorig): nem tartja meg", () => {
    const env = environment();
    const outcome = run(env, {dump: COMPLETE.replace("-- PostgreSQL database dump complete\n", "")});
    assert.notStrictEqual(outcome.status, 0);
    assert.match(outcome.output, /hiányos/);
    assert.deepStrictEqual(outcome.files, []);
});

test("meglévő mentést nem ír felül: az új az időpontjával a neve mellett születik", () => {
    const env = environment();
    const first = run(env);
    const original = fs.readFileSync(path.join(env.backups, first.files[0]));
    const second = run(env, {dump: COMPLETE.replace("CREATE TABLE x", "CREATE TABLE y")});
    assert.strictEqual(second.status, 0, second.output);
    assert.strictEqual(second.files.length, 2);
    const added = second.files.filter((name) => name !== first.files[0]);
    assert.strictEqual(added.length, 1);
    assert.match(added[0], new RegExp(`^postgres-${yesterday()}-\\d{6}\\.sql\\.gz$`));
    assert.deepStrictEqual(fs.readFileSync(path.join(env.backups, first.files[0])), original, "az első mentés érintetlen");
});

test("megőrzés: sikeres mentés után a 30 napnál régebbi törlődik, a fiatalabb és a más nevű marad", () => {
    const env = environment();
    for (const [name, days] of [["postgres-2020-01-01.sql.gz", 40], ["postgres-2020-01-02.sql.gz", 20], ["jegyzet.txt", 40]]) {
        fs.writeFileSync(path.join(env.backups, name), "x");
        ageFile(path.join(env.backups, name), days);
    }
    const outcome = run(env);
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.deepStrictEqual(outcome.files, ["jegyzet.txt", "postgres-2020-01-02.sql.gz", `postgres-${yesterday()}.sql.gz`].sort());
});

test("sikertelen mentésnél a régi mentés NEM törlődik", () => {
    const env = environment();
    const old = path.join(env.backups, "postgres-2020-01-01.sql.gz");
    fs.writeFileSync(old, "x");
    ageFile(old, 40);
    const outcome = run(env, {rc: 1});
    assert.notStrictEqual(outcome.status, 0);
    assert.deepStrictEqual(outcome.files, ["postgres-2020-01-01.sql.gz"]);
});
