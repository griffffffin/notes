/* A TÖRLÉS KÖNYVELÉSE — az elem törlése, a sírköve, és a sírkövek korlátja. Szekciótól
   független: a modell paraméter, mint az itemWrite.js-ben.

   KÉT ÍRÁS, TRANZAKCIÓ NÉLKÜL. Egy törlés az elem törlése ÉS a sírkő (models/tombstones.js);
   a kettő nem köthető atomi egységbe — MÉRVE (2026-10-05, FerretDB v2.7): a
   `commitTransaction` parancs nem létezik, a „tranzakcióba" írt adat pedig azonnal, tranzakció
   nélkül íródik be. A sorrend ezért számít: ELŐBB AZ ELEM, AZTÁN A SÍRKŐ. Fordítva egy
   félbeszakadás után „zombi" maradna (sírkő is van, elem is): a kliensek törölnék, a szerver
   mégis tárolná és számolná. Így a legrosszabb köztes állapot: az elem nincs, a sírköve még
   nincs — és ezt a SZÁNDÉK-NAPLÓ fejezi be (l. changes.js countChanges): a törlés a
   seq-foglalással egy atomi írásban feljegyzi magát a felhasználón (`pendingDeletes`), és a
   felhasználó következő, zár alatti művelete ugyanebben a szekcióban a félbemaradtat
   befejezi, friss seq-kel. A befejezés ugyanez a függvény: ismételhető (az elem törlése és a
   sírkő upsertje másodszor is ugyanazt az állapotot adja).

   A SÍRKÖVEK KORLÁTJA (a user döntése, 2026-10-05: „elég max 1000"). Egy fiók egy
   szekciójában legfeljebb TOMBSTONE_MAX sírkő marad; fölötte a legrégebbieket töröljük, és a
   PADLÓT (users.syncFloors) a legnagyobb törölt seq-re emeljük. A szinkron a padló alatti
   kurzorú eszköznek teljes újraszinkront ad: annak a közben törölt elemekről már nem biztos,
   hogy van sírköve. A korlát nem a törlések számát fogja, hanem azt, hogy egy eszköz hány
   törlésnyit pótolhat be LÉPÉSENKÉNT — enélkül a létrehozás+törlés körforgása korlátlanul
   növelhetné a tárat. */
const Tombstones = require("./models/tombstones");
const Users = require("./models/users");

/* Legfeljebb ennyi sírkő marad fiókonként és szekciónként. A takarítás nem eggyel csökkent,
   hanem TOMBSTONE_KEEP-re: így nem minden további törlés jár takarítással (a rendezett
   kiolvasás és a tömeges törlés csak minden ~100. törlésnél fut). */
const TOMBSTONE_MAX = 1000;
const TOMBSTONE_KEEP = 900;

/* Az azonosító KANONIKUS alakja: kisbetűs hexa. A validátor a nagybetűset is átengedi
   (middleware/validators.js, `/i`), és a Mongoose ugyanarra az ObjectId-ra alakítja — ha a
   sírkő a nyers szöveget tárolná, egy nagybetűs ismétlés elkerülné a feltámadás-őrt. */
const canonicalId = (id) => String(id).toLowerCase();

// A szándék-napló kulcsa a felhasználón: `<szekció>:<azonosító>`.
const pendingKey = (section, itemId) => `${section}:${canonicalId(itemId)}`;

/* A sírkövek korlátja egy fiók egy szekciójában — l. a fájl elején. A PADLÓ ELŐBB íródik, a
   törlés UTÁNA: ha a kettő között félbeszakad, a padló túl magas (néhány eszköz fölöslegesen
   újraszinkronizál) — fordítva viszont a sírkövek eltűnnének a padló emelése nélkül, és egy
   lemaradt eszköz NÉMÁN kihagyná a törléseiket. A `$max` csak emelhet: egy régebbi takarítás
   padlója nem írhatja felül egy újabbét. */
async function trimTombstones(section, userId) {
    if (await Tombstones.countDocuments({user: userId, section}) <= TOMBSTONE_MAX) return;
    const seqs = (await Tombstones.find({user: userId, section}, {seq: 1}).lean())
        .map((tombstone) => tombstone.seq).sort((a, b) => a - b);
    const floor = seqs[seqs.length - TOMBSTONE_KEEP - 1];
    const result = await Users.updateOne({_id: userId}, {$max: {["syncFloors." + section]: floor}});
    if (result?.matchedCount !== 1) throw new Error("A sírkő-padló emelése nem talált felhasználót.");
    await Tombstones.deleteMany({user: userId, section, seq: {$lte: floor}});
}

/**
 * Egy törlés végrehajtása (vagy egy félbemaradt befejezése): az elem, majd a sírköve, majd a
 * korlát. A változás-számláló zárójelén BELÜL hívandó (changes.js countChanges), a `seq` az ő
 * értéke.
 *
 * @param Model    a szekció modellje
 * @param section  a szekció neve (Model.exportName — a számláló kulcsa)
 * @param userId   a tulajdonos (a tokenből; a törlés a szűrőben is rá szűkít)
 * @param itemId   a törölt elem azonosítója
 * @param seq      a törlés változás-jele
 */
async function completeDeletion(Model, section, userId, itemId, seq) {
    // A `user` a szűrőben is: a szándék-naplóból befejezett törlés előtt nincs requireOwnership.
    await Model.deleteOne({_id: itemId, user: userId});
    await Tombstones.updateOne({user: userId, section, itemId: canonicalId(itemId)}, {$set: {seq}}, {upsert: true});
    await trimTombstones(section, userId);
}

/* Törölték-e már ezt az azonosítót ennél a felhasználónál, ebben a szekcióban? A
   feltámadás-őr kérdése (controllers/createOnce.js). */
async function isTombstoned(section, userId, itemId) {
    return Boolean(await Tombstones.exists({user: userId, section, itemId: canonicalId(itemId)}));
}

module.exports = {completeDeletion, isTombstoned, pendingKey, TOMBSTONE_MAX, TOMBSTONE_KEEP};
