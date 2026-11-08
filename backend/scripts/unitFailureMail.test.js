/* A HIBALEVÉL-KÜLDŐ (deploy/unit-failure-mail.sh) ÉS A BEKÖTÉSE A MENTÉS-UNITOKBA.

   A szkriptet a systemd indítja (OnFailure=), amikor egy figyelt unit véglegesen elhasalt, és a
   kiváltó futásról MONITOR_* változókban szól (MÉRVE). A teszt a VALÓDI szkript egy
   másolatát futtatja: a levélküldő (mail-lib.sh) egy álca, ami a leveleket fájlba írja, a
   `journalctl` egy álca a PATH elején, ami csak feljegyzi, ha valaki meghívta (a levélbe napló nem
   kerülhet, tehát meg sem hívhatja).

   A bekötés-tesztek a deploy/ unit-fájljait olvassák: egy elmaradt OnFailure= vagy RestartMode=
   semmilyen hibát nem okoz - csak a riasztás marad el, vagy kilencszer jön. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {spawnSync} = require("node:child_process");
const {fileTempDirs} = require("../src/test/tempDirs");

const DEPLOY = path.join(__dirname, "../../deploy");
const SCRIPT = path.join(DEPLOY, "unit-failure-mail.sh");
const INVOCATION = "c6f58658753d403db678f722daeef5b9";

const freshDir = fileTempDirs("failure-mail-");

function environment() {
    const dir = freshDir();
    const bin = path.join(dir, "bin");
    fs.mkdirSync(bin);
    fs.copyFileSync(SCRIPT, path.join(dir, "unit-failure-mail.sh"));
    fs.writeFileSync(path.join(dir, "mail-lib.sh"),
        `load_mail_config() { echo load-mail-config >> "${dir}/calls"; return 0; }\n` +
        `send_mail() { printf '%s\\n' "$1" >> "${dir}/mails"; printf '%s' "$2" > "${dir}/last-mail"; return "\${FAKE_MAIL_RC:-0}"; }\n`);
    // A régi csapda: ha a szkript a mellette lévő env-fájlt kódként töltené be, ez lefutna.
    fs.writeFileSync(path.join(dir, "health.env"), `touch "${dir}/executed-health-env"\n`);
    fs.writeFileSync(path.join(bin, "journalctl"), `#!/bin/bash\necho "journalctl $*" >> "${dir}/calls"\n`, {mode: 0o755});
    return {dir, bin};
}

const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
const lines = (text) => text.split("\n").filter(Boolean);

function run(env, args, vars = {}, {mailOk = true} = {}) {
    const result = spawnSync("bash", [path.join(env.dir, "unit-failure-mail.sh"), ...args], {
        encoding: "utf8",
        env: {PATH: `${env.bin}:${process.env.PATH}`, HOME: env.dir, FAKE_MAIL_RC: mailOk ? "0" : "1", ...vars},
    });
    return {
        status: result.status,
        output: result.stdout + result.stderr,
        subjects: lines(read(path.join(env.dir, "mails"))),
        body: read(path.join(env.dir, "last-mail")),
        calls: lines(read(path.join(env.dir, "calls"))),
    };
}

const exportFailure = {
    MONITOR_UNIT: "notes-export.service", MONITOR_SERVICE_RESULT: "exit-code",
    MONITOR_EXIT_STATUS: "1", MONITOR_INVOCATION_ID: INVOCATION,
};

test("a napi mentés tartós hibája: EGY levél a unittal, az okkal és a pontos napló-paranccsal", () => {
    const env = environment();
    const outcome = run(env, ["notes-export"], exportFailure);
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.deepStrictEqual(outcome.subjects, ["Notes: hibával leállt - a napi mentés (JSON-export)"]);
    assert.match(outcome.body, /Hibával leállt: a napi mentés \(JSON-export\) \(notes-export\.service\)\./);
    assert.match(outcome.body, /kilépési kód: 1/);
    assert.ok(outcome.body.includes(`journalctl _SYSTEMD_INVOCATION_ID=${INVOCATION} + INVOCATION_ID=${INVOCATION} --no-pager`));
    assert.match(outcome.body, /újrapróbálta/);
    assert.match(outcome.body, /sudo systemctl reset-failed notes-export\.service\n {2}sudo systemctl start notes-export\.service/);
});

test("időtúllépés: az ok a jel nevével", () => {
    const outcome = run(environment(), ["notes-export"],
        {...exportFailure, MONITOR_SERVICE_RESULT: "timeout", MONITOR_EXIT_STATUS: "TERM"});
    assert.match(outcome.body, /túllépte az időkorlátot.*jel: TERM/);
});

test("a napi teljes mentés: más megnevezés, és nincs újrapróba-mondat (az a unit nem próbál újra)", () => {
    const outcome = run(environment(), ["notes-backup"],
        {MONITOR_UNIT: "notes-backup.service", MONITOR_SERVICE_RESULT: "exit-code", MONITOR_EXIT_STATUS: "2"});
    assert.deepStrictEqual(outcome.subjects, ["Notes: hibával leállt - a napi teljes mentés (pg_dump)"]);
    assert.doesNotMatch(outcome.body, /újrapróbálta/);
    assert.match(outcome.body, /journalctl -u notes-backup\.service -n 50 --no-pager/, "azonosító nélkül a unitra szűr");
});

test("kézi indítás (a systemd nem adott MONITOR_* változót): PRÓBA-levél", () => {
    const outcome = run(environment(), ["proba"]);
    assert.strictEqual(outcome.status, 0, outcome.output);
    assert.deepStrictEqual(outcome.subjects, ["Notes: PRÓBA - hibalevél (proba.service)"]);
    assert.match(outcome.body, /PRÓBA-levél/);
});

test("a levélbe nem kerül napló: a szkript a journalt meg sem hívja, és a mellette lévő fájlt nem futtatja", () => {
    const env = environment();
    run(env, ["notes-export"], exportFailure);
    const calls = lines(read(path.join(env.dir, "calls")));
    assert.ok(!calls.some((call) => call.startsWith("journalctl")), calls.join("\n"));
    assert.ok(calls.includes("load-mail-config"), "a levelezési adatok a közös betöltőből jönnek");
    assert.strictEqual(fs.existsSync(path.join(env.dir, "executed-health-env")), false);
});

test("a systemd-értékek alakra szűrve kerülnek a levélbe: sortörés, pontosvessző, perjel kimarad", () => {
    // A systemd ilyet nem ad - a szűrés a második zár, ha egyszer mégis más alakú érték jönne.
    const outcome = run(environment(), ["notes-export"], {
        MONITOR_UNIT: "notes-export.service\nBcc: valaki@example.com",
        MONITOR_SERVICE_RESULT: "exit-code",
        MONITOR_EXIT_STATUS: "1; rm -rf /",
        MONITOR_INVOCATION_ID: "nem-hexa;/",
    });
    assert.doesNotMatch(outcome.body, /\nBcc:|; rm|-rf \/|nem-hexa/);
    assert.match(outcome.body, /kilépési kód: 1rmrf\)/);
    assert.match(outcome.body, /journalctl -u notes-export\.serviceBcc:valaki@example\.com -n 50/,
        "a csonka azonosító helyett a unitra szűr");
});

test("ha a levél nem megy el, hibával lép ki (a kezelő unitja bukott lesz)", () => {
    const outcome = run(environment(), ["notes-export"], exportFailure, {mailOk: false});
    assert.strictEqual(outcome.status, 1);
    assert.match(outcome.output, /NEM ment el/);
});

test("ismeretlen unit: a neve egyszer szerepel, és a megnevezés maga a név", () => {
    const outcome = run(environment(), ["valami"],
        {MONITOR_UNIT: "valami.service", MONITOR_SERVICE_RESULT: "exit-code", MONITOR_EXIT_STATUS: "1"});
    assert.deepStrictEqual(outcome.subjects, ["Notes: hibával leállt - valami.service"]);
    assert.match(outcome.body, /^Hibával leállt: valami\.service\.\n/);
});

test("unit-név nélkül nem küld levelet", () => {
    const outcome = run(environment(), []);
    assert.strictEqual(outcome.status, 2);
    assert.deepStrictEqual(outcome.subjects, []);
});

/* ---- a bekötés: a unit-fájlok ---- */

/* Egy systemd unit-fájl szakaszai: {Unit: {OnFailure: [...]}, Service: {...}}. A kulcs több értéket
   is kaphat (a systemd is így olvassa), a megjegyzés (#, ;) kimarad. */
function unitFile(name) {
    const sections = {};
    let current = null;
    for (const raw of fs.readFileSync(path.join(DEPLOY, name), "utf8").split("\n")) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
        const header = line.match(/^\[(.+)\]$/);
        if (header) { current = sections[header[1]] = {}; continue; }
        const eq = line.indexOf("=");
        if (current && eq > 0) (current[line.slice(0, eq)] ??= []).push(line.slice(eq + 1));
    }
    return sections;
}

test("mindkét mentés-unit hiba esetén a hibalevél-küldőt indítja (OnFailure=)", () => {
    for (const name of ["notes-export.service", "notes-backup.service"]) {
        assert.deepStrictEqual(unitFile(name).Unit.OnFailure, ["notes-unit-failure-mail@%N.service"], name);
    }
});

test("az újrapróbáló napi mentés RestartMode=direct - különben minden próba után levél menne", () => {
    const service = unitFile("notes-export.service").Service;
    assert.deepStrictEqual(service.Restart, ["on-failure"]);
    assert.deepStrictEqual(service.RestartMode, ["direct"]);
});

test("a megakadt mentés is hiba: mindkét mentés-unitnak van indítási időkorlátja", () => {
    for (const name of ["notes-export.service", "notes-backup.service"]) {
        assert.ok(unitFile(name).Service.TimeoutStartSec?.length === 1, name);
    }
});

test("a hibalevél-küldő unit: a telepített szkriptet futtatja, nem rootként, a levelezési adatokat a systemd-től kapja", () => {
    const service = unitFile("notes-unit-failure-mail@.service").Service;
    assert.deepStrictEqual(service.ExecStart, ["/usr/local/sbin/notes-unit-failure-mail.sh %i"]);
    assert.deepStrictEqual(service.DynamicUser, ["yes"]);
    assert.deepStrictEqual(service.ImportCredential, ["smtp"]);
    assert.strictEqual(service.User, undefined);
});

test("minden levélküldő unit a systemd-től kapja a levelezési adatokat", () => {
    for (const name of ["notes-health.service", "notes-error-digest.service", "notes-wan-ip.service"]) {
        assert.deepStrictEqual(unitFile(name).Service.ImportCredential, ["smtp"], name);
    }
});
