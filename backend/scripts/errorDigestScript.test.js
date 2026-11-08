/* A HETI NAPLÓ-ÖSSZEFOGLALÓ SZKRIPTJE (deploy/error-digest.sh) - a VALÓDI szkript, álcázott
   környezetben. (Az aggregáló Node-részét az errorDigest.test.js teszteli.)

   A szkript ROOTKÉNT fut (más egység naplóját olvassa), az aggregáló viszont a repó része, amit az
   `ubuntu` írhat. Rootként futtatva a repó írási joga hetente root-joggá válna (MÉRVE, 2026-11-05),
   ezért az aggregálót a setpriv indítja: az app felhasználójaként, kiürített környezettel, csoportok
   és jog-szerzés nélkül. Ez a teszt azt őrzi, hogy ez így is maradjon.

   Álcák a PATH elején: a `journalctl` (néhány sor), a `setpriv` (feljegyzi az argumentumait és a
   stdin-jét, majd egy kész összefoglalót ad vissza - a valódi aggregálót nem indítja, a teszt nem
   függ a /opt-tól). A levélküldő (mail-lib.sh, a szkript mellől) a leveleket fájlba írja. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {fileTempDirs} = require("../src/test/tempDirs");

const SCRIPT = path.join(__dirname, "../../deploy/error-digest.sh");
const JOURNAL_JSON = '{"MESSAGE":"[ctx=quotes] valami"}';

const freshDir = fileTempDirs("error-digest-");

function environment() {
    const dir = freshDir();
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.copyFileSync(SCRIPT, path.join(dir, "error-digest.sh"));
    fs.writeFileSync(path.join(dir, "mail-lib.sh"),
        `load_mail_config() { echo load-mail-config >> "${dir}/calls"; return 0; }\n` +
        `send_mail() { printf '%s\\n' "$1" >> "${dir}/mails"; printf '%s' "$2" > "${dir}/last-mail"; return 0; }\n`);
    fs.writeFileSync(path.join(dir, "health.env"), `touch "${dir}/executed-health-env"\n`);
    fs.writeFileSync(path.join(bin, "journalctl"), [
        "#!/bin/bash",
        'case "$*" in',
        `  *"-o json"*) echo '${JOURNAL_JSON}' ;;`,
        "  *) printf 'egy\\nketto\\n' ;;",
        "esac",
    ].join("\n") + "\n", {mode: 0o755});
    fs.writeFileSync(path.join(bin, "setpriv"), [
        "#!/bin/bash",
        `printf '%s\\n' "$*" >> "${dir}/setpriv-args"`,
        `cat > "${dir}/setpriv-stdin"`,
        '[ "${FAKE_DIGEST_FAIL:-0}" = 1 ] && exit 1',
        "echo KESZ-OSSZEFOGLALO",
    ].join("\n") + "\n", {mode: 0o755});
    return {dir, bin};
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");

function run(env, {digestFails = false} = {}) {
    const result = spawnSync("bash", [path.join(env.dir, "error-digest.sh")], {
        encoding: "utf8",
        env: {PATH: `${env.bin}:${process.env.PATH}`, HOME: env.dir, FAKE_DIGEST_FAIL: digestFails ? "1" : "0"},
    });
    return {
        status: result.status,
        output: result.stdout + result.stderr,
        setprivArgs: read(path.join(env.dir, "setpriv-args")).trim(),
        setprivStdin: read(path.join(env.dir, "setpriv-stdin")).trim(),
        body: read(path.join(env.dir, "last-mail")),
        calls: read(path.join(env.dir, "calls")),
    };
}

test("az aggregálót a setpriv indítja: notes felhasználó, kiürített környezet, csoportok és jog-szerzés nélkül", () => {
    const outcome = run(environment());
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.match(outcome.setprivArgs,
        /^--reuid=notes --regid=notes --clear-groups --no-new-privs --reset-env \/usr\/bin\/node \/opt\/notes\/backend\/scripts\/errorDigest\.js 2 2 \d{4}-\d{2}-\d{2} - \d{4}-\d{2}-\d{2}$/);
    assert.strictEqual(outcome.setprivStdin, JOURNAL_JSON, "az aggregáló csak a napló err-sorait kapja");
    assert.strictEqual(outcome.body.trim(), "KESZ-OSSZEFOGLALO");
});

test("ha az aggregálás nem sikerül, akkor is küld - a hiányt kimondva", () => {
    const outcome = run(environment(), {digestFails: true});
    assert.match(outcome.body, /nem készült el/);
});

test("a szkript mellől semmit nem tölt be kódként, a levelezési adatokat a közös betöltő hozza", () => {
    const env = environment();
    const outcome = run(env);
    assert.strictEqual(fs.existsSync(path.join(env.dir, "executed-health-env")), false);
    assert.match(outcome.calls, /load-mail-config/);
});
