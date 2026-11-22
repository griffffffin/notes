/* Napi JSON-export - éjfélkor fut (notes-export.timer). Egy szekció akkor kap új
   fájlt (az előző nap dátumával), ha a LEGUTÓBBI MENTÉSE ÓTA változott: ezt a
   felhasználók szekciónkénti változás-számlálója mondja meg (src/changes.js -
   minden írás lépteti, a törlés is), a legutóbb mentett értéket pedig a
   mentés-könyvtár állapotfájlja őrzi (exportState.js). JSON, mert az adat
   beágyazott (tasks, később alsorok) - ezt a CSV nem viszi hűen. Régi exportot
   csak akkor töröl, ha van nála frissebb, nem üres mentés.

   KORÁBBAN az elemek updatedAt-jéből döntött („volt-e aznapi módosítás"). Az egy
   TÖRLÉST nem látott, ha az senkit nem tolt el (a törölt elem időbélyegét nincs
   honnan olvasni) - a mentés kimaradt, és a következőig a törölt elemet őrizte. És
   egy kimaradt éjszakai futás után a bepótló futás csak a „tegnapot" nézte, a
   korábbi napok változásait nem. A számláló mindkettőt zárja: amíg egy mentés el nem
   viszi, a változás „mozdult" marad.

   MINDEN szekciót ment, nem csak a to-dót: szekciónként KÜLÖN fájlba
   (to-dos-DATE.json, quotes-DATE.json…), külön döntéssel és retencióval. Hogy
   MELYIK szekciókat, azt nem itt soroljuk fel: a modellek mondják meg magukról
   (exportSections.js). */
const mongoose = require("mongoose");
const fs = require("fs");
const path = require("path");
/* Az env-et a Node tölti a `--env-file`-lal (l. deploy/notes-export.service ExecStart:
   `node --env-file=.env scripts/daily-export.js`, WorkingDirectory=/opt/notes/backend).
   Korábban itt `dotenv` állt; leváltva a natív kapcsolóra (l. src/app.js indoklása).
   Kézi futtatáshoz: `node --env-file=.env scripts/daily-export.js` a backend gyökeréből. */
const {discoverSections} = require("./exportSections");
const {enrollmentRecord} = require("./exportEnrollment");
const {readState, countsOf, sectionChanged, withSection, writeState, writeDurably} = require("./exportState");
const Users = require("../src/models/users");
const {sectionKey} = require("../src/changes");
const {localDateString} = require("../src/localDate");

/* FIGYELEM: ez egy VALÓDI, a gépen létező könyvtár neve, nem kódbeli azonosító -
   átnevezni csak a gépen lévő könyvtárral EGYÜTT szabad. (Egy többesszámosító
   refaktor egyszer "to-dos"-ra írta át, amitől a napi mentés némán kimaradt: a
   szolgáltatás elhasalt, de ezt csak a journal tudta.) A testvére a teljes mentés
   könyvtára a deploy/full-backup.sh-ban - a kettő közös gyökerét a
   backupPaths.test.js őrzi. */
const EXPORT_DIR = process.env.EXPORT_DIR || "/opt/backups/notes/daily";
// Szekciónként ennyi LEGFRISSEBB exportfájlt tartunk meg, a többit töröljük.
const RETENTION_COUNT = 30;

/* Egy szekció exportja: a teljes (szűkített) tartalom egy fájlba. Hogy KELL-e, azt a
   hívó dönti el (runExport) - ez csak ír. */
/* A SIKERES FUTÁS JELE (2026-11-05). A napi mentés CSAK változáskor ír új fájlt, tehát a legfrissebb
   fájl kora nem mondja meg, fut-e még a mentés: változás nélküli hetek után is „régi". A napi
   ellenőrzés ebből 7 nap után TÉVES riasztást adott (2026-10 végén hetekig), és a megszokott téves
   riasztás mellett a valódi is elsikkadt volna. Ezért minden teljes, hibátlan futás a végén kiírja
   ezt a jelet (a futás időpontjával) - akkor is, ha semmi nem változott; a frissességet a jel kora
   mutatja. */
const LAST_SUCCESS_FILE = ".last-success";

async function exportSection({section, scope, exportDir, labelDate}) {
    /* A rendezés kulcsa a lista sorrendje, (order, _id) - holtversenyben is
       determinisztikus, így két egymást követő napi fájl diffelhető. */
    const documents = await section.model.find(scope).sort("user order _id").lean();
    /* A fájlnév dátuma a LEZÁRT nap (labelDate), HELYI idő szerint (l. localDate.js). Az
       ISO-alak itt egy napot visszalépne: a helyi éjfél UTC-ben az előző nap
       22:00 (nyáron), amitől a mentés címkéje hazudna egy napot. */
    const file = path.join(exportDir,
        section.name + "-" + localDateString(labelDate) + ".json");
    /* 0640: az export a felhasználó adatait tartalmazza, tehát MÁSNAK semmit - de a
       CSOPORTNAK olvashatónak kell lennie. A könyvtár setgid bites és a csoportja az
       a felhasználó, aki a mentést a másik gépre lehúzza (deploy/setup-backup-permissions.sh),
       így az itt született fájl automatikusan az ő csoportjába kerül.

       KORÁBBAN 0600 ÁLLT ITT, és az akkor helyes volt: az exportot ugyanaz a
       felhasználó írta, aki lehúzta. 2026-08-22-én az export külön szolgáltatás-
       felhasználóra került (deploy/notes.service), és ezzel a 0600 NÉMÁN elvágta
       volna a mentés-lehúzást - a fájl megszületik, a szkript sikert jelent, csak
       a másik gép nem tudja elolvasni. Mérve, kézi próbán derült ki.

       TARTÓSAN írjuk (fsync, l. exportState.js writeDurably): az állapotfájl csak
       ezután rögzíti, hogy a szekció le van mentve - egy áramszünet ne hagyhasson
       üres fájlt egy „kész" feljegyzés mögött. */
    writeDurably(file, JSON.stringify(documents, null, 2) + "\n", 0o640);
    console.log(`[${section.name}] ${documents.length} dokumentum exportálva: ${file}`);
}

/* Retenció EGY szekcióra: a RETENTION_COUNT legfrissebb fájlt tartjuk meg, a
   többit töröljük - DE csak akkor, ha a szekció legfrissebb mentése érvényes,
   nem üres JSON-tömb (legalább egy elemmel): üres/hibás friss mentés ne
   tüntethesse el a még adatot őrző régieket. A szűrés a szekció fájlnév-
   előtagjára megy, hogy a szekciók retenciója NE keveredjen (a quotes friss
   mentése ne törölhessen régi to-dos-fájlt). */
function retainSection(section, exportDir) {
    const prefix = section.name + "-";
    const files = fs.readdirSync(exportDir)
        .filter((name) => name.startsWith(prefix) && name.endsWith(".json"))
        .map((name) => ({name, path: path.join(exportDir, name)}))
        .sort((a, b) => fs.statSync(b.path).mtimeMs - fs.statSync(a.path).mtimeMs);   // legfrissebb elöl
    if (files.length <= RETENTION_COUNT) return;

    let newestHasData = false;
    try {
        const parsed = JSON.parse(fs.readFileSync(files[0].path, "utf8"));
        newestHasData = Array.isArray(parsed) && parsed.length >= 1;
    } catch { newestHasData = false; }

    if (!newestHasData) {
        console.log(`[${section.name}] A legfrissebb export üres vagy hibás - retenciós törlés kihagyva.`);
        return;
    }
    // A RETENTION_COUNT legfrissebbet megtartjuk (a lista elején), a többit töröljük.
    for (const file of files.slice(RETENTION_COUNT)) {
        fs.unlinkSync(file.path);
        console.log(`[${section.name}] Régi export törölve: ${file.name}`);
    }
}

/* A BEIRATKOZÁS EXPORTJA - a mentés ÖNMAGÁBAN visszafejthetőségéhez (l. exportEnrollment.js
   és E2EE.md 7.). Külön a szekció-exporttól: a beiratkozás nem szekció (nincs napi
   módosítás-ablaka, nem idősor, hanem jelenállapot), ezért stabil néven, retenció
   nélkül írjuk, és csak ha nem üres - üres/félkész fájl ne írja felül a jót.

   CSAK A TULAJDONOSÉ, mint a szekcióké (l. main): a decrypt-export úgyis EGY fiók rekordját
   várja, és más fiók kulcsanyagának itt nincs keresnivalója. */
async function exportEnrollment({Users, exportDir, exportUserId}) {
    const user = await Users.findById(exportUserId).lean();
    const record = enrollmentRecord(user);
    if (!record) {
        console.log("A fiók nincs E2EE-beiratkozva - nincs beiratkozás-export (a régi mentések nyíltak).");
        return;
    }
    const file = path.join(exportDir, "enrollment.json");
    // 0640, mint a szekció-fájlok: a csoport (a mentés-lehúzó) olvassa, más senki.
    writeDurably(file, JSON.stringify(record, null, 2) + "\n", 0o640);
    console.log(`Beiratkozás exportálva: ${file}`);
}

/**
 * Egy teljes mentés-futás, adatbázis-kapcsolat NÉLKÜL (a modelleket a hívó adja) -
 * így a döntés a teljes útján tesztelhető (daily-export.test.js).
 *
 * @param sections      a mentendő szekciók (exportSections.js discoverSections)
 * @param Users         a felhasználó-modell (számlálók + beiratkozás)
 * @param exportDir     a mentés-könyvtár
 * @param exportUserId  a tulajdonos fiókja - KÖTELEZŐ (l. main: más fiók adatát nem mentjük)
 * @param discoveryErrors  a szekció-felderítés hibái (tömb; üres = minden szekció ismert) - a
 *                      sikeres-futás jele csak hibátlan felderítésnél frissül
 * @param labelDate     a fájlnevek dátuma (az előző nap)
 */
async function runExport({sections, discoveryErrors, Users, exportDir, exportUserId, labelDate}) {
    /* Kötelező, nincs alapértéke: egy elfelejtett paraméter különben „nem volt hiba"-ként frissítené
       a sikeres-futás jelét egy hiányos mentés után. */
    if (!Array.isArray(discoveryErrors)) throw new TypeError("A discoveryErrors kötelező (tömb).");
    /* Második zár a main ellenőrzése mögött: ha valaha egy másik hívó szűkítés nélkül hívná, ne
       essen vissza „mindenki"-re - az egy üres szűrő ({}) volna, ami minden fiókot kimentene. */
    if (!isOwnerId(exportUserId)) throw new Error("A napi mentéshez a tulajdonos fiókja kell (EXPORT_USER_ID).");
    const scope = {user: exportUserId};

    const {state: recorded, status} = readState(exportDir);
    if (status === "missing") console.log("Nincs mentés-állapot (első futás) - minden szekció mentődik.");
    if (status === "corrupt") console.error("A mentés-állapot olvashatatlan - minden szekció mentődik.");
    let state = recorded;

    /* A SZÁMLÁLÓK A LEMENTÉS ELŐTT olvasódnak - és ez a sorrend a protokoll lényege.
       Az írás UTÁN léptető számláló (src/changes.js) így ezt garantálja: ha egy írás
       a lementés közben ér célba (és a fájlból kimarad), az utána következő
       léptetése már nincs benne az itt rögzített értékben, tehát a következő futás
       újra menti a szekciót. Fordított sorrendben a lementés UTÁN olvasott számláló
       épp ezt a késői írást „nyelné le". */
    const users = await Users.find({_id: exportUserId}, {changes: 1}).lean();
    /* A TULAJDONOS FIÓKJA NINCS MEG (2026-11-05): elírt, de jó alakú azonosító, vagy újra létrehozott
       fiók. Enélkül a mentés CSENDBEN üres maradna: egyik szekció sem „változott", nem születne fájl,
       és ez kívülről pont úgy nézne ki, mint egy változás nélküli nap. Ezért hangosan leállunk, még
       mielőtt bármit írnánk - a hibát a Pi levélben is jelzi (OnFailure=, l. deploy/notes-export.service). */
    if (users.length === 0) {
        throw new Error("A tulajdonos fiókja (EXPORT_USER_ID) nincs az adatbázisban - nem mentettem semmit.");
    }

    for (const section of sections) {
        const counts = countsOf(users, sectionKey(section.model));
        if (!sectionChanged(state, section.name, counts)) {
            console.log(`[${section.name}] A legutóbbi mentés óta nem változott - nincs export.`);
        } else {
            await exportSection({section, scope, exportDir, labelDate});
            /* Szekciónként, AZONNAL rögzítjük: ha egy későbbi szekció elszáll, az
               eddigiek ne mentődjenek újra fölöslegesen - és az elszállt se kerüljön
               be, hiszen a fájlja nem készült el. */
            state = withSection(state, section.name, counts);
            writeState(exportDir, state);
        }
        retainSection(section, exportDir);
    }

    await exportEnrollment({Users, exportDir, exportUserId});

    /* A SIKERES FUTÁS JELE - CSAK a teljes, hibátlan futás végén (l. LAST_SUCCESS_FILE). Hibás
       szekció-nyilatkozatnál a többi szekció mentődik, de a jel NEM frissül: a mentés nem teljes. */
    if (discoveryErrors.length === 0) {
        writeDurably(path.join(exportDir, LAST_SUCCESS_FILE), new Date().toISOString() + "\n", 0o640);
    }
}

async function main() {
    /* A felderítés a kapcsolat ELŐTT fut, de a hibái NEM állítják meg a mentést:
       ami nyilatkozott, azt lementjük, és a hibás/hiányzó nyilatkozatokkal a
       futás VÉGÉN szállunk el (l. lentebb). Egy elfelejtett nyilatkozat így nem
       viszi magával a többi szekció aznapi mentését. */
    /* Kinek az adatait mentjük. Az azonosító a .env-ből jön, NEM a kódból:

       Egy ObjectId nem a program része, hanem EZ a gép EZ a telepítése - ugyanolyan
       gépfüggő adat, mint az IP-cím, ami szintén nincs a repóban. A repo publikus lesz:
       egy odaírt azonosító a szemlélőnek semmit nem mond, és hazudna abban a
       pillanatban, amikor a fiókot újra kellene hozni.

       A NAPI MENTÉS A TULAJDONOS SAJÁT ADATA - más fiókét SOHA nem menti (a user elve,
       2026-11-05: „mások dolgait semmiképp ne lássam"). Ez a mentés titkosítatlanul hagyja el a
       szervert, tehát egy hiányzó vagy elírt azonosító nem eshet vissza „mindenki"-re
       (régen ez volt a viselkedés): ilyenkor HANGOSAN leállunk, még az adatbázis ELŐTT, és
       semmit nem írunk. Az egész adatbázis mentése a napi teljes dump dolga. A szűkítés a DÖNTÉSBEN
       is érvényes, nem csak a fájl tartalmában: enélkül egy MÁSIK fiók írása indítana exportot
       a mi változatlan adatunkról - nap mint nap ugyanaz a fájl, más néven. */
    const exportUserId = process.env.EXPORT_USER_ID;
    if (!isOwnerId(exportUserId)) {
        console.error("Export hiba: hiányzik vagy hibás alakú az EXPORT_USER_ID (24 hexa-jegy kell) - " +
            "a napi mentés csak a tulajdonos adatát menti, más fiókét nem; nem mentettem semmit.");
        process.exit(1);
    }

    const {sections, errors} = discoverSections();
    console.log(`Mentendő szekciók: ${sections.map((section) => section.name).join(", ") || "egy sem"}`);

    await mongoose.connect(process.env.DATABASE);

    /* A fájlnevek dátuma az ELŐZŐ nap: a futás éjfélkor indul, és az addigi napot
       zárja le. (A döntéshez az idő már nem kell - azt a számláló adja.) */
    const labelDate = new Date();
    labelDate.setHours(0, 0, 0, 0);
    labelDate.setDate(labelDate.getDate() - 1);

    await runExport({
        sections, discoveryErrors: errors, Users, exportDir: EXPORT_DIR, exportUserId, labelDate,
    });

    await mongoose.disconnect();

    /* A hibák a MENTÉSEK UTÁN buknak ki, de ki kell bukniuk: a nem-nulla kilépési
       kódtól a systemd hibás futásként naplózza a notes-export.service-t, tehát a
       hiányzó nyilatkozat nem tűnik el csak azért, mert a többi szekció mentése
       sikerült. Ez a "hangos, de nem pusztító" viselkedés lényege. */
    if (errors.length > 0) {
        for (const message of errors) console.error("Export hiba:", message);
        process.exit(1);
    }
}

/* A tulajdonos azonosítója: PONTOSAN egy ObjectId szöveg-alakja. A környezetből jön (kívülről),
   tehát alakra is ellenőrizzük - egy elírt érték különben egy senkire sem illő szűrő lenne, és a
   mentés csendben üres maradna. */
function isOwnerId(value) {
    return typeof value === "string" && /^[0-9a-f]{24}$/.test(value);
}

/* A futás CSAK közvetlen indításkor (`node scripts/daily-export.js`) - importáláskor
   (daily-export.test.js) nem, a teszt a runExport-ot hívja adatbázis nélkül. */
module.exports = {runExport, LAST_SUCCESS_FILE};

if (require.main === module) main().catch((error) => {
    console.error("Export hiba:", error.message);
    process.exit(1);
});
