/* A HOSSZÚ GONDOLATJELEK ŐRE (CLAUDE.md, "Gondolatjel: a sima kötőjel").

   A user a sima kötőjelet (`-`) szereti. A hosszú gondolatjel (em dash, U+2014) és az en
   dash (U+2013) ezért a repóban sehol nem fordul elő: se kiírt szövegben, se kommentben, se
   tesztben, se dokumentumban. Enélkül a szabályt csak az emlékezet tartaná, és a jelet
   leggyakrabban épp egy kódot író eszköz hozza vissza, észrevétlenül.

   MIÉRT `git grep`. Pontosan a VERZIÓZOTT fájlokat nézi: a helyi, nem verziózott fájlok
   (például az env-fájlok a titkokkal) kimaradnak, ahogy kell. A `-I` a bináris fájlokat
   (betűtípus, kép) kihagyja: azokban a jel három bájtja véletlenül is előfordulhat. A
   munkafát nézi, nem a commitot, tehát a még nem commitolt módosítást is megfogja.

   Ahol magát a jelet kell leírni (mint itt), ott escape-pel: "\u2014", "\u2013". */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const LONG_DASH_PATTERNS = ["\u2014", "\u2013"].flatMap((dash) => ["-e", dash]);

/* A git grep 1-es kóddal jelzi, hogy nincs találat: itt az a siker. Minden más nem-nulla
   kód (nincs git, nem repó) hiba, és a teszt bukjon vele: egy csendben üres kimenet
   zöldre festené. */
function gitGrep(args, cwd = REPO_ROOT) {
    try {
        return execFileSync("git", ["grep", ...args], {cwd, encoding: "utf8"});
    } catch (error) {
        if (error.status === 1) return "";
        throw error;
    }
}

test("a verziózott szövegfájlokban nincs hosszú gondolatjel", () => {
    const hits = gitGrep(["-I", "-n", "-F", ...LONG_DASH_PATTERNS]);
    assert.strictEqual(hits, "",
        `Hosszú gondolatjel a repóban - a sima "-" a jel (CLAUDE.md):\n${hits}`);
});

test("kontroll: a keresés a teljes repót látja, nem csak egy részét", () => {
    /* Ha a keresés rossz könyvtárból indulna, vagy csak egy részfát nézne, a fenti teszt
       vakon volna zöld. Egy biztosan meglévő betűt minden fő helyen meg kell találnia. */
    const files = gitGrep(["-I", "-l", "-F", "-e", "e"]).trim().split("\n");
    for (const expected of ["CLAUDE.md", "backend/package.json", "frontend/package.json",
        "deploy/notes.service", ".github/workflows/ci.yml"])
        assert.ok(files.includes(expected), `A keresés nem látja: ${expected}`);
});

test("kontroll: a minta mindkét jelet megtalálja, a bináris fájlt kihagyja", () => {
    /* Ugyanaz a git grep, csak --no-index módban, egy ideiglenes könyvtáron. Ha a jelek
       illesztése elromlana (kódolás, escape), a fenti teszt szintén vakon volna zöld. */
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "long-dashes-"));
    try {
        fs.writeFileSync(path.join(dir, "em.txt"), "a \u2014 b\n");
        fs.writeFileSync(path.join(dir, "en.txt"), "1\u20132\n");
        fs.writeFileSync(path.join(dir, "plain.txt"), "a - b\n");
        fs.writeFileSync(path.join(dir, "binary.bin"), Buffer.from("\0\u2014\n"));
        const found = gitGrep(["--no-index", "-I", "-l", "-F", ...LONG_DASH_PATTERNS], dir)
            .trim().split("\n").sort();
        assert.deepStrictEqual(found, ["em.txt", "en.txt"]);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
