/* A REPÓN KÍVÜLRE MUTATÓ HIVATKOZÁSOK ŐRE (CLAUDE.md, "Csak repón belüli forrásra
   hivatkozunk").

   Egy kommentben vagy dokumentumban a dupla szögletes zárójelbe írt (wiki-stílusú) név a repó
   olvasójának üres utalás: a hivatkozott forrást nem nyithatja meg. A helyére repón belüli forrás
   (CLAUDE.md, E2EE.md) vagy maga a magyarázat kerül.

   A MINTA SZŰK SZÁNDÉKOSAN: kisbetűs, legalább egy kötőjeles név a dupla zárójelek között. Így
   nem akad fenn a jogos alakokon: a JavaScript-specifikáció belső mezőinek jelölésén
   ([[Prototype]], nagybetűs) és a beágyazott tömbökön ([["a", 1]], idézőjeles). A tartományok
   a C locale-ban értendők (LC_ALL=C): más locale-ban az [a-z] a rendezési sorrend miatt
   nagybetűt is fedhet.

   MIÉRT `git grep`: ugyanazért, mint a noLongDashes.test.js-ben - pontosan a verziózott
   fájlokat nézi, a munkafán, tehát a még nem commitolt módosítást is megfogja. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..", "..");
const WIKI_LINK = "\\[\\[[a-z0-9]+(-[a-z0-9]+)+\\]\\]";

/* A git grep 1-es kóddal jelzi, hogy nincs találat: itt az a siker. Minden más nem-nulla
   kód (nincs git, nem repó) hiba, és a teszt bukjon vele: egy csendben üres kimenet
   zöldre festené. */
function gitGrep(args, cwd = REPO_ROOT) {
    try {
        return execFileSync("git", ["grep", ...args],
            {cwd, encoding: "utf8", env: {...process.env, LC_ALL: "C"}});
    } catch (error) {
        if (error.status === 1) return "";
        throw error;
    }
}

test("a verziózott szövegfájlokban nincs repón kívülre mutató (wiki-stílusú) hivatkozás", () => {
    const hits = gitGrep(["-I", "-n", "-E", "-e", WIKI_LINK]);
    assert.strictEqual(hits, "",
        "Repón kívülre mutató hivatkozás - a helyére repón belüli forrás vagy " +
        `maga a magyarázat kell (CLAUDE.md):\n${hits}`);
});

test("kontroll: a keresés a teljes repót látja, nem csak egy részét", () => {
    /* Ha a keresés rossz könyvtárból indulna, vagy csak egy részfát nézne, a fenti teszt
       vakon volna zöld. Egy biztosan meglévő betűt minden fő helyen meg kell találnia. */
    const files = gitGrep(["-I", "-l", "-F", "-e", "e"]).trim().split("\n");
    for (const expected of ["CLAUDE.md", "backend/package.json", "frontend/package.json",
        "deploy/notes.service", ".github/workflows/ci.yml"])
        assert.ok(files.includes(expected), `A keresés nem látja: ${expected}`);
});

test("kontroll: a minta a wiki-stílusú hivatkozást megtalálja, a jogos alakokat nem", () => {
    /* Ugyanaz a git grep, csak --no-index módban, egy ideiglenes könyvtáron. A hivatkozásokat
       futás közben rakjuk össze: szó szerint leírva ez a fájl maga is megbuktatná a fenti
       tesztet. */
    const link = (name) => "[".repeat(2) + name + "]".repeat(2);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dangling-refs-"));
    try {
        fs.writeFileSync(path.join(dir, "comment.js"), `// l. ${link("example-note")}\n`);
        fs.writeFileSync(path.join(dir, "digits.md"), `(${link("example-2-note")})\n`);
        fs.writeFileSync(path.join(dir, "prototype.js"), "// az objektum [[Prototype]] mezője\n");
        fs.writeFileSync(path.join(dir, "arrays.js"), 'for (const [a, b] of [["x.js", 1]]) {}\n');
        fs.writeFileSync(path.join(dir, "word.js"), `const a = m${link("i")};\n`);
        const found = gitGrep(["--no-index", "-I", "-l", "-E", "-e", WIKI_LINK], dir)
            .trim().split("\n").sort();
        assert.deepStrictEqual(found, ["comment.js", "digits.md"]);
    } finally {
        fs.rmSync(dir, {recursive: true, force: true});
    }
});
