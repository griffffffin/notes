const crypto = require("node:crypto");
const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const {publicJsonTransform} = require("../publicJson");
const {isValidSeq} = require("../seq");

/* A SÍRKŐ: egy törölt elem nyoma a szinkron számára — „ezt az azonosítót törölték, ennél a
   változás-jelnél (seq)". Tartalom NINCS benne (az elem borítéka az elemmel együtt törlődik),
   időpont sincs (E2EE.md 6.3/D7). A kliens ebből tudja meg, hogy egy nála meglévő elemet
   törölni kell; a szerver pedig ebből ismeri fel a késve érkező, már törölt azonosítójú
   létrehozás-ismétlést, hogy a törölt elem ne „támadjon fel" (controllers/createOnce.js).

   EGY KÖZÖS GYŰJTEMÉNY minden szekciónak, `section` mezővel — nem szekciónként külön modell.
   A sírkőnek nincs szekció-specifikus tartalma, és így egy új szekció törlése magától kap
   sírkövet (a közös írási út, src/deletions.js, minden szekcióra ugyanaz).

   KÜLÖN GYŰJTEMÉNY, nem törlés-jel az elemen (a user döntése, 2026-10-05): a meglévő olvasók
   (lista, szomszéd-keresés, kvóta, napi mentés) így nem kaphatnak törölt elemet — egy
   elfelejtett szűrő sem csempészheti vissza.

   KORLÁTOS: fiókonként és szekciónként legfeljebb 1000 sírkő (src/deletions.js) — a
   létrehozás+törlés körforgása így nem növelheti korlátlanul a tárat. */
const tombstoneSchema = new Schema({
    /* VÉLETLEN azonosító, nem a szerver időbélyeges ObjectId-ja: annak első négy bájtja a
       létrehozás másodperce volna, vagyis a dump minden TÖRLÉS idejét kiadná (E2EE.md 6.3/D6
       elve a szerver saját azonosítóira is). MÉRVE (2026-10-05, FerretDB v2.7): upsertnél a
       Mongoose ezt a séma-alapértéket használja, nem a szerver generál. A `crypto` modult
       hívás KÖZBEN érjük el (nem kibontva), hogy a teszt kicserélhesse. */
    _id: {
        type: Schema.Types.ObjectId,
        default: () => new mongoose.Types.ObjectId(crypto.randomBytes(12))
    },
    // A tulajdonos — szövegként, mint a szekció-modelleknél (l. models/todos.js).
    user: {
        type: String,
        required: true
    },
    // A szekció neve (Model.exportName) — ugyanaz a kulcs, mint a változás-számlálóé.
    section: {
        type: String,
        required: true
    },
    // A törölt elem azonosítója (24 hexa karakter, a kliens adta).
    itemId: {
        type: String,
        required: true
    },
    /* A törlés változás-jele — a felhasználó szekció-számlálójának értéke a törléskor; a
       szinkron ezen a seq-ablakon adja ki, az elemekkel együtt (E2EE.md 6.4). */
    seq: {
        type: Number,
        required: true,
        validate: {validator: isValidSeq, message: "Érvénytelen változás-jel."}
    }
});

/* Egy elemnek egy sírköve van: a {user, section, itemId} egyedi — az ismételt törlés-
   befejezés (szándék-napló) így ugyanazt a sírkövet frissíti, nem újat hoz létre. A
   felhasználó szerepel a kulcsban: két fiók elemeinek azonosítója ütközhet (a kliens adja), és
   egy idegen sírköve nem blokkolhatja a másik létrehozását. */
tombstoneSchema.index({user: 1, section: 1, itemId: 1}, {unique: true});
// A szinkron seq-ablakai: „a felhasználó szekciójának sírkövei, amelyek seq-je (a, b] közé esik".
tombstoneSchema.index({user: 1, section: 1, seq: 1});

/* Védőháló a kimenő irányban (CLAUDE.md 7.): ha valaha egy sírkő dokumentumként menne ki, csak
   ez a két mező hagyhatja el a szervert — a tulajdonos és a szekció soha. */
tombstoneSchema.set("toJSON", publicJsonTransform(["itemId", "seq"]));

const Tombstones = mongoose.model("Tombstones", tombstoneSchema);

/* NEM MENTJÜK — kimondott `null`, nem hiányzó nyilatkozat (l. scripts/exportSections.js). A
   sírkő nem felhasználói tartalom, hanem a szinkron könyvelése: egy mentésből visszaállított
   adatbázis után a klienseknek úgyis teljes újraszinkron jár (E2EE.md 11., generáció), és ahhoz
   régi sírkövekre nincs szükség. */
Tombstones.exportName = null;

/* NINCS elem-kvóta — kimondott `null`: a sírkövek számát a saját korlátjuk fogja (fiókonként
   és szekciónként legfeljebb 1000, src/deletions.js), nem a tartalmi kvóta (itemQuota.test.js). */
Tombstones.itemQuota = null;

module.exports = Tombstones;
