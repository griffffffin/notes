/* A VÁLTOZÁS-SZÁMLÁLÓK VÍZJELE AZ ADATBÁZISON KÍVÜL — az adatbázis-visszaállítás automatikus
   felismerése (E2EE.md 11., a user döntése 2026-10-05).

   A GOND. Egy mentésből visszaállított adatbázisban a felhasználók számlálói (changes.js)
   VISSZAESNEK. A szinkron ezt csak akkor veszi észre magától, ha egy kliens a számlálónál nagyobb
   kurzort mutat (syncCursor.js) — de ha előbb egy másik eszköz ír, a számláló „utoléri" a régi
   kurzort, és onnantól a régi kurzorú kliens némán eltér. Az adatbázisban tárolt jel ezt nem
   foghatja meg: a visszaállítás azt is visszaállítja.

   A MEGOLDÁS: a szerver a DB-n KÍVÜL, egy állapotfájlban jegyzi, mekkora értéket látott valaha
   minden felhasználó minden szekció-számlálóján (a magas-vízjel). Minden léptetés és minden
   szinkron-olvasás összeveti vele a számlálót: ha egy léptetés UTÁNI érték nem nagyobb a valaha
   látottnál, vagy egy olvasott számláló kisebb nála, az adatbázis visszaesett — a szekció
   generációja forog (syncGeneration.js), és minden kliense teljes újraszinkront kap. Így a
   visszaállítás utáni LEGELSŐ művelet (írás vagy szinkron) észreveszi, mielőtt kárt okozhatna.

   AMIT NEM FOG: a teljes lemezkép visszaállítását — ott a vízjel-fájl is visszaáll. Arra a kézi
   szkript való (scripts/rotate-sync-generations.js). És csak azt látja, amit valaha megfigyelt:
   egy azóta nem érintett számlálóról nincs tudása.

   A FÁJL HIÁNYA vagy SÉRÜLÉSE = ismeretlen múlt → a biztonságos irány: minden felhasználó-szekció
   az első megfigyelésekor EGYSZER forog (egy fölösleges újraszinkron olcsóbb egy kimaradt
   változásnál). Ugyanez az első telepítés.

   A VÍZJEL EXTRA RÉTEG: ha a szerver állapot-könyvtár nélkül fut (`STATE_DIR` nincs beállítva —
   fejlesztés, tesztek, szkriptek), CSENDBEN kimarad; a szinkron saját regresszió-észlelése és a
   kézi szkript attól még véd (no-unprotected-states: extra rétegért nem zárunk le). Élesben a
   systemd egység adja (StateDirectory).

   A FÁJL ÍRÁSA: az első nem-mentett változás után ~1 másodperccel (egy kötegben), atomi
   cserével (ideiglenes fájl + átnevezés + fsync), 0600-as joggal; és leálláskor szinkron. Egy
   összeomlás legfeljebb ennyit veszíthet: egy közvetlenül előtte látott érték nem kerül be. */
const fs = require("node:fs");
const path = require("node:path");

const FILE = "counter-watermarks.json";
const VERSION = 1;
const FLUSH_DELAY_MS = 1000;

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/* A fájl a programon KÍVÜLRŐL jön (lemez): csak a pontos alakot fogadjuk el —
   {version: 1, users: {<felhasználó>: {<szekció>: <nem negatív egész>}}}. */
function isValidState(value) {
    return isPlainObject(value) && value.version === VERSION && isPlainObject(value.users)
        && Object.values(value.users).every((sections) => isPlainObject(sections) && Object.values(sections).every(isCount));
}

/* Betöltés: {marks, known} — a `known` hamis, ha a fájl hiányzik vagy sérült (ismeretlen múlt). */
function load(file) {
    let text;
    try {
        text = fs.readFileSync(file, "utf8");
    } catch (error) {
        if (error?.code === "ENOENT") return {marks: {}, known: false, status: "missing"};
        return {marks: {}, known: false, status: "unreadable"};
    }
    try {
        const parsed = JSON.parse(text);
        return isValidState(parsed) ? {marks: parsed.users, known: true, status: "ok"} : {marks: {}, known: false, status: "corrupt"};
    } catch {
        return {marks: {}, known: false, status: "corrupt"};
    }
}

/**
 * @param options.stateDir  az állapot-könyvtár — null/üres: a vízjel KI van kapcsolva (csendben)
 * @param options.rotate    (userId, section) => ígéret — a generáció forgatása (syncGeneration.js)
 * @param options.log       {info, problem} — a napló (log.js logInfo / logProblem)
 * @param options.delayMs   a kötegelt fájlírás késleltetése
 * @returns {{enabled, status, observe, flushSync}}
 */
function createWatermark({stateDir, rotate, log, delayMs = FLUSH_DELAY_MS}) {
    if (!stateDir) return {enabled: false, status: "disabled", observe: async () => undefined, flushSync: () => undefined};

    const file = path.join(stateDir, FILE);
    const loaded = load(file);
    /* EGY sor a fájl állapotáról, betöltéskor — nem felhasználónként. A hiány az első induláskor
       várható (tájékoztatás); a sérült vagy olvashatatlan fájl rendellenesség (a hibakövetőbe). */
    if (loaded.status === "missing") log.info("A vízjel-fájl még nincs (első indulás?) — minden szinkron-generáció egyszer forog.");
    else if (loaded.status !== "ok") log.problem(`A vízjel-fájl ${loaded.status === "corrupt" ? "sérült" : "olvashatatlan"} — minden szinkron-generáció egyszer forog.`);
    const marks = loaded.marks;
    const firstSeen = new Set();
    let timer = null;

    function flushSync() {
        if (timer !== null) clearTimeout(timer);
        timer = null;
        const temporary = file + ".tmp";
        const handle = fs.openSync(temporary, "w", 0o600);
        try {
            fs.writeSync(handle, JSON.stringify({version: VERSION, users: marks}) + "\n");
            fs.fsyncSync(handle);
        } finally {
            fs.closeSync(handle);
        }
        fs.renameSync(temporary, file);
        const directory = fs.openSync(stateDir, "r");
        try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    }

    const schedule = () => {
        if (timer !== null) return;
        timer = setTimeout(() => {
            timer = null;
            try { flushSync(); } catch (error) { log.problem(`A vízjel-fájl írása elszállt: ${error?.code ?? error?.name}`); }
        }, delayMs);
        timer.unref?.();
    };

    /**
     * Egy számláló-érték megfigyelése.
     *
     * @param written  igaz, ha az érték egy LÉPTETÉS utáni (annak SZIGORÚAN nagyobbnak kell
     *                 lennie a valaha látottnál); hamis, ha egy olvasásé (az legalább akkora)
     * @returns igaz, ha a generáció forgott
     */
    async function observe(userId, section, value, {written}) {
        const user = String(userId);
        const recorded = marks[user]?.[section];
        const regressed = recorded !== undefined && (written ? value <= recorded : value < recorded);
        const key = `${user}\u0000${section}`;
        const unknownPast = !loaded.known && !firstSeen.has(key);
        firstSeen.add(key);
        if (regressed || unknownPast) await rotate(user, section);
        /* A visszaesés az esemény: egy adatbázis-visszaállítás jele, amiről tudni kell. */
        if (regressed) log.problem(`Visszaesett változás-számláló (${section}: ${value}, a valaha látott ${recorded}) — a szinkron-generáció forgott.`);
        if (recorded === undefined || value > recorded || regressed) {
            marks[user] = {...marks[user], [section]: value};
            schedule();
        }
        return regressed || unknownPast;
    }

    return {enabled: true, status: loaded.status, observe, flushSync};
}

/* LEÁLLÁSKOR a vízjel a lemezre: a kötegelt írás ~1 másodpercet vár, a systemd leállítása
   (SIGTERM) ennél hamarabb érkezhet — a legutóbb látott értékek nélkül egy közvetlenül utána
   következő visszaállítást nem ismerne fel. Az írás hibája nem tarthatja vissza a leállást, de
   a naplóba kerül. A `proc` paraméter (alapból a valódi `process`), hogy a teszt utánozhassa. */
function flushOnShutdown(watermark, {proc = process, onError}) {
    for (const signal of ["SIGTERM", "SIGINT"]) {
        proc.once(signal, () => {
            try { watermark.flushSync(); } catch (error) { onError(error); }
            proc.exit(0);
        });
    }
}

module.exports = {createWatermark, flushOnShutdown, FILE};
