/* A SZINKRON GENERÁCIÓJA — felhasználónként és szekciónként egy véletlen azonosító, ami
   egy adatbázis-visszaállítás után FOROG (E2EE.md 11., a user döntése 2026-10-05).

   MIÉRT KELL. A szinkron kurzora a felhasználó szekció-számlálójának egy értéke (syncCursor.js).
   Ha az adatbázist mentésből visszaállítják, a számláló visszaeshet egy kliens kurzora alá —
   és ha közben egy másik eszköz ír, a számláló „utolérheti" a régi kurzort: attól kezdve a
   régi kurzorú kliens a közbenső írásokat soha nem kapná meg, és a már nem létező állapotot
   mutatná, NÉMÁN. A generáció ezt hangossá teszi: amikor forog, minden régi kurzor érvénytelen,
   és a kliens teljes újraszinkront kap.

   KI FORGATJA:
     - a szinkron, ha egy kliens a számlálónál NAGYOBB kurzort mutat (ez csak visszaesés után
       lehetséges, syncCursor.js resolveCursor);
     - a vízjel (counterWatermark.js), ha egy számláló a valaha látott legnagyobb értéke alá esik;
     - a visszaállítás utáni kézi szkript (scripts/rotate-sync-generations.js) — a teljes
       lemezkép visszaállítására, amikor a vízjel is visszaáll.

   A HIÁNYZÓ (vagy sérült) generáció helyett új születik — ez a biztonságos irány: a legrosszabb
   eset egy fölösleges teljes újraszinkron, nem egy kimaradt változás. */
const crypto = require("node:crypto");
const Users = require("./models/users");
const {GENERATION_PATTERN} = require("./syncCursor");

// 16 véletlen bájt base64url-ben: 22 karakter, időt vagy sorszámot nem hordoz.
const newGeneration = () => crypto.randomBytes(16).toString("base64url");

/* A generáció FORGATÁSA: új véletlen érték — minden addigi kurzor érvénytelen. */
async function rotateGeneration(userId, section) {
    const generation = newGeneration();
    const result = await Users.updateOne({_id: userId}, {$set: {["syncGenerations." + section]: generation}});
    if (result?.matchedCount !== 1) throw new Error("A szinkron-generáció forgatása nem talált felhasználót.");
    return generation;
}

/* A szekció JELENLEGI generációja — ha még nincs (vagy nem a várt alakú), most születik. A
   szinkron a felhasználónkénti zár alatt hívja, tehát két születés nem versenyezhet. */
async function generationOf(userId, section) {
    const user = await Users.findById(userId, {syncGenerations: 1}).lean();
    if (user === null || user === undefined) throw new Error("A szinkron-generáció olvasása nem talált felhasználót.");
    const current = user.syncGenerations?.[section];
    return typeof current === "string" && GENERATION_PATTERN.test(current) ? current : rotateGeneration(userId, section);
}

/* MINDEN generáció eldobása (a visszaállítás utáni szkript): a következő szinkron mindenhol új
   generációt kap, tehát minden kliens teljes újraszinkront. */
const dropAllGenerations = () => Users.updateMany({}, {$unset: {syncGenerations: ""}});

module.exports = {generationOf, rotateGeneration, dropAllGenerations};
