/* A MARKDOWN-DOKUMENTUMOK RELATÍV LINKJEI LÉTEZŐ FÁJLRA MUTATNAK-E.

   A README a repó kirakata, és a GitHubon minden linkje kattintható. Egy relatív link, ami egy
   átnevezett vagy törölt fájlra mutat, ott 404-re visz: semmi nem hibázik, csak a hivatkozás
   vezet sehova. A link a fájl helyének kézzel szinkronizált másolata (CLAUDE.md, „A némán
   elromló minták", 5. pont), ezért teszt őrzi.

   MIT NÉZ. Minden VERZIÓZOTT `.md` fájl `[szöveg](cél)` és `![kép](cél)` alakú linkjeit, ahol
   a cél relatív: nem URL, nem `mailto:`, nem `#horgony` a saját lapon belül. A célt a link
   FÁJLJÁNAK könyvtárához képest oldja fel, ahogy a GitHub is; a `/`-rel kezdődő cél a repó
   gyökeréhez képest értendő. A cél akkor él, ha verziózott fájl, vagy olyan könyvtár, amiben
   verziózott fájl van. A kódblokkot és a soron belüli kódot előbb kivágja: az ott álló `](`
   nem link.

   MIÉRT A VERZIÓZOTT FÁJLOK LISTÁJA, és nem a lemez. A gitignore-olt helyi fájl (pl. a
   `CLAUDE.local.md`) a lemezen ott van, a GitHubon nincs: a rá mutató link helyben élne, kívülről
   halott. A commentReferences.test.js a lemezt nézi - a kommentben álló fájlnévnek az elég, a
   kattintható linknek nem.

   A fájlnevek elavulását (a soron belüli kódban álló `backend/src/...` alakú nevekét) a
   commentReferences.test.js fogja; ez a teszt a linkek CÉLJÁT nézi. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const REPO_ROOT = path.resolve(__dirname, "..", "..");

/* A verziózott fájlok a munkafán: a git ls-files a már követett, de még nem commitolt fájlt is
   listázza. A `-z` a szóközös és az ékezetes nevet is épen adja vissza (idézés nélkül). */
function trackedFiles() {
    return execFileSync("git", ["ls-files", "-z"], {cwd: REPO_ROOT, encoding: "utf8"})
        .split("\0").filter(Boolean);
}

/* Kódblokk (``` vagy ~~~ a sor elején, a párjáig) és soron belüli kód (`…`). A kódblokkot a
   soron belüli kód ELŐTT kell kivágni: a blokk nyitó jele maga is backtick. */
const CODE_FENCE = /^(```|~~~)[\s\S]*?^\1/gm;
const INLINE_CODE = /`[^`\n]*`/g;

/* A link célja: a `](` utáni rész a záró `)`-ig. Két alakja van: a `<…>` közé írt cél
   szóközt is tartalmazhat (1. csoport), a csupasz cél nem (2. csoport). A cél utáni,
   idézőjeles címet (`[a](b "cím")`) mindkettőről leválasztja. */
const LINK_TARGET = /\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"]*")?\s*\)/g;

/* URL-séma (`https:`, `mailto:`): az nem a repó fájlja. */
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** A Markdown-szöveg relatív link-céljai, a `#horgony` és a `?lekérdezés` nélkül. */
function relativeLinkTargets(markdown) {
    const text = markdown.replace(CODE_FENCE, "").replace(INLINE_CODE, "");
    const targets = [];
    for (const [, bracketed, bare] of text.matchAll(LINK_TARGET)) {
        const raw = bracketed ?? bare;
        if (SCHEME.test(raw) || raw.startsWith("#")) continue;
        const target = decodeURIComponent(raw.replace(/[#?].*$/, ""));
        if (target !== "") targets.push(target);
    }
    return targets;
}

/** Feloldja a célt a link fájljához képest; null, ha a cél a repóból kimutat. */
function resolveTarget(fromFile, target) {
    const joined = target.startsWith("/")
        ? target.slice(1)
        : path.posix.join(path.posix.dirname(fromFile), target);
    const resolved = path.posix.normalize(joined).replace(/\/$/, "");
    return resolved === ".." || resolved.startsWith("../") ? null : resolved;
}

/** Él-e a cél: verziózott fájl, vagy verziózott fájlt tartalmazó könyvtár (a gyökér is az). */
function targetExists(resolved, tracked) {
    if (resolved === null) return false;
    if (resolved === ".") return true;
    return tracked.includes(resolved) || tracked.some((file) => file.startsWith(`${resolved}/`));
}

/** A verziózott Markdown-fájlok halott relatív linkjei, `fájl -> cél` alakban. */
function brokenLinks(tracked, read) {
    const broken = [];
    for (const file of tracked.filter((name) => name.endsWith(".md")))
        for (const target of relativeLinkTargets(read(file)))
            if (!targetExists(resolveTarget(file, target), tracked)) broken.push(`${file} -> ${target}`);
    return broken;
}

const tracked = trackedFiles();
const readFromRepo = (file) => fs.readFileSync(path.join(REPO_ROOT, file), "utf8");

test("a verziózott Markdown-fájlok minden relatív linkje létező fájlra vagy könyvtárra mutat", () => {
    assert.deepStrictEqual(brokenLinks(tracked, readFromRepo), [],
        "Ezek a linkek nem létező (vagy nem verziózott) célra mutatnak - a GitHubon 404. Vagy " +
        "átnevezték, áthelyezték, törölték a célt, vagy elgépelés.");
});

test("kontroll: a README-t látja, és a linkjeit megtalálja", () => {
    /* GYŰJTŐ alakú teszt: ha a fájllista vagy a link-minta elnémulna, a fenti állítás üres
       listán futna, zölden. A README legalább ennyi relatív linket hordoz, ma 6-ot. */
    assert.ok(tracked.includes("README.md"), "A README.md nincs a verziózott fájlok között.");
    const targets = relativeLinkTargets(readFromRepo("README.md"));
    assert.ok(targets.length >= 5, `Csak ${targets.length} relatív linket találtam a README-ben.`);
    for (const expected of ["E2EE.md", "deploy"])
        assert.ok(targets.includes(expected), `A link-kereső nem találja: ${expected}`);
});

test("kontroll: a link-kereső a relatív célt veszi, a többit kihagyja", () => {
    const markdown = [
        "[doksi](E2EE.md) és [horgonnyal](CLAUDE.md#stílus) és [címmel](deploy \"a mappa\")",
        "![kép](frontend/public/favicon.svg) [külső](https://example.com/a.md) [levél](mailto:nobody@example.com)",
        "[saját lapon](#status) [szóközös](<docs/a b.md>) [kódolt](docs/a%20c.md)",
        "`[nem link](inline.md)`",
        "```",
        "[nem link](fence.md)",
        "```",
    ].join("\n");
    assert.deepStrictEqual(relativeLinkTargets(markdown),
        ["E2EE.md", "CLAUDE.md", "deploy", "frontend/public/favicon.svg", "docs/a b.md", "docs/a c.md"]);
});

test("kontroll: a feloldás a link fájljához képest megy, és a halott célt jelenti", () => {
    const files = ["README.md", "E2EE.md", "frontend/README.md", "frontend/src/a.ts", "deploy/x.service"];
    const docs = {
        "README.md": "[a](frontend/src/a.ts) [b](deploy) [c](deploy/) [d](missing.md) [e](../kint.md)",
        "frontend/README.md": "[a](../README.md) [b](src/a.ts) [c](/E2EE.md) [d](a.ts) [e](.)",
        "E2EE.md": "",
    };
    assert.deepStrictEqual(brokenLinks(files, (file) => docs[file]),
        ["README.md -> missing.md", "README.md -> ../kint.md", "frontend/README.md -> a.ts"]);
});
