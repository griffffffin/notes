/* A LEGKISEBB JOG A GÉPEN - a repó oldali őr (CLAUDE.md, „A legkisebb jog a gépen").

   Amit egy szolgáltatás futtat, azt csak olyan írhatja, akinek a szolgáltatás jogai már amúgy is
   megvannak. A repó (/opt/notes) az `ubuntu` tulajdona: az onnan futó kódot tehát csak az app
   felhasználója (`notes`) vagy maga az `ubuntu` futtathatja - root, a `postgres` vagy egy dinamikus
   felhasználó SOHA, különben a repó írási joga csendben az ő jogukká válna (MÉRVE 2026-11-05: a heti
   mentés `postgres`-ként, a repóból futott). Ez a
   teszt a deploy/ minden unitjára kimondja. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const DEPLOY = path.join(__dirname, "../../deploy");
const REPO_USERS = new Set(["notes", "ubuntu"]);
const EXEC_KEYS = ["ExecStart", "ExecStartPre", "ExecStartPost", "ExecReload", "ExecStop", "ExecStopPost", "ExecCondition"];

/* Egy unit-fájl szakaszai (ugyanaz az olvasás, mint a unitFailureMail.test.js-ben). */
function unitFile(file) {
    const sections = {};
    let current = null;
    for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
        const line = raw.trim();
        if (line === "" || line.startsWith("#") || line.startsWith(";")) continue;
        const header = line.match(/^\[(.+)\]$/);
        if (header) { current = sections[header[1]] = {}; continue; }
        const eq = line.indexOf("=");
        if (current && eq > 0) (current[line.slice(0, eq)] ??= []).push(line.slice(eq + 1));
    }
    return sections;
}

/* A futtatott program útja: az ExecStart elején álló systemd-előtagok (-, @, :, +, !) nélkül. */
const programOf = (command) => command.trim().replace(/^[-@:+!]+/, "").split(/\s+/)[0];

const services = fs.readdirSync(DEPLOY).filter((name) => name.endsWith(".service"))
    .map((name) => {
        const service = unitFile(path.join(DEPLOY, name)).Service ?? {};
        const user = service.DynamicUser?.[0] === "yes" ? "dinamikus" : (service.User?.at(-1) ?? "root");
        return {name, service, user};
    });

test("a nem-app felhasználóként futó unitok csak root-tulajdonú rendszerhelyről futtatnak, a repóból soha", () => {
    const examined = [];
    for (const {name, service, user} of services) {
        if (REPO_USERS.has(user)) continue;
        examined.push(name);
        for (const key of EXEC_KEYS) {
            for (const command of service[key] ?? []) {
                const program = programOf(command);
                assert.ok(program.startsWith("/usr/"),
                    `${name} (${user}) ${key}: ${program} - csak root-tulajdonú helyről (/usr/...) futhat`);
            }
        }
        for (const envFile of service.EnvironmentFile ?? []) {
            const file = envFile.replace(/^-/, "");
            assert.ok(!file.startsWith("/opt/") && !file.startsWith("/home/"),
                `${name} (${user}) EnvironmentFile: ${file} - a titok a systemd-től jöjjön (ImportCredential=)`);
        }
    }
    /* Pozitív kontroll: ha a felhasználó-felismerés elromlana, minden unit „repó-felhasználós" lenne, és
       a teszt üresen zöldellne. Ezeket a unitokat biztosan meg kellett vizsgálni. */
    for (const name of ["notes-health.service", "notes-error-digest.service", "notes-backup.service", "notes-unit-failure-mail@.service", "notes-wan-ip.service"]) {
        assert.ok(examined.includes(name), `${name} kimaradt a vizsgálatból`);
    }
});

test("a felhasználó-felismerés: a repóból futó unitok tényleg az app vagy az ubuntu nevében futnak", () => {
    const byName = Object.fromEntries(services.map(({name, user}) => [name, user]));
    assert.strictEqual(byName["notes.service"], "notes");
    assert.strictEqual(byName["notes-export.service"], "notes");
    assert.strictEqual(byName["notes-wan-ip.service"], "dinamikus");
    assert.strictEqual(byName["notes-backup.service"], "postgres");
    assert.strictEqual(byName["notes-health.service"], "root");
    assert.strictEqual(byName["notes-unit-failure-mail@.service"], "dinamikus");
});
