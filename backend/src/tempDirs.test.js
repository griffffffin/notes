/* A TESZTEK IDEIGLENES KÖNYVTÁRAINAK ŐRE (a segéd: test/tempDirs.js).

   A backend tesztjei ideiglenes könyvtárat CSAK a közös segéden át hoznak létre, mert az a fájl
   tesztjei után el is takarítja őket. Egy közvetlen hívás semmilyen hibát nem okoz - a teszt zöld
   marad -, csak a könyvtár marad ott: MÉRVE 2026-11-08, egy teljes futás 92 könyvtárat hagyott. Ez a
   fájl a közvetlen hívást buktatja, és megméri, hogy a segéd takarítása tényleg megtörténik - egy
   elbukott teszt után is.

   MIÉRT `git grep`, mint a noLongDashes.test.js-ben: pontosan a verziózott fájlokat nézi, a munkafát
   (a még nem commitolt módosítást is), és a hiányzó git hangos hiba, nem üres zöld. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync, spawnSync} = require("node:child_process");
const {fileTempDirs} = require("./test/tempDirs");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const HELPER = "backend/src/test/tempDirs.js";
const SELF = "backend/src/tempDirs.test.js";
/* A közvetlen út: a node:fs mkdtemp-családja (mkdtempSync, mkdtemp, a promises-változat) és az
   os.tmpdir(), amivel egy teszt saját nevet rakna össze az ideiglenes helyen. */
const DIRECT = "mkdtemp|tmpdir";
const TEST_CODE = ["backend/**/*.test.js", "backend/src/test/*.js"];
const freshDir = fileTempDirs("temp-dirs-");

/* A git grep 1-es kóddal jelzi, hogy nincs találat: itt az a siker. Minden más nem-nulla kód
   (nincs git, nem repó) hiba, és a teszt bukjon vele. */
function gitGrep(args) {
    try {
        return execFileSync("git", ["grep", ...args], {cwd: REPO_ROOT, encoding: "utf8"});
    } catch (error) {
        if (error.status === 1) return "";
        throw error;
    }
}

test("a backend tesztjei ideiglenes könyvtárat csak a test/tempDirs.js-en át hoznak létre", () => {
    const hits = gitGrep(["-n", "-E", "-e", DIRECT, "--", ...TEST_CODE, `:!${HELPER}`, `:!${SELF}`]);
    assert.strictEqual(hits, "",
        `Közvetlen ideiglenes könyvtár egy tesztben - a test/tempDirs.js fileTempDirs-ével kérd, az el is takarítja:\n${hits}`);
});

test("kontroll: a keresés látja a teszteket és a segéd saját hívását", () => {
    /* Ha a pathspec vagy a minta elromlana, a fenti teszt vakon volna zöld. */
    const files = gitGrep(["-l", "-e", "require", "--", ...TEST_CODE]).trim().split("\n");
    for (const expected of ["backend/scripts/fullBackup.test.js", "backend/src/csp.test.js", HELPER])
        assert.ok(files.includes(expected), `A keresés nem látja: ${expected}`);
    assert.strictEqual(gitGrep(["-l", "-E", "-e", DIRECT, "--", HELPER]).trim(), HELPER);
});

test("a segéd a fájl tesztjei után mindent eltakarít, egy elbukott teszt után is", () => {
    /* Egy apró tesztfájl fut külön node-ban, a saját ideiglenes helyével (TMPDIR): betöltéskor és két
       tesztben is kér könyvtárat, tartalommal, és az egyik teszt szándékosan elbukik. A futás után az
       ideiglenes helynek üresnek kell lennie. A NODE_TEST_CONTEXT nélkül indul: azzal a belső
       `node --test` egy futó tesztfuttató gyermekének hinné magát, és nem a szokásos kimenetet adná. */
    const work = freshDir();
    const tmp = path.join(work, "tmp");
    fs.mkdirSync(tmp);
    const fixture = path.join(work, "fixture.test.js");
    fs.writeFileSync(fixture, [
        'const test = require("node:test");',
        'const fs = require("node:fs");',
        'const path = require("node:path");',
        `const {fileTempDirs} = require(${JSON.stringify(path.join(__dirname, "test", "tempDirs.js"))});`,
        'const freshDir = fileTempDirs("fixture-");',
        "const atLoad = freshDir();",
        'test("tartalommal", () => {',
        "    const dir = freshDir();",
        '    fs.mkdirSync(path.join(dir, "al"));',
        '    fs.writeFileSync(path.join(dir, "al", "fajl"), "1");',
        "});",
        'test("a betöltéskor kért könyvtár a tesztek alatt megvan", () => {',
        '    if (!fs.existsSync(atLoad)) throw new Error("túl korán törlődött");',
        "});",
        'test("szándékosan elbukik", () => {',
        "    freshDir();",
        '    throw new Error("szándékos");',
        "});",
        "",
    ].join("\n"));
    const env = {...process.env, TMPDIR: tmp, NODE_DISABLE_COMPILE_CACHE: "1"};
    delete env.NODE_TEST_CONTEXT;
    delete env.NODE_COMPILE_CACHE;
    const run = spawnSync(process.execPath, ["--test", "--test-reporter=tap", fixture], {encoding: "utf8", env});
    const output = run.stdout + run.stderr;
    assert.strictEqual(run.status, 1, output);   // pontosan a szándékos bukás miatt
    assert.match(run.stdout, /^# pass 2$/m, output);
    assert.match(run.stdout, /^# fail 1$/m, output);
    assert.deepStrictEqual(fs.readdirSync(tmp), [], "maradt valami a fixture ideiglenes helyén");
});

test("az előtag beszédes és egységes alakú, különben hangos hiba", () => {
    for (const prefix of ["", "kotojel-nelkul", "Nagybetu-", "szo koz-", "../kint-", "/abszolut-", undefined])
        assert.throws(() => fileTempDirs(prefix), TypeError, String(prefix));
});
