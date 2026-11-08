/* AZ ÉLETJEL-SZKRIPT (deploy/health-check.sh) TESZTJE - a VALÓDI szkript, álcázott környezetben.

   A szkript élesben rootként, percenként fut a Pi-n (notes-health.timer): levelet küld, ha baj van,
   és ritkítva újraindítja az appot, ha az fut, de nem felel. 2026-11-05 óta az összeomlás is az ő
   dolga: a systemd állapotából (ActiveState, SubState, NRestarts) dönt, összeomlásnál EGY levelet
   küld, és szándékosan NEM indít újra kézzel (a systemd fokozatos újrapróbálkozását nullázná).

   A teszt a szkript egy MÁSOLATÁT futtatja egy ideiglenes könyvtárban:
     - a `systemctl`, a `curl` és a `journalctl` egy-egy álca a PATH elején: a hívásokat naplózzák,
       a választ környezeti változókból adják (a `systemctl show` szándékosan MÁS sorrendben írja a
       tulajdonságokat, mint ahogy kérték - a valódi is a saját sorrendjében írja);
     - a levélküldő (mail-lib.sh, a szkript mellől töltve) egy álca, ami a leveleket fájlba írja;
     - az állapot-könyvtárat és az üzemidő forrását a NOTES_HEALTH_STATE_DIR és a
       NOTES_HEALTH_UPTIME_FILE adja (élesben /run és /proc/uptime). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {fileTempDirs} = require("../src/test/tempDirs");

const SCRIPT = path.join(__dirname, "../../deploy/health-check.sh");
const UPTIME = 100000;            // az álca-gép üzemideje (s) - bármilyen vizsgált kornál nagyobb
const STABLE_AFTER = 3600;        // a szkript STABLE_AFTER-je (a "stabil" esetek széle)

const freshDir = fileTempDirs("health-check-");

function environment() {
    const dir = freshDir();
    const bin = path.join(dir, "bin");
    const state = path.join(dir, "state");
    fs.mkdirSync(bin);
    fs.mkdirSync(state);
    fs.copyFileSync(SCRIPT, path.join(dir, "health-check.sh"));
    fs.writeFileSync(path.join(dir, "uptime"), `${UPTIME}.00 ${UPTIME * 3}.00\n`);
    fs.writeFileSync(path.join(dir, "mail-lib.sh"),
        `load_mail_config() { echo load-mail-config >> "${dir}/calls"; return 0; }\n` +
        `send_mail() { printf '%s\\n' "$1" >> "${dir}/mails"; printf '%s' "$2" > "${dir}/last-mail"; return "\${FAKE_MAIL_RC:-0}"; }\n`);
    /* A RÉGI CSAPDA, élesítve: a szkript mellett egy health.env, ami BETÖLTÉSKOR (kódként futtatva)
       egy jelzőfájlt hozna létre. A szkript régen így töltötte be a levelezési adatait - és a fájl az
       `ubuntu` felhasználóé volt, a szkript pedig rootként fut (l. deploy/mail-lib.sh). */
    fs.writeFileSync(path.join(dir, "health.env"), `touch "${dir}/executed-health-env"\nSMTP_SERVER=x\n`);
    fs.writeFileSync(path.join(bin, "systemctl"), [
        "#!/bin/bash",
        `echo "$*" >> "${dir}/calls"`,
        'case "$*" in',
        '  is-active*) [ "$FAKE_ACTIVE" = active ]; exit $? ;;',
        '  *ActiveEnterTimestampMonotonic*) echo "$FAKE_STARTED_US" ;;',
        '  show*) echo "NRestarts=$FAKE_NRESTARTS"; echo "SubState=$FAKE_SUB"; echo "ActiveState=$FAKE_ACTIVE" ;;',
        "esac",
        "exit 0",
    ].join("\n") + "\n", {mode: 0o755});
    fs.writeFileSync(path.join(bin, "curl"), `#!/bin/bash\necho "curl" >> "${dir}/calls"\nprintf '%s' "$FAKE_HTTP"\n`, {mode: 0o755});
    fs.writeFileSync(path.join(bin, "journalctl"), `#!/bin/bash\necho "journalctl $*" >> "${dir}/calls"\n`, {mode: 0o755});
    return {dir, bin, state};
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const lines = (text) => text.split("\n").filter(Boolean);

/* Egy kör a szkriptből. `age` = mióta fut a mostani példány (s), a többi a systemd és az életjel. */
function run(env, {active = "active", sub = "running", restarts = 0, http = "200", age = 600, mailOk = true} = {}) {
    const result = spawnSync("bash", [path.join(env.dir, "health-check.sh")], {
        encoding: "utf8",
        env: {
            ...process.env,
            PATH: `${env.bin}:${process.env.PATH}`,
            NOTES_HEALTH_STATE_DIR: env.state,
            NOTES_HEALTH_UPTIME_FILE: path.join(env.dir, "uptime"),
            FAKE_ACTIVE: active, FAKE_SUB: sub, FAKE_NRESTARTS: String(restarts), FAKE_HTTP: http,
            FAKE_STARTED_US: String((UPTIME - age) * 1000000), FAKE_MAIL_RC: mailOk ? "0" : "1",
        },
    });
    assert.strictEqual(result.status, 0, `a szkript nem 0-val lépett ki:\n${result.stdout}\n${result.stderr}`);
    const calls = lines(read(path.join(env.dir, "calls")));
    return {
        mails: lines(read(path.join(env.dir, "mails"))),
        lastMail: read(path.join(env.dir, "last-mail")),
        restarted: calls.some((call) => call.startsWith("restart")),
        resetFailed: calls.some((call) => call.startsWith("reset-failed")),
        readJournal: calls.some((call) => call.startsWith("journalctl")),
        probed: calls.includes("curl"),
        seenRestarts: read(path.join(env.state, "notes-health.restarts")).trim(),
    };
}

test("kézzel leállított app (inactive): se levél, se újraindítás, se életjel-kérés", () => {
    const outcome = run(environment(), {active: "inactive", sub: "dead"});
    assert.deepStrictEqual(outcome.mails, []);
    assert.strictEqual(outcome.restarted, false);
    assert.strictEqual(outcome.probed, false);
});

test("egészséges, futó app: semmi", () => {
    const outcome = run(environment());
    assert.deepStrictEqual(outcome.mails, []);
    assert.strictEqual(outcome.restarted, false);
    assert.strictEqual(outcome.resetFailed, false);
});

test("fut, de nem felel: újraindítja és EGY levelet küld; a hűtési időn belül nem ismétli", () => {
    const env = environment();
    const first = run(env, {http: "500"});
    assert.strictEqual(first.restarted, true);
    assert.deepStrictEqual(first.mails, ["Notes: az app nem válaszol"]);
    const second = run(env, {http: "000"});
    assert.deepStrictEqual(second.mails, ["Notes: az app nem válaszol"]);
    assert.strictEqual(lines(read(path.join(env.dir, "calls"))).filter((call) => call.startsWith("restart")).length, 1);
});

test("újraindulási hurokban (auto-restart): EGY levél, és kézi újraindítás NINCS", () => {
    const env = environment();
    const first = run(env, {active: "activating", sub: "auto-restart", restarts: 3});
    assert.deepStrictEqual(first.mails, ["Notes: az app összeomlott, a systemd újraindítja"]);
    assert.strictEqual(first.restarted, false);
    assert.strictEqual(first.probed, false);
    const second = run(env, {active: "activating", sub: "auto-restart", restarts: 7});
    assert.deepStrictEqual(second.mails, ["Notes: az app összeomlott, a systemd újraindítja"]);
    assert.strictEqual(second.restarted, false);
});

test("az auto-restart alállapot magában is incidens, a számlálótól függetlenül", () => {
    const env = environment();
    fs.writeFileSync(path.join(env.state, "notes-health.restarts"), "3\n");
    const outcome = run(env, {active: "activating", sub: "auto-restart", restarts: 3});
    assert.deepStrictEqual(outcome.mails, ["Notes: az app összeomlott, a systemd újraindítja"]);
});

test("összeomlás utáni újraindulás közben (activating/start, a számláló nőtt): ugyanaz az EGY levél", () => {
    const env = environment();
    run(env);
    const outcome = run(env, {active: "activating", sub: "start", restarts: 1});
    assert.deepStrictEqual(outcome.mails, ["Notes: az app összeomlott, a systemd újraindítja"]);
    assert.strictEqual(outcome.restarted, false);
});

test("kézi indítás (activating/start, a számláló változatlan): nem riaszt, nem kérdez", () => {
    const outcome = run(environment(), {active: "activating", sub: "start"});
    assert.deepStrictEqual(outcome.mails, []);
    assert.strictEqual(outcome.probed, false);
});

test("failed: EGY levél, újraindítás nincs", () => {
    const env = environment();
    assert.deepStrictEqual(run(env, {active: "failed", sub: "failed", restarts: 9}).mails, ["Notes: az app leállt (failed)"]);
    const again = run(env, {active: "failed", sub: "failed", restarts: 9});
    assert.deepStrictEqual(again.mails, ["Notes: az app leállt (failed)"]);
    assert.strictEqual(again.restarted, false);
});

test("egyszeri összeomlás után már fut (a számláló nőtt): levél, és a következő kör nem ismétli", () => {
    const env = environment();
    run(env);
    const crashed = run(env, {restarts: 1});
    assert.deepStrictEqual(crashed.mails, ["Notes: az app összeomlott, de a systemd újraindította"]);
    assert.strictEqual(crashed.restarted, false);
    assert.strictEqual(crashed.seenRestarts, "1");
    assert.deepStrictEqual(run(env, {restarts: 1}).mails, ["Notes: az app összeomlott, de a systemd újraindította"]);
});

test('a hurok utáni helyreállás: CSAK a „rendben van" levél zárja, külön összeomlás-levél nincs', () => {
    const env = environment();
    run(env, {active: "activating", sub: "auto-restart", restarts: 3});
    const healed = run(env, {restarts: 4});
    assert.deepStrictEqual(healed.mails, ["Notes: az app összeomlott, a systemd újraindítja", "Notes: az app újra rendben van"]);
});

test("el nem küldött levél: a következő kör újrapróbálja (a riasztás nem vész el)", () => {
    const env = environment();
    run(env, {active: "activating", sub: "auto-restart", restarts: 2, mailOk: false});
    const retried = run(env, {active: "activating", sub: "auto-restart", restarts: 3});
    assert.deepStrictEqual(retried.mails, [
        "Notes: az app összeomlott, a systemd újraindítja", "Notes: az app összeomlott, a systemd újraindítja"]);
});

test("stabil működés után nullázza a systemd számlálóját (reset-failed), előtte nem", () => {
    const env = environment();
    run(env, {restarts: 2});
    const early = run(env, {restarts: 2, age: STABLE_AFTER - 1});
    assert.strictEqual(early.resetFailed, false);
    const stable = run(env, {restarts: 2, age: STABLE_AFTER});
    assert.strictEqual(stable.resetFailed, true);
    assert.strictEqual(stable.seenRestarts, "0");
});

test("egy el nem küldött összeomlás-levél nyomát nem nullázza el: előbb a levél, csak utána a nullázás", () => {
    const env = environment();
    run(env);
    const unsent = run(env, {restarts: 1, age: STABLE_AFTER + 100, mailOk: false});
    assert.strictEqual(unsent.resetFailed, false);
    assert.notStrictEqual(unsent.seenRestarts, "1");
    const sent = run(env, {restarts: 1, age: STABLE_AFTER + 160});
    assert.strictEqual(sent.resetFailed, false);
    assert.strictEqual(sent.seenRestarts, "1");
    assert.strictEqual(run(env, {restarts: 1, age: STABLE_AFTER + 220}).resetFailed, true);
});

test("a számláló csökkenése (kézi újraindítás után) nem összeomlás - de az UTÁNA jövő igen", () => {
    const env = environment();
    run(env, {restarts: 5});
    const reset = run(env, {restarts: 0});
    assert.deepStrictEqual(reset.mails, ["Notes: az app összeomlott, de a systemd újraindította"]);
    assert.strictEqual(reset.seenRestarts, "0");
    const crashedAgain = run(env, {restarts: 1});
    assert.strictEqual(crashedAgain.mails.length, 2);
});

test("az összeomlás-levélhez a naplót nem olvassa, és a levélben nincs belső részlet", () => {
    const outcome = run(environment(), {active: "activating", sub: "auto-restart", restarts: 3});
    assert.strictEqual(outcome.readJournal, false);
    assert.match(outcome.lastMail, /journalctl -u notes\.service -n 100/);
    assert.doesNotMatch(outcome.lastMail, /Error|EACCES|\/opt\//);
});

test("olvashatatlan állapot (üres válasz): kihagyja a kört, nem riaszt", () => {
    const outcome = run(environment(), {active: "", sub: ""});
    assert.deepStrictEqual(outcome.mails, []);
    assert.strictEqual(outcome.restarted, false);
});

test("a szkript mellől semmit nem tölt be kódként, a levelezési adatokat a közös betöltő hozza", () => {
    const env = environment();
    run(env, {active: "failed", sub: "failed"});
    assert.strictEqual(fs.existsSync(path.join(env.dir, "executed-health-env")), false,
        "a health.env lefutott - rootként ez jelszó nélküli root-jog annak, aki írhatja");
    assert.ok(lines(read(path.join(env.dir, "calls"))).includes("load-mail-config"));
});
