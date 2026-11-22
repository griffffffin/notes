/* A BACKEND KÖRNYEZETI VÁLTOZÓI ÉS A backend/.env.example EGYEZNEK-E.

   Az .env.example a telepítés egyetlen leírása arról, MIT kell beállítani - a README futtatási
   lépései is erre építenek. Ha a kód olyan változót olvas, amit a példa nem sorol fel, az csak
   akkor derül ki, amikor valami elhasal; ha a példa olyat sorol fel, amit a kód már nem olvas, az
   olvasót vezeti félre. MÉRVE (2026-11-19): az E2EE_PEPPER-t a kód 2026-09-18 óta olvassa, a
   példából mégis hiányzott. A kódbeli név és a példa kézzel szinkronizált másolat (CLAUDE.md,
   „A némán elromló minták", 5. pont), ezért teszt köti össze őket - mindkét irányban.

   MIT NÉZ. A backend VERZIÓZOTT forrásait a src/ és a scripts/ alatt, a tesztek és a teszt-segédek
   (src/test/) nélkül: ott a környezetet a teszt maga állítja be, az nem a telepítés dolga. A
   kiterjesztést SZÁNDÉKOSAN tágan veszi (.js, .cjs, .mjs és a TypeScript-alakok): egy szűk `.js`
   szűrő a TypeScript-átállás alatt némán kihagyná az átírt fájlokat (CLAUDE.md, 4. pont).

   AZ OLVASÁS HÁROM ALAKJA, amit felismer: `process.env.NÉV`, `process.env["NÉV"]`, és a
   `process.env`-re állított álnév (`const env = process.env; env.NÉV`, l. app.js), a
   kibontással együtt (`const {NÉV} = process.env`). Ami ezeken kívül esik (egy függvénynek
   átadott `process.env`, dinamikus kulcs), azt nem látja - ezért van mellette kontroll: a mai
   kód ismert változóit név szerint meg kell találnia. */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");

const BACKEND_ROOT = path.resolve(__dirname, "..");
const SOURCE_EXTENSIONS = /\.(?:[cm]?js|[cm]?ts)$/;
const NOT_CONFIG = /(?:^|\/)test\/|\.test\.[cm]?[jt]s$/;

const NAME = "[A-Z][A-Z0-9_]*";
const DIRECT_READ = new RegExp(`\\bprocess\\.env\\.(${NAME})\\b`, "g");
const BRACKET_READ = new RegExp(`\\bprocess\\.env\\[\\s*["'](${NAME})["']\\s*\\]`, "g");
const ALIAS = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*process\.env\b(?!\s*[.[])/g;
const DESTRUCTURE = /\b(?:const|let|var)\s*\{([^}]*)\}\s*=\s*process\.env\b(?!\s*[.[])/g;

/** A forrásszövegben olvasott környezeti változók nevei. */
function envReads(source) {
    const names = new Set();
    for (const [, name] of source.matchAll(DIRECT_READ)) names.add(name);
    for (const [, name] of source.matchAll(BRACKET_READ)) names.add(name);
    for (const [, alias] of source.matchAll(ALIAS))
        for (const [, name] of source.matchAll(new RegExp(`\\b${alias.replace(/\$/g, "\\$")}\\.(${NAME})\\b`, "g")))
            names.add(name);
    for (const [, list] of source.matchAll(DESTRUCTURE))
        for (const part of list.split(",")) {
            const name = part.split(":")[0].split("=")[0].trim();
            if (new RegExp(`^${NAME}$`).test(name)) names.add(name);
        }
    return names;
}

/** Az .env.example kulcsai: a `NÉV=` kezdetű, nem kikommentezett sorok. */
function exampleKeys(text) {
    return new Set([...text.matchAll(new RegExp(`^(${NAME})=`, "gm"))].map(([, name]) => name));
}

/* A backend verziózott forrásai (a munkafán: a még nem commitolt, de követett fájl is). */
function sourceFiles() {
    return execFileSync("git", ["ls-files", "-z", "src", "scripts"], {cwd: BACKEND_ROOT, encoding: "utf8"})
        .split("\0").filter((file) => SOURCE_EXTENSIONS.test(file) && !NOT_CONFIG.test(file));
}

function codeEnvReads() {
    const names = new Set();
    for (const file of sourceFiles())
        for (const name of envReads(fs.readFileSync(path.join(BACKEND_ROOT, file), "utf8"))) names.add(name);
    return names;
}

const read = codeEnvReads();
const listed = exampleKeys(fs.readFileSync(path.join(BACKEND_ROOT, ".env.example"), "utf8"));
const sorted = (set) => [...set].sort();

test("minden környezeti változó, amit a backend olvas, szerepel a backend/.env.example-ben", () => {
    assert.deepStrictEqual(sorted(read).filter((name) => !listed.has(name)), [],
        "A kód olvassa, de az .env.example nem sorolja fel - aki a példából telepít, nem tud róla. " +
        "Vedd fel a példába, egy rövid kommenttel: mire való, és mi történik, ha üres.");
});

test("az .env.example minden kulcsát olvassa is a backend", () => {
    assert.deepStrictEqual(sorted(listed).filter((name) => !read.has(name)), [],
        "Az .env.example felsorolja, de a kód már nem olvassa - elavult, félrevezető sor.");
});

test("kontroll: a kereső a mai kód ismert változóit megtalálja, mindhárom alakban", () => {
    /* GYŰJTŐ alakú teszt: egy elnémult minta mindkét fenti állítást üres listán futtatná. Az
       álneves alak (app.js: env.PORT, env.HOST, env.CORS_ORIGINS) külön is szerepel. */
    for (const name of ["DATABASE", "JWT_SECRET", "E2EE_PEPPER", "PORT", "HOST", "CORS_ORIGINS"])
        assert.ok(read.has(name), `A kereső nem találja: ${name}`);
    for (const name of ["DATABASE", "JWT_SECRET", "E2EE_PEPPER"])
        assert.ok(listed.has(name), `Az .env.example olvasója nem találja: ${name}`);
});

test("kontroll: a forrás-olvasó a három alakot felismeri, a többit nem", () => {
    const source = [
        "const a = process.env.ALPHA;",
        "const b = process.env[\"BRAVO\"];",
        "const env = process.env;",
        "app.listen(env.CHARLIE, env.DELTA_2);",
        "const {ECHO, FOXTROT: renamed, GOLF = \"x\"} = process.env;",
        "const other = config.HOTEL; const node = process.env.lowercase;",
    ].join("\n");
    assert.deepStrictEqual(sorted(envReads(source)),
        ["ALPHA", "BRAVO", "CHARLIE", "DELTA_2", "ECHO", "FOXTROT", "GOLF"]);
    assert.deepStrictEqual(sorted(exampleKeys("# KOMMENT=1\nPORT=3001\n#HOST=x\nAPP_ORIGIN=\n")),
        ["APP_ORIGIN", "PORT"]);
});
