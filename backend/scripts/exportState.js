/* A NAPI MENTÉS EMLÉKEZETE: szekciónként hol állt a felhasználók változás-
   számlálója (src/changes.js), amikor a szekciót utoljára lementettük.

   MIÉRT KELL. A mentés döntése („volt-e változás?") a számlálón áll: egy szekció
   akkor kap új fájlt, ha a számlálója MOZDULT a legutóbbi mentése óta. Ehhez a
   „legutóbbit" valahol őrizni kell. Ez a fájl az a hely — a mentés-könyvtárban, a
   mentések mellett, mert hozzájuk tartozik: ha a könyvtár elveszne, vele veszne az
   is, amit leír.

   MIÉRT NEM AZ ADATBÁZISBAN. Így a napi mentés továbbra is CSAK OLVAS az
   adatbázisból; a saját könyvelése a saját könyvtárában marad.

   A BIZTONSÁGOS IRÁNY MINDEN KÉTES ESETBEN A MENTÉS. Ha a fájl hiányzik (első futás),
   olvashatatlan vagy nem a várt alakú, minden szekció új fájlt kap: egy fölösleges
   mentés legfeljebb helyet foglal, egy elmaradt viszont adatot veszít. Ugyanezért a
   különbség (nem a „nagyobb") dönt: egy adatbázis-visszaállítás után a számláló
   VISSZAESHET, és az is változás.

   A NÉV: `.export-state`, kiterjesztés nélkül. A retenció (daily-export.js) a
   `<szekció>-*.json` fájlokat kezeli — egy `.json`-ra végződő állapotfájlt egy
   „export" nevű szekció retenciója a sajátjának hihetne, és letörölhetne. A pont az
   elején pedig jelzi, hogy ez nem mentés, hanem a mentő könyvelése. */
const fs = require("fs");
const path = require("path");

const STATE_FILE = ".export-state";
/* Az alak verziója: ha egyszer változik, a régi fájl „nem a várt alakú" lesz, és az
   első futás mindent lement — a biztonságos irányba hibázik, nem csendben. */
const STATE_VERSION = 1;

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/* Az alak ellenőrzése: {version: 1, sections: {<szekció>: {<felhasználó>: <szám>}}}.
   A fájl a programon KÍVÜLRŐL jön (lemez), tehát nem hiszünk neki — egy kézzel
   belepiszkált vagy félbeírt fájl ne dönthessen el semmit. */
function isValidState(value) {
    return isPlainObject(value) && value.version === STATE_VERSION && isPlainObject(value.sections)
        && Object.values(value.sections).every((counts) =>
            isPlainObject(counts) && Object.values(counts).every(isCount));
}

/**
 * Beolvassa az állapotot.
 *
 * @returns {{state: object | null, status: "ok" | "missing" | "corrupt"}} — a
 *   `missing` az első futás (várt), a `corrupt` rendellenesség (a hívó naplózza);
 *   mindkettőnél `state: null`, ami MINDEN szekció mentését jelenti.
 */
function readState(directory) {
    let text;
    try {
        text = fs.readFileSync(path.join(directory, STATE_FILE), "utf8");
    } catch (error) {
        if (error?.code === "ENOENT") return {state: null, status: "missing"};
        return {state: null, status: "corrupt"};
    }
    try {
        const parsed = JSON.parse(text);
        return isValidState(parsed) ? {state: parsed, status: "ok"} : {state: null, status: "corrupt"};
    } catch {
        return {state: null, status: "corrupt"};
    }
}

/* Egy szekció számlálói a vizsgált felhasználókra: {<felhasználó>: <szám>}. A
   felhasználókat a hívó olvassa (`Users.find(…, {changes: 1}).lean()`), és a
   HIÁNYZÓ számláló 0 — a mező nélkül született, régebbi fiók még semmit nem
   léptetett. */
function countsOf(users, key) {
    return Object.fromEntries(users.map((user) => [String(user._id), user.changes?.[key] ?? 0]));
}

/* Mozdult-e a szekció a legutóbbi mentése óta? Ha nincs róla feljegyzés (vagy
   állapot sincs), igen. A felhasználók UNIÓJÁT nézzük, és a hiányzót 0-nak vesszük:
   így egy új fiók első írása is változás, egy írás nélküli új fiók viszont nem. */
function sectionChanged(state, name, counts) {
    const recorded = state?.sections?.[name];
    if (!recorded) return true;
    const users = new Set([...Object.keys(recorded), ...Object.keys(counts)]);
    return [...users].some((user) => (recorded[user] ?? 0) !== (counts[user] ?? 0));
}

// Az új állapot: a szekció feljegyzése lecserélve, a többié érintetlen.
const withSection = (state, name, counts) =>
    ({version: STATE_VERSION, sections: {...state?.sections, [name]: counts}});

/* TARTÓS írás: a fájl tartalma a lemezen van, mire visszatérünk (fsync). A mentés
   protokollja erre épül — az állapot csak azután mondhatja, hogy egy szekció le van
   mentve, hogy a mentés-fájlja tényleg ott van; egy áramszünet ne hagyhasson üres
   fájlt egy „kész" feljegyzés mögött. A jogosultságot a létrehozás állítja, és ha a
   fájl már létezett (akkor a `mode` nem érvényesül), a `chmod` igazítja. */
function writeDurably(file, text, mode) {
    const handle = fs.openSync(file, "w", mode);
    try {
        fs.writeSync(handle, text);
        fs.fsyncSync(handle);
    } finally {
        fs.closeSync(handle);
    }
    fs.chmodSync(file, mode);
}

/* Az állapot ATOMI cseréje: ideiglenes fájlba írjuk, és átnevezéssel tesszük a helyére
   — egy félbeszakadt írás így nem hagyhat félig írt állapotot maga után (az átnevezés
   egy lépés). Az átnevezés után a KÖNYVTÁRAT is szinkronizáljuk, különben egy
   áramszünet az átnevezést is visszacsinálhatná.

   0600: az állapotot csak a mentő olvassa; a mentés-lehúzónak (csoport) nincs rá
   szüksége. */
function writeState(directory, state) {
    const target = path.join(directory, STATE_FILE);
    const temporary = target + ".tmp";
    writeDurably(temporary, JSON.stringify(state, null, 2) + "\n", 0o600);
    fs.renameSync(temporary, target);
    const directoryHandle = fs.openSync(directory, "r");
    try {
        fs.fsyncSync(directoryHandle);
    } finally {
        fs.closeSync(directoryHandle);
    }
}

module.exports = {STATE_FILE, readState, countsOf, sectionChanged, withSection, writeState, writeDurably};
