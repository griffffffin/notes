/* A SZINKRON-VÉGPONT — „mi változott X óta?" (E2EE.md 6.4). Szekciótól független: a modell
   paraméter, a mai bekötés a quotes-é (routes.js), a to-do szinkronja később ugyanezt kapja.

   A PROTOKOLL, RÖVIDEN. A kliens a legutóbb kapott, átlátszatlan kurzort küldi (`{cursor}`, új
   eszköznél `null`). A szerver a felhasználó szekciójának változás-jelein (seq, changes.js)
   lépked: a kurzortól a számlálóig a változott elemeket ÉS a sírköveket (deletions.js) adja,
   seq-sorrendben, lapokban. Minden lap a (kurzor, következő] tartományt TELJESEN lefedi — így egy
   megszakadt szinkron a mentett kurzorról pontosan folytatható. A sírkövek ugyanabban a seq-
   ablakban jönnek, mint az elemek (a 6.4 eredeti „a záró lap hozza" szabálya folytatáskor
   sírköveket veszített volna — javítva 2026-10-05). A záró lap (`done`) az elemszámot is hozza:
   a kliens a tükrét ehhez méri (elemszám-riasztó, F3b).

   A VÁLASZ: {cursor, reset, items: [{_id, ciphertext, order, seq}], deleted: [{_id, seq}], done,
   count?}. A mezőket KÉZZEL soroljuk fel (CLAUDE.md 7.): a `.lean()` olvasáson nem fut a modell
   toJSON-whitelistje, tehát semmi más nem hagyhatja el a szervert, mint ami itt áll — a
   tulajdonos azonosítója soha. A `reset` OKÁT a válasz nem mondja meg (least disclosure); a
   visszaesés a naplóba kerül. A következő lap kurzora a `Sync-Next` fejlécben is (lap-átfedés).

   A ZÁR CSAK A LAP ÉPÍTÉSÉIG tart, a küldésig nem: a felhasználónkénti zár (userLock.js) alatt
   olvasunk — így egy írás sosem esik a lap közepébe —, de a kész lapot már a záron kívül küldjük.
   Ha a zár a válasz végéig tartana (mint az írásoknál a serializePerUser), egy lassú hálózaton a
   következő lap olvasása az előző letöltését várná, és a lap-átfedés elveszne. A záron BELÜL
   közös olvasási helyet is kérünk (readSlots.js): a szerveren egyszerre legfeljebb kettő fut.

   A LAP MEMÓRIÁJA KORLÁTOS: előbb a „fejeket" olvassuk (seq + méret — a borítékok nélkül), ezekből
   tervezzük meg a lapot (legfeljebb PAGE_RECORDS rekord és PAGE_BYTES bájt, de legalább egy), és
   csak a kiválasztott seq-tartomány borítékait töltjük be. Egy boríték legfeljebb 1 MB
   (validateQuote.js) — enélkül egy 1000 nagy elemből álló ablak gigabájtokat húzhatna a
   memóriába, és a teljes szolgáltatást vinné le. A méretet az adatbázis számolja (`$bsonSize`;
   MÉRVE 2026-10-20: a FerretDB v2.7 támogatja).

   A SEQ-ABLAK ALKALMAZKODIK: a számláló az évek alatt jóval túlnő az elemszámon (minden írás új
   seq-et ad, a régi eltűnik), tehát a seq-tér ritkás lehet. Az ablak a talált sűrűséghez nő
   (legfeljebb MAX_GROWTH-szorosára egy lépésben, MAX_WIDTH-ig), sűrű tartományban szűkül. A
   rendezett `seq >` lekérdezés helyett mindig KORLÁTOS ablak: a FerretDB a rendezést nem az
   indexből adja, hanem külön lépésben, laponként a teljes maradékon (MÉRVE, E2EE.md 6.2 B). */
const express = require("express");
const Users = require("../models/users");
const Tombstones = require("../models/tombstones");
const serverError = require("../serverError");
const {logProblem} = require("../log");
const {withUserLock} = require("../userLock");
const {countChanges, sectionKey} = require("../changes");
const {ownedMatch, countOwned} = require("../ownership");
const {generationOf, rotateGeneration} = require("../syncGeneration");
const {parseCursor, formatCursor, resolveCursor, SYNC_NEXT_HEADER} = require("../syncCursor");
const watermark = require("../watermark");
const {createSlots} = require("../readSlots");

// Egy lap legfeljebb ennyi rekord (elem + sírkő) és nagyjából ennyi bájt — de legalább egy rekord.
const PAGE_RECORDS = 1000;
const PAGE_BYTES = 1000000;
// Egy sírkő a válaszban (`{_id, seq}`) — a lap bájt-keretéhez elég a felső becslés.
const TOMBSTONE_BYTES = 64;
// A seq-ablak szélessége: indulás, alsó és felső határ, és a legnagyobb növekedés egy lépésben.
const FIRST_WIDTH = 1000;
const MIN_WIDTH = 256;
const MAX_WIDTH = 65536;
const MAX_GROWTH = 8;

// Egyszerre legfeljebb ennyi szinkron-olvasás a szerveren, az összes fiókot együtt számolva.
const readSlots = createSlots(2);

/* A (lo, hi] seq-ablak FEJEI — elemek és sírkövek, seq szerint rendezve, a borítékok nélkül. */
async function headsBetween(Model, section, userId, lo, hi) {
    const range = {$gt: lo, $lte: hi};
    const [items, tombstones] = await Promise.all([
        Model.aggregate([ownedMatch(userId, {seq: range}), {$project: {_id: 0, seq: 1, size: {$bsonSize: "$$ROOT"}}}]),
        Tombstones.find({user: userId, section, seq: range}, {_id: 0, itemId: 1, seq: 1}).lean(),
    ]);
    return [
        ...items.map((head) => ({seq: head.seq, size: head.size})),
        ...tombstones.map((tombstone) => ({seq: tombstone.seq, size: TOMBSTONE_BYTES, itemId: tombstone.itemId})),
    ].sort((a, b) => a.seq - b.seq);
}

/* A következő ablak szélessége a most talált sűrűségből: ~PAGE_RECORDS rekordot célzunk. */
function nextWidth(width, found) {
    const ceiling = Math.min(width * MAX_GROWTH, MAX_WIDTH);
    if (found === 0) return ceiling;
    return Math.max(MIN_WIDTH, Math.min(ceiling, Math.round(width * PAGE_RECORDS / found)));
}

/* A LAP TERVE a (from, counter] tartományból: a felvett fejek, és ameddig a lap lefed (`end`).
   Minden `end`-ig terjedő rekord a lapon van; ha a lap betelt, a következő lap `end`-től folytat. */
async function planPage(Model, section, userId, from, counter) {
    const picked = [];
    let bytes = 0, end = from, lo = from, width = FIRST_WIDTH, full = false;
    while (lo < counter && !full) {
        const hi = Math.min(lo + width, counter);
        const heads = await headsBetween(Model, section, userId, lo, hi);
        for (const head of heads) {
            if (picked.length > 0 && (picked.length >= PAGE_RECORDS || bytes + head.size > PAGE_BYTES)) {
                full = true;
                break;
            }
            picked.push(head);
            bytes += head.size;
            end = head.seq;
        }
        if (!full) {
            end = hi;
            lo = hi;
            width = nextWidth(width, heads.length);
        }
    }
    /* Ha a lap NEM telt be, a ciklus csak a számlálónál állhatott meg (end = hi = counter, vagy a
       kurzor eleve a számlálón állt) — tehát a „nem telt be" maga a „kész". */
    return {picked, end, done: !full};
}

/* A felhasználó szinkron-állapota: számláló, sírkő-padló, félbemaradt törlések. */
async function syncStateOf(userId) {
    const user = await Users.findById(userId, {changes: 1, syncFloors: 1, pendingDeletes: 1}).lean();
    if (user === null || user === undefined) throw new Error("A szinkron nem talált felhasználót.");
    return user;
}

/**
 * Egy szinkron-lap — a felhasználónkénti zár ALATT hívandó.
 *
 * @param cursor  a kliens kurzora (parseCursor eredménye) vagy null
 */
async function buildPage(Model, userId, cursor) {
    const section = sectionKey(Model);
    let user = await syncStateOf(userId);
    /* A FÉLBEMARADT TÖRLÉSEK ELŐBB (szándék-napló, deletions.js): különben a lap olyan állapotot
       mutatna, ahol az elem már nincs, a sírköve még nincs — a kliens megtartaná a törölt elemet,
       és az elemszám eltérne. A countChanges a munkája előtt befejezi őket. */
    if (Object.keys(user.pendingDeletes ?? {}).some((entry) => entry.startsWith(section + ":"))) {
        await countChanges(Model, userId, async () => undefined);
        user = await syncStateOf(userId);
    }
    const counter = user.changes?.[section] ?? 0;
    const floor = user.syncFloors?.[section] ?? 0;
    // A vízjel az OLVASOTT számlálót is látja (counterWatermark.js): ha visszaesett, itt forog.
    await watermark.observe(userId, section, counter, {written: false});
    let generation = await generationOf(userId, section);
    const {from, reset, regressed} = resolveCursor(cursor, {generation, counter, floor});
    if (regressed) {
        generation = await rotateGeneration(userId, section);
        logProblem(`Szinkron: egy kliens kurzora a számláló fölött áll (${section}: ${cursor.seq} > ${counter}) — ` +
            "visszaesett adatbázis; a szinkron-generáció forgott.");
    }

    const {picked, end, done} = await planPage(Model, section, userId, from, counter);
    const hasItems = picked.some((head) => head.itemId === undefined);
    const documents = hasItems
        ? await Model.find({user: userId, seq: {$gt: from, $lte: end}}, {_id: 1, ciphertext: 1, order: 1, seq: 1}).lean()
        : [];
    const page = {
        cursor: formatCursor(generation, end),
        reset,
        items: documents.map((document) => ({_id: String(document._id), ciphertext: document.ciphertext, order: document.order, seq: document.seq}))
            .sort((a, b) => a.seq - b.seq),
        deleted: picked.filter((head) => head.itemId !== undefined).map((head) => ({_id: head.itemId, seq: head.seq})),
        done,
    };
    if (done) page.count = await countOwned(Model, userId);
    return page;
}

/* A végpont: a lap a zár (és egy közös olvasási hely) alatt épül, a küldés már a záron kívül. A
   tulajdonos a tokenből jön (request.userId), sosem a törzsből. */
function syncRouter(Model) {
    return express.Router().post("/", async (request, response) => {
        try {
            const cursor = request.body.cursor === null ? null : parseCursor(request.body.cursor);
            const page = await withUserLock(request.userId, () => readSlots(() => buildPage(Model, request.userId, cursor)));
            if (!page.done) response.set(SYNC_NEXT_HEADER, page.cursor);
            response.json(page);
        } catch (error) {
            serverError(response, error, `${Model.modelName}.sync`);
        }
    });
}

module.exports = {syncRouter, PAGE_RECORDS, PAGE_BYTES};
