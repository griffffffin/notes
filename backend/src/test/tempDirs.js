/* A TESZTEK IDEIGLENES KÖNYVTÁRAI - a takarításukkal együtt.

   MIÉRT. Egy teszt, ami ideiglenes könyvtárat hoz létre, a végén maga takarítsa el: ezt a CLAUDE.md
   („Törlést mindig a user végez", 2. kivétel) kifejezetten megengedi, hiszen a saját, ugyanabban a
   futásban létrehozott ideiglenes fájljáról van szó. Enélkül semmi nem hibázik, a tesztek zöldek, csak
   a könyvtárak maradnak ott: MÉRVE 2026-11-08, egy teljes futás 92 könyvtárat hagyott.

   HOGYAN. A tesztfájl a TETEJÉN kér egy készítőt (`const freshDir = fileTempDirs("előtag-")`), és azzal
   hoz létre könyvtárat, ahányszor kell. A készítő a node:test `after` horgát a fájl szintjén köti be:
   a fájl összes tesztje után mind törlődik, akkor is, ha egy teszt elbukott. Azért nem tesztenként
   (`t.after`), mert így a meglévő segédfüggvények (environment(), setup()) hívási helyei nem
   változnak, és a betöltéskor kért könyvtár (pl. egy env-változóhoz) is ugyanígy kezelhető; az ára
   csak annyi, hogy a könyvtárak a fájl futásának végéig élnek (másodpercek). Egy kilőtt futás
   takarítása elmarad - ezért beszédes az előtag: a név mondja meg, melyik teszt hagyta ott.

   Ideiglenes könyvtárat a backend tesztjei CSAK ezen át hoznak létre: a tempDirs.test.js őrzi.

   NEM tesztfájl (nincs `.test.` a nevében), így a `node --test` nem futtatja önmagában; a tesztek
   importálják, mint a test/authStub.js-t. */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {after} = require("node:test");

/* Kisbetűs, kötőjellel tagolt, kötőjelre végződő szó: így a könyvtár neve (előtag + 6 véletlen jel)
   olvasható, és egy útvonal-elem (`/`, `..`) sem csúszhat bele. */
const PREFIX = /^[a-z0-9]+(?:-[a-z0-9]+)*-$/;

/** A fájl ideiglenes könyvtárainak készítője: minden hívása egy friss, üres könyvtár a rendszer
    ideiglenes helyén, és a fájl tesztjei után mind törlődik. A fájl tetején kérd (l. fent). */
function fileTempDirs(prefix) {
    if (typeof prefix !== "string" || !PREFIX.test(prefix)) {
        throw new TypeError(
            `fileTempDirs: az előtag kisbetűs, kötőjellel tagolt, és kötőjelre végződik (kapott: ${String(prefix)})`);
    }
    const created = [];
    after(() => {
        for (const dir of created.splice(0)) fs.rmSync(dir, {recursive: true, force: true});
    });
    return () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
        created.push(dir);
        return dir;
    };
}

module.exports = {fileTempDirs};
