/* AZ ÁTÁLLÁS A RITKA SORSZÁMOZÁSRA — a MEGLÉVŐ adaton (src/ordering.js, E2EE.md 6.3/D1).

   MIT CSINÁL. Szekciónként és felhasználónként sorba rendezi az elemeket a lista
   kulcsa szerint, (order, _id), és a RANG szerinti új sorszámot adja nekik:
   (rang + 1) · GAP. A sűrű 1, 2, 3, … sorozatból így 65536, 131072, 196608, … lesz: a
   sorrend nem változik, csak hely kerül a szomszédok közé — a beszúrás onnantól
   felezés, nem eltolás.

   MIÉRT A RANGBÓL, és nem `order × GAP`-ből. Mert a rang a SORRENDBŐL jön, nem a
   számokból: egy hézagos, holtversenyes vagy már részben átállított lista is helyes
   eredményt ad, és egy MÁSODIK futtatás ugyanazt a rangot, tehát ugyanazt az értéket
   számolja — nincs mit írnia. (Egy `order × GAP` szkript a második futtatásnál újra
   szorozna, és pár futtatás után kiszaladna a határból.) A kód átállás nélkül is
   helyesen működik — a sűrű listát a hely-számítás újraosztással kezeli —, csak eleinte
   gyakran osztana újra; ez a szkript ezt egyszer, előre elvégzi.

   FÉLBESZAKADÁS. Tranzakció nincs (mérve: a FerretDB v2 a `commitTransaction`-t sem
   ismeri), tehát a sok írás félbeszakadhat. A SORREND-MEGTARTÓ írási sorrend
   (ordering.js orderPreservingSequence) miatt a lista ekkor is rendezett marad — a
   félbemaradt állapotban is ugyanaz a sorrend látszik —, és egy újabb futtatás a
   rangból folytatja: befejezi, amit az előző elkezdett.

   A VÁLTOZÁS-SZÁMLÁLÓ ÉS A VÁLTOZÁS-JEL. Ahol a szkript ír, ott lépteti a felhasználó szekció-
   számlálóját (src/changes.js), előtte és utána — a következő napi mentés így az új
   sorszámokat viszi —, és minden átírt dokumentum SAJÁT `seq`-et kap egy lefoglalt blokkból
   (a szinkron kurzora ezen áll, E2EE.md 6.4). Közben a régi `updatedAt`-et TÖRLI (E2EE.md
   6.3/D7): a mező a sémából kikerült, a régi dokumentumokon viszont ott maradna, és a dump a
   szerkesztés idejét továbbra is kiadná. Az a dokumentum is erre a sorsra jut, amelynek a
   sorszáma már a rang szerinti értéken áll, de még nincs érvényes `seq`-je, vagy van
   `updatedAt`-je — így az átállás után minden elem a szinkron számára látható.

   AMIHEZ NEM NYÚL: az a lista, amelyben sorszám NÉLKÜLI (vagy nem szám sorszámú) elem
   van. Annak a helye nem kiszámítható, és egy néma találgatás pont az a beavatkozás
   lenne, amit ez a projekt kerül: a szkript megnevezi, és hibával lép ki.

   FUTTATÁS — a notes.service LEÁLLÍTÁSA UTÁN: a felhasználónkénti zár (src/userLock.js)
   csak az alkalmazás folyamatán belül véd, egy külön szkriptről nem tud.
     node --env-file=.env scripts/check-ordering.js           (előtte: ép-e az adat)
     node --env-file=.env scripts/spread-ordering.js          (száraz futás: mit tenne)
     node --env-file=.env scripts/spread-ordering.js --write  (elvégzi)
     node --env-file=.env scripts/check-ordering.js           (utána)
   Kilépési kód: 0 = kész (vagy nem volt teendő), 1 = hiba vagy kihagyott lista. */
const mongoose = require("mongoose");
const {discoverSections} = require("./exportSections");
const {GAP, compareItems, orderPreservingSequence} = require("../src/ordering");
const {countChanges} = require("../src/changes");
const {isValidSeq} = require("../src/seq");

/* Egy rendezett bulkWrite ennyi írást visz. MÉRVE (FerretDB a Pi-n, idézet-alakú
   elemekkel, ezzel a szkripttel): az átállítás 10 000 elemen 10 s, 50 000-en 53 s —
   ~1 ms/elem. A köteg mérete a memóriát és egy kérés méretét korlátozza; hogy a
   sebességre hogyan hat, azt nem mértük. */
const BATCH = 500;

/* Rangsorolható-e a lista: minden elemnek véges szám a sorszáma. A hibás elemek
   azonosítói — üres tömb, ha a lista átállítható. */
const unrankable = (items) => items
    .filter((item) => typeof item.order !== "number" || !Number.isFinite(item.order))
    .map((item) => String(item._id));

/**
 * Egy felhasználó egy szekciójának átállítási terve — TISZTA függvény.
 *
 * @param items  az elemek ({_id, order}), bármilyen sorrendben
 * @returns a változó elemek ({_id, from, to}), a sorrend-megtartó írási sorrendben —
 *          üres, ha a lista már a rang szerinti értékeken áll
 */
function spreadPlan(items) {
    const ranked = [...items].sort(compareItems);
    return orderPreservingSequence(ranked.map((item, index) =>
        ({_id: item._id, from: item.order, to: (index + 1) * GAP})));
}

/* A terv kiegészítése: azok az elemek, amelyek sorszáma már jó (a spreadPlan nem írná őket),
   de nincs érvényes változás-jelük, vagy még ott a régi `updatedAt`-jük. A sorszámuk nem
   változik, tehát a sorrend-megtartó sorrendre nincs gondjuk — a terv VÉGÉRE kerülnek. */
function restampPlan(items, plan) {
    const planned = new Set(plan.map((change) => String(change._id)));
    return items
        .filter((item) => !planned.has(String(item._id)) && (!isValidSeq(item.seq) || item.updatedAt !== undefined))
        .map((item) => ({_id: item._id, from: item.order, to: item.order}));
}

/* A terv végrehajtása: rendezett kötegekben, a sorrendet megtartva — a kötegek
   egymás után futnak, tehát az írási sorrend a kötegeken át is érvényes. A `user` a
   szűrőben is: egy elrontott terv se nyúlhasson más adatához. Ez MÁSODIK védvonal, és
   a tesztek nem őrzik: a terv azonosítói a felhasználó saját elemeiből jönnek, tehát a
   kivétele ma semmit nem változtat (mutáció-próbával mérve: ekvivalens mutáns). */
async function applyPlan(Model, user, plan, reserve) {
    const first = await reserve(plan.length);
    for (let start = 0; start < plan.length; start += BATCH) {
        /* `strict: false` SZÁNDÉKOS, és csak itt: a sémából kikerült `updatedAt` `$unset`-jét a
           Mongoose alapból CSENDBEN eldobja — MÉRVE (2026-10-05, mongoose 8.24, valódi
           FerretDB-n): a bulkWrite után a mező a dokumentumban maradt, `strict: false`-szal
           eltűnt. A frissítés mezői ettől még kézzel felsoroltak (order, seq, updatedAt) —
           ismeretlen mező nem juthat be. */
        await Model.bulkWrite(plan.slice(start, start + BATCH).map((change, index) => ({updateOne: {
            filter: {_id: change._id, user},
            update: {$set: {order: change.to, seq: first + start + index}, $unset: {updatedAt: ""}},
        }})), {ordered: true, strict: false});
    }
}

/**
 * Az átállítás minden szekcióra és felhasználóra — adatbázis-kapcsolat NÉLKÜL (a
 * modelleket a hívó adja), hogy a teszt a teljes útját bejárhassa.
 *
 * @param sections  a szekciók (exportSections.js discoverSections)
 * @param write     false: csak kiírja, mit tenne (száraz futás)
 * @returns {writes, skipped} — az írások száma és a KIHAGYOTT listák száma
 */
async function runSpread({sections, write, log = console.log, warn = console.error}) {
    let writes = 0, skipped = 0;
    for (const section of sections) {
        const items = await section.model.find({}, {user: 1, order: 1, seq: 1, updatedAt: 1}).lean();
        const byUser = new Map();
        for (const item of items) {
            const user = String(item.user);
            if (!byUser.has(user)) byUser.set(user, []);
            byUser.get(user).push(item);
        }
        for (const [user, userItems] of byUser) {
            const bad = unrankable(userItems);
            if (bad.length > 0) {
                skipped++;
                warn(`${section.name}: a(z) ${user} listája KIHAGYVA — ${bad.length} elemnek nincs ` +
                    `rangsorolható sorszáma (${bad.slice(0, 10).join(", ")}${bad.length > 10 ? ", …" : ""}).`);
                continue;
            }
            const spread = spreadPlan(userItems);
            const plan = [...spread, ...restampPlan(userItems, spread)];
            log(`${section.name}: a(z) ${user} — ${userItems.length} elem, ${plan.length} írás` +
                (write ? "" : " (száraz futás, nem írt)"));
            if (write && plan.length > 0) {
                await countChanges(section.model, user, ({reserve}) => applyPlan(section.model, user, plan, reserve));
                writes += plan.length;
            }
        }
    }
    return {writes, skipped};
}

async function main() {
    const write = process.argv.includes("--write");
    /* A szekciókat a MODELLEK mondják meg, nincs kézi lista — ugyanaz a felderítés, amit a
       napi export és a check-ordering használ. */
    const {sections, errors} = discoverSections();
    for (const error of errors) console.error(error);
    await mongoose.connect(process.env.DATABASE);
    const {writes, skipped} = await runSpread({sections, write});
    await mongoose.disconnect();
    console.log(write ? `\nKész: ${writes} írás.` : "\nSzáraz futás — írni a --write kapcsolóval lehet.");
    if (errors.length > 0 || skipped > 0) process.exit(1);
}

module.exports = {spreadPlan, runSpread};

if (require.main === module) main().catch(async (error) => {
    console.error("Az átállítás elhasalt:", error);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
});
