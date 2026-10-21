/* A RITKA (HÉZAGOS) SORSZÁMOZÁS — egy elem helye a listában, szekciótól függetlenül.

   MIÉRT RITKA. Korábban a sorszámok sűrűek voltak (1, 2, 3, …): egy beszúrás vagy egy
   áthelyezés minden mögötte álló elemet eggyel eltolt, egy törlés pedig visszahúzta őket.
   MÉRVE (FerretDB a Pi-n, E2EE.md 6.2): az updateMany dokumentumonként ~1,2 ms, tehát az
   első helyre beszúrás — a szerkesztő alapértelmezése — 10 000 elemnél 12 s, 50 000-nél
   egy perc volt, a felhasználónkénti zár alatt (minden más írása addig várt). Ritka
   sorszámmal egy írás EGY dokumentum, a közös úton (két pont-olvasás, egy korlátos
   ablak-olvasás, egy írás) 10 000 és 50 000 elemnél is néhányszor tíz ezredmásodperc.

   A SZABÁLY (E2EE.md 6.3/D1):
     - az elemek 2^16 (GAP) távolságra állnak egymástól, amikor a helyükre kerülnek;
     - két szomszéd közé a FELEZŐPONT kerül, a lista elejére/végére a szélső ± GAP;
     - törléskor NINCS eltolás: a hézag nem hiba, csak tartalék hely;
     - ha két szomszéd között elfogy a hely (ugyanoda ~16 beszúrás után), egy kis
       ablakot újraosztunk — SORREND-MEGTARTÓ írási sorrenddel (l. lent);
     - a rendezés kulcsa MINDENHOL (order, _id): holtversenyben az azonosító dönt. A
       szerver itt a valódi szomszédokat keresi meg, tehát maga nem hoz létre
       holtversenyt — de egy régebbi, sérült vagy kézzel írt adat igen, és annak a
       rendezése se legyen esetleges.

   A KLIENS NEM SZÁMOT KÜLD, HANEM SZOMSZÉDOT ({after, before}), és a hely a
   felhasználónkénti zár alatt születik (routes.js serializePerUser). A felületen
   látható sorszám (a szerkesztő léptetője) SZÁRMAZTATOTT: a kliens a rendezett listából
   számolja. A tárolt érték nem pozíció, hanem rendezési kulcs.

   A MODELL PARAMÉTER (nem import): így ugyanez a modul szolgálja ki a Todos-t, a
   Quotes-ot és minden jövőbeli szekciót, feltéve, hogy van {user, order} mezőjük — és
   van rájuk {user: 1, order: 1} index, amire az ablak-lekérdezések épülnek. */
const {findOwned} = require("./ownership");

/* Két szomszéd távolsága, amikor egy elem a lista szélére vagy egy újraosztott ablakba
   kerül. 2^16: ugyanoda ~16 beszúrás fér, mielőtt újra kell osztani — és a felezés
   egész számon marad (a 2 hatványa felezve is egész). */
const GAP = 2 ** 16;

/* A sorszám abszolút HATÁRA. Nem tárolási kényszer (a Number 2^53-ig pontos egész), hanem
   a számtan biztosítéka: két ±2^52-n belüli érték különbsége is pontos egész marad, így a
   felezőpont soha nem kerekedik a szomszédra. Elérni gyakorlatilag nem lehet (2^52 / 2^16 =
   ~69 milliárd lista végére fűzés kell hozzá); ha mégis, a lista szélén az újraosztás
   befelé tömörít. */
const ORDER_LIMIT = 2 ** 52;

/* A szomszéd-keresés ELSŐ ablaka. MÉRVE (FerretDB a Pi-n): egy korlátos ablak ára alig függ
   a szélességétől (50 000 elemnél GAP-nyi ablak 31,1 ms, 16·GAP-nyi 31,7 ms) — tehát a
   széles első ablak INGYEN van, és ritkán üres: átlát a mozgatott elemen (ami a szomszéd
   helyén állhat) és néhány törölt elem hézagán is. Ha mégis üres, a „van-e túl?” kérdés
   jön — az sok találatnál LINEÁRIS (50 000 elemnél 82–119 ms), ezért érdemes elkerülni. */
const NEIGHBOR_WINDOW = 64 * GAP;

/* Az újraosztás akkor elég, ha ennyi tér jut két elem közé. 2^12: utána ugyanoda még
   12 beszúrás fér, mielőtt újra kellene osztani — így az újraosztás ritka marad, és
   nem pörög. */
const MIN_SPACING = 2 ** 12;

/* Érvényes tárolt sorszám: biztonságos egész a határon belül. A modellek validátora és a
   check-ordering szkript is ezt kérdezi — EGY definíció, nem kettő. */
const isValidOrder = (value) => Number.isSafeInteger(value) && Math.abs(value) <= ORDER_LIMIT;

/* A RENDEZÉSI KULCS összehasonlítása: (order, _id). Az ObjectId 24 kisbetűs hexa
   karakter, aminek a szöveg-sorrendje a bájt-sorrenddel azonos — tehát ugyanazt adja,
   mint az adatbázis `sort({order: 1, _id: 1})`-e. */
const sameId = (first, second) => second != null && String(first) === String(second);
const compareIds = (first, second) => {
    const a = String(first), b = String(second);
    return a < b ? -1 : a > b ? 1 : 0;
};
const compareItems = (first, second) => first.order - second.order || compareIds(first._id, second._id);

/* A hely két szomszéd között — TISZTA függvény, szám vagy null.

     - nincs szomszéd (üres lista):        GAP
     - csak bal (a lista vége):            bal + GAP
     - csak jobb (a lista eleje):          jobb − GAP
     - mindkettő:                          a felezőpont, ha van köztük egész

   A null azt jelenti: NINCS HELY — ilyenkor újra kell osztani. A felező alak
   (`bal + floor((jobb − bal) / 2)`, nem `floor((bal + jobb) / 2)`) a határ miatt: a
   különbség mindig pontos, az összeg nem feltétlenül. */
function orderBetween(left, right) {
    if (left === null && right === null) return GAP;
    if (left === null) return right - GAP >= -ORDER_LIMIT ? right - GAP : null;
    if (right === null) return left + GAP <= ORDER_LIMIT ? left + GAP : null;
    return right - left >= 2 ? left + Math.floor((right - left) / 2) : null;
}

/* `count` darab EGYENLETESEN elosztott érték a (lo, hi) nyílt intervallumban — vagy null,
   ha a térköz MIN_SPACING alá esne (ilyenkor tágabb ablak kell). Az értékek SZIGORÚAN a
   határokon belül vannak: a határon kívüli elemekhez képest tehát a sorrend nem változik. */
function spreadOrders(lo, hi, count) {
    const spacing = Math.floor((hi - lo) / (count + 1));
    if (spacing < MIN_SPACING) return null;
    return Array.from({length: count}, (unused, index) => lo + spacing * (index + 1));
}

/* A SORREND-MEGTARTÓ ÍRÁSI SORREND. Tranzakció nincs (mérve: a FerretDB v2 a
   `commitTransaction`-t sem ismeri), tehát egy több dokumentumot érintő újraszámozás
   FÉLBESZAKADHAT. A kérdés az, hogy a félbeszakadt állapotban is rendezett-e a lista. Ha
   ROSSZ sorrendben írunk, nem: egy előrébb kerülő elem átugorhatja a szomszédját.

   A szabály, rangsor szerint rendezett bemenetre:
     1) ELŐBB a CSÖKKENŐ értékűek (az új érték kisebb), rangsor szerint NÖVEKVŐ sorrendben;
     2) UTÁNA a NÖVEKVŐ értékűek, rangsor szerint CSÖKKENŐ sorrendben.

   Miért elég ez: egy írás csak a két rangsor-szomszédjához képesti viszonyt változtathatja
   meg. Az 1) lépésben a bal szomszéd vagy már a végleges (kisebb) értékén áll, vagy az
   eredetin (ami a végleges alatt van, ha ő növekvő) — mindkettő a mostani új érték alatt;
   a jobb szomszéd még az eredetin, ami a mostani eredeti fölött, tehát az új fölött is van.
   A 2) lépés ennek a tükörképe. Így MINDEN lépés után szigorúan rendezett a lista — egy
   félbeszakadás ronthat a hely kihasználásán, a sorrenden nem. (A tesztje minden
   félbeszakadási pontot végigpróbál: ordering.test.js.)

   @param changes  rangsor szerint rendezett {_id, from, to} lista
   @returns az írandó változások, a biztonságos sorrendben (a változatlanok nélkül) */
function orderPreservingSequence(changes) {
    const falling = changes.filter((change) => change.to < change.from);
    const rising = changes.filter((change) => change.to > change.from).reverse();
    return [...falling, ...rising];
}

/* Az elem a hely meghatározásához: azonosító + sorszám, a kérő SAJÁT eleméből. Az idegen
   vagy nem létező azonosító null — ugyanúgy, mint a tulajdon-szabálynál (ownership.js):
   a kliens által küldött szomszéd-azonosítóból se derüljön ki, létezik-e. */
async function anchorOf(Model, userId, id) {
    const document = await findOwned(Model, id, userId);
    return document ? {_id: document._id, order: document.order} : null;
}

/* A horgony KÖZVETLEN szomszédja a kulcs-sorrendben (direction: +1 utána, −1 előtte), a
   mozgatott elemet kihagyva.

   KORLÁTOS ABLAKKAL, nem `sort + limit`-tel. MÉRVE (FerretDB, a Pi-n): a rendezett
   lekérdezés `Sort` csomópontot kap, és a horgonytól a lista széléig MINDENT rendez
   (10 000 elemnél ~0,1 s, 50 000-nél ~0,5 s), az ablakos olvasás viszont Bitmap Index
   Scan rendezés nélkül (12 / 31 ms). Az első ablak széles (NEIGHBOR_WINDOW); ha üres,
   duplázunk. Az első üres ablaknál egyszer megkérdezzük, van-e EGYÁLTALÁN bármi a
   túloldalon (üres eredménynél ez olcsó — mérve 5 ms): ha nincs, a horgony a szélső elem,
   és nem kell a határig duplázni. */
async function neighborOf(Model, userId, anchor, direction, excludeId) {
    const exclude = excludeId ? {_id: {$ne: excludeId}} : {};
    const beyondAnchor = (item) => direction * compareItems(item, anchor) > 0 && !sameId(item._id, excludeId);
    for (let width = NEIGHBOR_WINDOW; ; width *= 2) {
        const bound = anchor.order + direction * width;
        const range = direction > 0 ? {$gte: anchor.order, $lte: bound} : {$gte: bound, $lte: anchor.order};
        const candidates = (await Model.find({user: userId, order: range}, {_id: 1, order: 1}).lean())
            .filter(beyondAnchor);
        if (candidates.length > 0) {
            return candidates.reduce((best, item) => (direction * compareItems(item, best) < 0 ? item : best));
        }
        // Az ablak elérte a határt: azon túl nem lehet elem.
        if (Math.abs(bound) >= ORDER_LIMIT) return null;
        if (width === NEIGHBOR_WINDOW) {
            const farther = direction > 0 ? {$gt: bound} : {$lt: bound};
            if (!(await Model.exists({user: userId, order: farther, ...exclude}))) return null;
        }
    }
}

/* A lista SZÉLSŐ eleme (direction: +1 az első, −1 az utolsó), a mozgatottat kihagyva.
   Ez rendezett lekérdezés (mérve, a teljes kéréssel együtt: 10 000 elemnél ~0,11 s,
   50 000-nél ~0,4 s), de CSAK két helyzetben fut: az ÜRES listára (vagy annak hitt
   listára) érkező létrehozásnál, és ha a kliens küldte szomszéd közben eltűnt —
   mindkettő ritka. A közös út a neighborOf (mérve: a teljes kérés ~45–60 ms). */
async function edgeItem(Model, userId, direction, excludeId) {
    const exclude = excludeId ? {_id: {$ne: excludeId}} : {};
    const sort = direction > 0 ? {order: 1, _id: 1} : {order: -1, _id: -1};
    const [item] = await Model.find({user: userId, ...exclude}, {_id: 1, order: 1}).sort(sort).limit(1).lean();
    return item ?? null;
}

/**
 * A HELY megkeresése: a két VALÓDI szomszéd, akik közé az elem kerül. Csak olvas.
 *
 * A kliens a SZÁNDÉKÁT küldi: „közvetlenül X után" (`after`), „közvetlenül Y előtt"
 * (`before`) — a szerkesztő mindkettőt ismeri, a húzás csak a célkártyát (egy szűrt
 * nézetben a globális szomszédját nem is tudhatja). A szerver a valódi szomszédot maga
 * keresi meg, így egy elavult nézet sem hoz létre holtversenyt:
 *
 *   - ha az `after` megvan: közvetlenül utána (a jobb oldalt a szerver keresi);
 *   - különben ha a `before` megvan: közvetlenül előtte;
 *   - ha a kliens nevezett meg `after`-t, de az közben eltűnt: a lista VÉGÉRE
 *     (a szándék „X után" volt, X pedig jellemzően az utolsó helyen állt);
 *   - különben a lista ELEJÉRE (ez az üres listára érkező létrehozás is).
 *
 * A pozíció miatt mentés nem bukik el: egy közben törölt szomszéd nem hiba, csak egy
 * elavult nézet nyoma.
 *
 * @param placement  {after, before} — azonosító vagy null (a validatePlacement engedte át)
 * @param moving     a mozgatott elem ({_id, order}) — létrehozásnál null
 * @returns {left, right, unchanged} — `unchanged`: a mozgatott elem MÁR pontosan ott áll
 */
async function resolveSlot(Model, userId, {after, before}, moving = null) {
    const excludeId = moving ? moving._id : null;
    const anchorAfter = after ? await anchorOf(Model, userId, after) : null;
    const anchorBefore = !anchorAfter && before ? await anchorOf(Model, userId, before) : null;

    let left = null, right = null;
    if (anchorAfter) {
        left = anchorAfter;
        right = await neighborOf(Model, userId, anchorAfter, 1, excludeId);
    } else if (anchorBefore) {
        right = anchorBefore;
        left = await neighborOf(Model, userId, anchorBefore, -1, excludeId);
    } else if (after) {
        left = await edgeItem(Model, userId, -1, excludeId);
    } else {
        right = await edgeItem(Model, userId, 1, excludeId);
    }

    /* A két szomszéd (a mozgatottat kihagyva) KÖZVETLENÜL egymás mellett áll — ha a
       mozgatott elem a kulcsa szerint köztük van, akkor pontosan ezen a helyen áll már. */
    const unchanged = Boolean(moving)
        && (left === null || compareItems(left, moving) < 0)
        && (right === null || compareItems(moving, right) < 0);
    return {left, right, unchanged};
}

/* ÚJRAOSZTÁS: a hely két szomszédja körül egy ablakot egyenletesen szétteszünk, hogy a
   hely is kapjon értéket. Az ablak GAP-pel indul a szomszédok körül, és duplázódik, amíg
   a térköz MIN_SPACING fölé nem kerül. Az ablakon KÍVÜLI elemekhez nem nyúlunk: az új
   értékek szigorúan az ablak határain belül vannak, tehát hozzájuk képest a sorrend
   változatlan.

   Az írás egyetlen RENDEZETT bulkWrite (mérve: 20 elem ~30 ms, egyenként ~155 ms), a
   sorrend-megtartó írási sorrendben: ha félbeszakad, a lista akkor is rendezett.

   MINDEN ÁTÍRT ELEM SAJÁT SEQ-ET KAP (`reserve`, l. changes.js countChanges): a sorszámuk
   változott, tehát a szinkronnak ki kell adnia őket, és a kurzor csak akkor maradhat egyetlen
   szám, ha két dokumentum seq-je sosem egyezik (E2EE.md 6.4). A foglalás az írás ELŐTT jön —
   egy félbeszakadás után legfeljebb fel nem használt értékek maradnak, ütköző nem.

   @param reserve  (count) => az első a `count` darab frissen foglalt seq közül
   @returns a hely értéke az újraosztott ablakban */
async function rebalance(Model, userId, {left, right}, excludeId, reserve) {
    const exclude = excludeId ? {_id: {$ne: excludeId}} : {};
    for (let width = GAP; ; width *= 2) {
        const lo = Math.max(-ORDER_LIMIT, (left ?? right).order - width);
        const hi = Math.min(ORDER_LIMIT, (right ?? left).order + width);
        const window = (await Model.find({user: userId, order: {$gte: lo, $lte: hi}, ...exclude},
            {_id: 1, order: 1}).lean()).sort(compareItems);
        /* A hely a bal szomszéd UTÁN van; bal szomszéd nélkül (a lista eleje) az ablak
           elején. A bal szomszéd mindig az ablakban van (lo ≤ az ő sorszáma) — ha mégsem
           találnánk, az belső hiba, nem találgatás tárgya. */
        const slotIndex = left ? window.findIndex((item) => sameId(item._id, left._id)) + 1 : 0;
        if (left && slotIndex === 0) throw new Error("Újraosztás: a bal szomszéd nincs az ablakban.");
        const targets = spreadOrders(lo, hi, window.length + 1);
        if (targets) {
            const changes = window.map((item, index) =>
                ({_id: item._id, from: item.order, to: targets[index < slotIndex ? index : index + 1]}));
            const sequence = orderPreservingSequence(changes);
            // A `user` a szűrőben is: egy elrontott ablak se nyúlhasson más adatához.
            if (sequence.length > 0) {
                const first = await reserve(sequence.length);
                await Model.bulkWrite(sequence.map((change, index) => ({updateOne: {
                    filter: {_id: change._id, user: userId},
                    update: {$set: {order: change.to, seq: first + index}},
                }})), {ordered: true});
            }
            return targets[slotIndex];
        }
        if (lo === -ORDER_LIMIT && hi === ORDER_LIMIT) {
            throw new Error("Újraosztás: a teljes sorszám-tartományban sincs elég hely.");
        }
    }
}

/* A hely ÉRTÉKE: a felezőpont (vagy a szélső ± GAP), és ha nincs hely, újraosztás után a
   hely értéke. Ír (újraosztáskor), tehát a változás-számláló zárójelén BELÜL hívandó
   (itemWrite.js, createOnce.js), és a zárójel `reserve`-jét kapja (l. rebalance). */
async function orderForSlot(Model, userId, slot, excludeId, reserve) {
    return orderBetween(slot.left?.order ?? null, slot.right?.order ?? null)
        ?? rebalance(Model, userId, slot, excludeId, reserve);
}

module.exports = {
    GAP, ORDER_LIMIT, MIN_SPACING, isValidOrder, compareItems,
    orderBetween, spreadOrders, orderPreservingSequence, resolveSlot, orderForSlot,
};
