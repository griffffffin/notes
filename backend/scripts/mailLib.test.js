/* A KÖZÖS LEVÉLKÜLDŐ BETÖLTŐJE (deploy/mail-lib.sh, load_mail_config) - a VALÓDI fájl, bashből.

   A levelezési adatokat rootként futó szkriptek is betöltik (életjel, heti összefoglaló). Régen
   `set -a; . health.env`-vel, vagyis KÓDKÉNT futtatták a fájlt, ami az `ubuntu` felhasználóé volt:
   aki azt írhatta, az rootként futtathatott bármit (MÉRVE, 2026-11-05). Ezek a tesztek azt
   rögzítik, hogy a betöltő a fájlt csak ADATKÉNT olvassa: öt engedélyezett kulcs, szó szerinti
   értékek, semmi végrehajtás, semmi exportálás. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {spawnSync} = require("node:child_process");

const MAIL_LIB = path.join(__dirname, "../../deploy/mail-lib.sh");

/* Egy bash-futás: betölti a mail-lib-et, lefuttatja a `script`-et, és visszaadja a kimenetet. A
   környezetből csak a PATH és a HOME jön át (meg amit a teszt kér), hogy a gép saját változói ne
   szóljanak bele. */
function bash(script, env = {}) {
    const result = spawnSync("bash", ["-c", `. "$MAIL_LIB"\n${script}`], {
        encoding: "utf8",
        env: {PATH: process.env.PATH, HOME: os.tmpdir(), MAIL_LIB, ...env},
    });
    return {status: result.status, stdout: result.stdout, stderr: result.stderr};
}

function configFile(content) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-lib-"));
    const file = path.join(dir, "notes-mail");
    fs.writeFileSync(file, content);
    return {dir, file};
}

const PRINT = 'for k in SMTP_SERVER SMTP_PORT SENDER_EMAIL SENDER_PASSWORD RECIPIENT_EMAIL; do printf "%s=[%s]\\n" "$k" "${!k-NINCS}"; done';

test("az értékeket SZÓ SZERINT veszi át: idézőjel, $, szóköz és \\ is az érték része", () => {
    const {file} = configFile([
        "SMTP_SERVER=smtp.example.com",
        "SMTP_PORT=587",
        "SENDER_EMAIL=kuldo@example.com",
        'SENDER_PASSWORD=ab cd "x" $HOME \\n',
        "RECIPIENT_EMAIL=cimzett@example.com",
    ].join("\n") + "\n");
    const {status, stdout} = bash(`load_mail_config "${file}"; echo "rc=$?"; ${PRINT}`);
    assert.strictEqual(status, 0);
    assert.match(stdout, /rc=0/);
    assert.match(stdout, /SMTP_SERVER=\[smtp\.example\.com\]/);
    assert.match(stdout, /SMTP_PORT=\[587\]/);
    assert.ok(stdout.includes('SENDER_PASSWORD=[ab cd "x" $HOME \\n]'), stdout);
    assert.match(stdout, /RECIPIENT_EMAIL=\[cimzett@example\.com\]/);
});

test("a fájl tartalmát NEM futtatja: se parancs-behelyettesítés, se önálló parancssor", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mail-lib-"));
    const file = path.join(dir, "notes-mail");
    fs.writeFileSync(file, [
        `SMTP_SERVER=$(touch "${dir}/executed-substitution")`,
        `touch "${dir}/executed-line"`,
        `SENDER_EMAIL=\`touch "${dir}/executed-backtick"\``,
    ].join("\n") + "\n");
    const {stdout} = bash(`load_mail_config "${file}"; ${PRINT}`);
    for (const marker of ["executed-substitution", "executed-line", "executed-backtick"]) {
        assert.strictEqual(fs.existsSync(path.join(dir, marker)), false, `lefutott: ${marker}`);
    }
    assert.ok(stdout.includes(`SMTP_SERVER=[$(touch "${dir}/executed-substitution")]`), "az érték szó szerint");
});

test("csak az öt engedélyezett kulcsot állítja be - a PATH, LD_PRELOAD, BASH_ENV és a mintás kulcs kimarad", () => {
    const {file} = configFile([
        "PATH=/gonosz",
        "LD_PRELOAD=/gonosz.so",
        "BASH_ENV=/gonosz.sh",
        "SMTP_*=minta",
        "SMTP_SERVER SMTP_PORT=szokozos",
        "MAIL_CONFIG_KEYS=PATH",
    ].join("\n") + "\n");
    const {stdout} = bash(`load_mail_config "${file}"; echo "PATH=[$PATH]"; echo "LD_PRELOAD=[\${LD_PRELOAD-NINCS}]"; echo "BASH_ENV=[\${BASH_ENV-NINCS}]"; echo "KEYS=[$MAIL_CONFIG_KEYS]"; ${PRINT}`);
    assert.ok(stdout.includes(`PATH=[${process.env.PATH}]`), "a PATH változatlan");
    assert.match(stdout, /LD_PRELOAD=\[NINCS\]/);
    assert.match(stdout, /BASH_ENV=\[NINCS\]/);
    assert.match(stdout, /KEYS=\[SMTP_SERVER SMTP_PORT SENDER_EMAIL SENDER_PASSWORD RECIPIENT_EMAIL\]/);
    assert.match(stdout, /SMTP_SERVER=\[NINCS\]/);
    assert.match(stdout, /SMTP_PORT=\[NINCS\]/);
});

test("nem exportál: a gyermekfolyamat nem látja a jelszót", () => {
    const {file} = configFile("SENDER_PASSWORD=titok\n");
    const {stdout} = bash(`load_mail_config "${file}"; echo "szulo=[$SENDER_PASSWORD]"; bash -c 'echo "gyermek=[\${SENDER_PASSWORD-NINCS}]"'`);
    assert.match(stdout, /szulo=\[titok\]/);
    assert.match(stdout, /gyermek=\[NINCS\]/);
});

test("alapból a systemd-től kapott notes-mail-t olvassa ($CREDENTIALS_DIRECTORY)", () => {
    const {dir} = configFile("SMTP_SERVER=a-systemdtol\n");
    const {stdout} = bash(`load_mail_config; echo "rc=$?"; ${PRINT}`, {CREDENTIALS_DIRECTORY: dir});
    assert.match(stdout, /rc=0/);
    assert.match(stdout, /SMTP_SERVER=\[a-systemdtol\]/);
});

test("hiányzó forrás: 1-gyel tér vissza, csendben, és nem állítja le a hívót", () => {
    const missing = bash(`load_mail_config; echo "rc=$?"; echo tovabb`);
    assert.match(missing.stdout, /^rc=1\ntovabb\n$/);
    const absent = bash(`load_mail_config /nincs/ilyen; echo "rc=$?"`, {CREDENTIALS_DIRECTORY: "/nincs"});
    assert.match(absent.stdout, /^rc=1\n$/);
});

test("CRLF sorvég, megjegyzés, üres sor és egyenlőségjel nélküli sor: az érték tiszta marad", () => {
    const {file} = configFile("# megjegyzés\r\n\r\nSMTP_SERVER=crlf.example\r\nSENDER_EMAIL\r\nSENDER_PASSWORD=a=b=c\r\n");
    const {stdout} = bash(`load_mail_config "${file}"; ${PRINT}`);
    assert.match(stdout, /SMTP_SERVER=\[crlf\.example\]\n/);
    assert.match(stdout, /SENDER_EMAIL=\[NINCS\]/);
    assert.match(stdout, /SENDER_PASSWORD=\[a=b=c\]/);
});

test("a send_mail hiányzó adatnál nem küld, és megmondja, honnan jönne az adat", () => {
    const {status, stdout} = bash(`send_mail targy torzs; echo "rc=$?"`);
    assert.strictEqual(status, 0);
    assert.match(stdout, /hiányoznak az SMTP-adatok.*ImportCredential=notes-mail/);
    assert.match(stdout, /rc=1/);
});
