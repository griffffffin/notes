/* AZ IP-FIGYELŐ (deploy/wan-ip-watch.sh) TESZTJE - a VALÓDI szkript, álcázott környezetben.

   A szkript óránként lekérdezi a Pi publikus címét (dig), és levelet küld, ha megváltozott - enélkül
   a VPN némán elhalna. A teszt a szkript egy MÁSOLATÁT futtatja: a `dig` egy álca a PATH elején (a
   választ a FAKE_IP adja), a levélküldő (mail-lib.sh, a szkript mellől) egy álca, ami a leveleket
   fájlba írja, az állapotfájl helyét a WAN_IP_STATE adja.

   A fő szabály, amit őriz: az új címet CSAK a sikeres levél után jegyzi meg. Fordítva egy el nem
   ment levél után a változást már „látta" volna, és a riasztás némán elveszett volna. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {fileTempDirs} = require("../src/test/tempDirs");

const SCRIPT = path.join(__dirname, "../../deploy/wan-ip-watch.sh");

const freshDir = fileTempDirs("wan-ip-");

function environment() {
    const dir = freshDir();
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.copyFileSync(SCRIPT, path.join(dir, "wan-ip-watch.sh"));
    fs.writeFileSync(path.join(dir, "mail-lib.sh"),
        `load_mail_config() { echo load-mail-config >> "${dir}/calls"; return 0; }\n` +
        `send_mail() { printf '%s\\n' "$1" >> "${dir}/mails"; printf '%s' "$2" > "${dir}/last-mail"; return "\${FAKE_MAIL_RC:-0}"; }\n`);
    // A régi betöltés helye: ha a szkript ezt kódként futtatná, a jelzőfájl létrejönne.
    fs.writeFileSync(path.join(dir, "health.env"), `touch "${dir}/executed-health-env"\n`);
    fs.writeFileSync(path.join(bin, "dig"), '#!/bin/bash\nprintf "%s\\n" "$FAKE_IP"\n', {mode: 0o755});
    return {dir, state: path.join(dir, "state", "wan-ip")};
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const lines = (text) => text.split("\n").filter(Boolean);

function run(env, ip, {mailOk = true} = {}) {
    const result = spawnSync("bash", [path.join(env.dir, "wan-ip-watch.sh")], {
        encoding: "utf8",
        env: {
            PATH: `${path.join(env.dir, "bin")}:${process.env.PATH}`, HOME: env.dir,
            WAN_IP_STATE: env.state, FAKE_IP: ip, FAKE_MAIL_RC: mailOk ? "0" : "1",
        },
    });
    return {
        status: result.status,
        output: result.stdout + result.stderr,
        mails: lines(read(path.join(env.dir, "mails"))),
        body: read(path.join(env.dir, "last-mail")),
        saved: read(env.state).trim(),
    };
}

test("első futás: a címet elmenti, levelet nem küld", () => {
    const env = environment();
    const outcome = run(env, "203.0.113.7");
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.strictEqual(outcome.saved, "203.0.113.7");
    assert.deepStrictEqual(outcome.mails, []);
});

test("változatlan cím: nincs levél", () => {
    const env = environment();
    run(env, "203.0.113.7");
    const outcome = run(env, "203.0.113.7");
    assert.strictEqual(outcome.status, 0);
    assert.deepStrictEqual(outcome.mails, []);
});

test("megváltozott cím: egy levél az új címmel, és csak utána jegyzi meg", () => {
    const env = environment();
    run(env, "203.0.113.7");
    const outcome = run(env, "198.51.100.23");
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.deepStrictEqual(outcome.mails, ["Notes: MEGVÁLTOZOTT a publikus IP-cím"]);
    assert.match(outcome.body, /Régi: {2}203\.0\.113\.7\n {2}Új: {4}198\.51\.100\.23/);
    assert.strictEqual(outcome.saved, "198.51.100.23");
});

test("ha a levél nem megy el: hibával lép ki, a régi címet tartja, és a következő futás újrapróbálja", () => {
    const env = environment();
    run(env, "203.0.113.7");

    const failed = run(env, "198.51.100.23", {mailOk: false});
    assert.strictEqual(failed.status, 1, "a sikertelen futás hibával lép ki");
    assert.strictEqual(failed.saved, "203.0.113.7", "a változást NEM nyelte le");

    const retried = run(env, "198.51.100.23");
    assert.strictEqual(retried.status, 0);
    assert.deepStrictEqual(retried.mails, ["Notes: MEGVÁLTOZOTT a publikus IP-cím", "Notes: MEGVÁLTOZOTT a publikus IP-cím"]);
    assert.strictEqual(retried.saved, "198.51.100.23");
});

test("értelmetlen DNS-válasz: nem változás, nincs levél, az állapot marad", () => {
    const env = environment();
    run(env, "203.0.113.7");
    const outcome = run(env, ";; connection timed out; no servers could be reached");
    assert.strictEqual(outcome.status, 0);
    assert.deepStrictEqual(outcome.mails, []);
    assert.strictEqual(outcome.saved, "203.0.113.7");
});

test("a szkript mellől semmit nem tölt be kódként, a levelezési adatokat a közös betöltő hozza", () => {
    const env = environment();
    run(env, "203.0.113.7");
    assert.strictEqual(fs.existsSync(path.join(env.dir, "executed-health-env")), false);
    assert.ok(lines(read(path.join(env.dir, "calls"))).includes("load-mail-config"));
});
