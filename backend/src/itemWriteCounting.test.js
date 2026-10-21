/* ELEM-ÍRÁS SZÁMLÁLÁSA — egyetlen írás-út sem kerülheti meg a változás-számlálót.

   Minden szekció-elem írása (módosítás, átsorolás, TÖRLÉS, létrehozás) lépteti a
   felhasználó szekciónkénti változás-számlálóját (changes.js): a napi mentés ebből
   dönti el, kell-e új fájl. Egy elfelejtett léptetés nem okoz hibát — a mentés
   egyszerűen nem tud az írásról, és kimarad, némán. (A számláló előtt az updatedAt
   volt ez a jel, és a törlést nem látta: ez a háló korábban az updatedAt-bumpot
   őrizte, „frissesség" néven.)

   Két rétegben:

     (1) A writeItem és a deleteItem (itemWrite.js) a számlálón át ír. Unit-teszt
         bizonyítja, hogy MINDIG léptetnek — előtte és utána is —, és a módosítás a
         séma-validátorokat is futtatja.
     (2) FORRÁS-SZKEN (derived, szekció-lista NÉLKÜL): egyetlen controller sem hív
         NYERS írást (módosítás, törlés, beszúrás) — az elem-írás a fenti segédeken,
         a létrehozás a createOnce-on megy. Így egy JÖVŐBELI szekció végpontja, ami
         nyers findByIdAndDelete-tel kerülné meg a segédet (és vele a számlálót),
         AUTOMATIKUSAN megbukik.

   A forrás-szken önmaga is némán elromolhat (l. [[source-scanning-guards-two-shapes]]):
   ezért az osztályozó TISZTA függvény, mutáció-próbával, és külön kontroll követeli
   meg, hogy az allowlistelt írásokat TÉNYLEG megtalálja — ha a regex elromlik, az
   bukik, nem a sweep zöldül üresen. */
const {describe, it, beforeEach} = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

/* A számláló a felhasználó dokumentumán él: a Users modellt egy LÉPÉSEKET rögzítő
   pótlékra cseréljük, MIELŐTT az itemWrite (és vele a changes.js) betöltődne — így
   a léptetések és az írás egymáshoz képesti SORRENDJE is látszik. */
const steps = [];
const {userCounterStub} = require("./test/userCounterStub");
const userModelPath = require.resolve("./models/users");
const counter = userCounterStub({onBump: ({user, key}) => steps.push({bump: key, user})});
require.cache[userModelPath] = {id: userModelPath, filename: userModelPath, loaded: true, exports: counter};
// A törlés sírkövet is ír (deletions.js) — memóriában, az itemWrite betöltése ELŐTT.
const Tombstones = require("./test/memoryModel").stubTombstones();
const {writeItem, deleteItem} = require("./itemWrite");

const CONTROLLERS_DIR = path.join(__dirname, "controllers");

/* Az írás-metódusok: módosítás, törlés, beszúrás. A törlés és a beszúrás a számláló
   óta tartozik ide — korábban (updatedAt-korszak) csak a módosítás, mert a törlés
   után nem volt mit bumpolni. Épp ez volt a rés. */
const RAW_WRITE =
    /\.\s*(?:findByIdAndUpdate|findOneAndUpdate|updateOne|updateMany|replaceOne|bulkWrite|findByIdAndDelete|findOneAndDelete|deleteOne|deleteMany|insertMany|save|create)\s*\(/;

/* Ki írhat NYERSEN, a segédek megkerülésével — és miért. Bővíteni csak indokkal
   (mint a readerScope allowlistjét). */
const ALLOWED_RAW_WRITE = {
    "Users/login.js": "Users identitás-írás (jelszó-áthashelés) — nem szekció, nincs mentendő változása.",
    "Users/logout.js": "Users identitás-írás (tokenVersion-léptetés, globális kiléptetés) — nem szekció.",
    "Users/create.js": "Users identitás-írás (regisztráció) — nem szekció.",
    "createOnce.js": "a LÉTREHOZÁS közös segédje: a beszúrás és a visszavétele a countChanges-en BELÜL fut " +
        "(a createOnce.test.js kéri számon).",
};

/* Tiszta függvény (se fs, se hálózat), hogy kitalált forrásokkal is meg tudjuk
   szólítani (mutáció-próba). */
function rawWriteVerdict(relPath, source) {
    const hasRawWrite = RAW_WRITE.test(source);
    const allowlisted = Object.hasOwn(ALLOWED_RAW_WRITE, relPath);
    return {hasRawWrite, allowlisted, violation: hasRawWrite && !allowlisted};
}

function controllerFiles(directory = CONTROLLERS_DIR) {
    const out = [];
    for (const entry of fs.readdirSync(directory, {withFileTypes: true})) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) out.push(...controllerFiles(full));
        else if (/\.[jt]s$/.test(entry.name) && !/\.test\.[jt]s$/.test(entry.name)) out.push(full);
    }
    return out;
}

const relKey = (full) => path.relative(CONTROLLERS_DIR, full).split(path.sep).join("/");

const USER = "507f1f77bcf86cd799439011";

/* Egy szekció modellje, ami a saját írását is a lépések közé jegyzi. */
function capturingModel(exportName = "quotes") {
    const calls = [];
    return {
        exportName,
        calls,
        findByIdAndUpdate(id, payload, options) {
            steps.push("write");
            calls.push({id, payload, options});
            return Promise.resolve();
        },
        deleteOne(filter) {
            steps.push("delete");
            calls.push({id: filter._id, user: filter.user});
            return Promise.resolve({deletedCount: 1});
        },
    };
}

beforeEach(() => { steps.length = 0; });

describe("elem-írás: a writeItem és a deleteItem mindig számlál (unit)", () => {
    it("a módosítás ELŐTT és UTÁN is lépteti a szekció számlálóját", async () => {
        const model = capturingModel("quotes");
        await writeItem(model, USER, "id1", {order: 3});
        assert.deepStrictEqual(steps, [
            {bump: "changes.quotes", user: USER}, "write", {bump: "changes.quotes", user: USER},
        ]);
    });

    it("a TÖRLÉS ELŐTT és UTÁN is léptet — ezt a régi, időbélyeg-alapú döntés nem látta", async () => {
        const model = capturingModel("to-dos");
        const before = counter.counters.get(USER)?.["to-dos"] ?? 0;
        await deleteItem(model, USER, "id1");
        assert.deepStrictEqual(steps, [
            {bump: "changes.to-dos", user: USER}, "delete", {bump: "changes.to-dos", user: USER},
        ]);
        // A törlés a tulajdonosra szűkít, és sírkövet hagy a törlés seq-jével.
        assert.deepStrictEqual(model.calls[0], {id: "id1", user: USER});
        const tombstone = Tombstones.state.find((item) => item.itemId === "id1" && item.section === "to-dos");
        assert.strictEqual(tombstone?.seq, before + 1);
    });

    it("a HELY értéke a zárójelen BELÜL születik — az újraosztás is két léptetés közé esik", async () => {
        /* Ha nincs hely a két szomszéd közt, az újraosztás más elemeket is ír: az is
           változás, amiről a mentésnek tudnia kell. A hely (resolveSlot) maga csak olvas. */
        const model = capturingModel("quotes");
        model.find = () => ({lean: async () => [{_id: "bal", order: 10}, {_id: "jobb", order: 11}]});
        const respread = new Map();
        model.bulkWrite = async (operations) => {
            steps.push("újraosztás");
            for (const {updateOne} of operations) respread.set(updateOne.filter._id, updateOne.update.$set.order);
        };
        await writeItem(model, USER, "id1", {}, {left: {_id: "bal", order: 10}, right: {_id: "jobb", order: 11}});
        /* Az újraosztás a két léptetés KÖZÉ esik, és előtte a saját seq-blokkját is lefoglalja
           (a harmadik léptetés): minden átírt elemnek saját változás-jel jár. */
        assert.deepStrictEqual(steps, [
            {bump: "changes.quotes", user: USER}, {bump: "changes.quotes", user: USER}, "újraosztás", "write",
            {bump: "changes.quotes", user: USER},
        ]);
        const {order} = model.calls[0].payload;
        assert.ok(respread.get("bal") < order && order < respread.get("jobb"),
            "a hely az újraosztott bal és jobb szomszéd ÚJ értéke közé esik");
    });

    it("hely nélkül (null) a sorszámhoz nem nyúl", async () => {
        const model = capturingModel();
        await writeItem(model, USER, "id1", {title: "x"});
        assert.strictEqual(Object.hasOwn(model.calls[0].payload, "order"), false);
    });

    it("a módosítás futtatja a séma-validátorokat (runValidators: true)", async () => {
        const model = capturingModel();
        await writeItem(model, USER, "id1", {order: 3});
        assert.strictEqual(model.calls[0].options?.runValidators, true);
    });

    it("az átadott mezőket a megadott id-ra írja, a változás-jellel: az ELSŐ léptetés értékével (seq)", async () => {
        const model = capturingModel("to-dos");
        const before = counter.counters.get(USER)?.["to-dos"] ?? 0;
        await writeItem(model, USER, "abc", {title: "x", order: 3});
        const {id, payload} = model.calls[0];
        assert.strictEqual(id, "abc");
        assert.strictEqual(payload.title, "x");
        assert.strictEqual(payload.order, 3);
        assert.strictEqual(payload.seq, before + 1, "a seq az írás előtti léptetés értéke");
        /* Időbélyeget NEM ír (E2EE.md 6.3/D7): az elemenkénti szerkesztési idő kikerült. */
        assert.strictEqual(Object.hasOwn(payload, "updatedAt"), false);
    });

    it("két egymás utáni írás két KÜLÖNBÖZŐ, növekvő seq-et kap", async () => {
        const model = capturingModel("to-dos");
        await writeItem(model, USER, "a", {title: "x"});
        await writeItem(model, USER, "b", {title: "y"});
        const [first, second] = model.calls.map((call) => call.payload.seq);
        assert.ok(first < second, `${first} < ${second}`);
    });
});

describe("elem-írás számlálása: nincs nyers írás a controllerekben (derived)", () => {
    const scanned = controllerFiles().sort().map((full) => {
        const relPath = relKey(full);
        return {relPath, ...rawWriteVerdict(relPath, fs.readFileSync(full, "utf8"))};
    });

    it("nincs a segédeket megkerülő nyers írás (allowlistelten kívül)", () => {
        const offenders = scanned.filter((file) => file.violation).map((file) => file.relPath);
        assert.deepStrictEqual(offenders, [],
            "Egy controller nyers írást hív (módosítás/törlés/beszúrás) a writeItem/deleteItem/createOnce " +
            "helyett — így megkerüli a változás-számlálót, és a napi mentés némán kihagyná az írást. " +
            "Vidd a segédeken (itemWrite.js, createOnce.js), vagy ha indokolt (nem szekció), vedd fel az " +
            `ALLOWED_RAW_WRITE listába. Vétkes(ek): ${offenders.join(", ")}`);
    });

    /* KONTROLL a néma üres-szken ellen ÉS az elavult allowlist ellen: minden
       allowlistelt bejegyzésnek TÉNYLEG nyers írást kell hívnia. Ha a regex elromlik
       (semmit sem talál), ez bukik — nem a sweep zöldül üresen. */
    it("az allowlist minden bejegyzése tényleg nyers író (regex él, lista nem elavult)", () => {
        for (const relPath of Object.keys(ALLOWED_RAW_WRITE)) {
            const file = scanned.find((entry) => entry.relPath === relPath);
            assert.ok(file, `az allowlist "${relPath}"-ra hivatkozik, de ilyen controller nincs — elavult?`);
            assert.ok(file.hasRawWrite,
                `az allowlist "${relPath}"-ot ment, de az nem hív nyers írást — fölösleges bejegyzés, ` +
                "vagy a felismerő regex elromlott.");
        }
    });
});

describe("elem-írás számlálása: az osztályozó diszkriminál (kontroll)", () => {
    it("nyers módosítás, nem allowlistelt → VÉTSÉG", () => {
        assert.strictEqual(rawWriteVerdict("Fake/update.js", "Model.findByIdAndUpdate(id, {})").violation, true);
        assert.strictEqual(rawWriteVerdict("Fake/x.js", "Model.updateMany({}, {})").violation, true);
    });
    it("nyers TÖRLÉS, nem allowlistelt → VÉTSÉG (a számláló óta ez is írás)", () => {
        assert.strictEqual(rawWriteVerdict("Fake/delete.js", "Model.findByIdAndDelete(id)").violation, true);
        assert.strictEqual(rawWriteVerdict("Fake/delete.js", "Model.deleteOne({_id})").violation, true);
    });
    it("nyers BESZÚRÁS, nem allowlistelt → VÉTSÉG", () => {
        assert.strictEqual(rawWriteVerdict("Fake/create.js", "new Model(doc).save()").violation, true);
        assert.strictEqual(rawWriteVerdict("Fake/create.js", "Model.insertMany([doc])").violation, true);
    });
    it("a segédeken át → NEM vétség (nincs nyers írás)", () => {
        assert.strictEqual(rawWriteVerdict("Fake/update.js", "writeItem(Model, userId, id, {order})").hasRawWrite, false);
        assert.strictEqual(rawWriteVerdict("Fake/delete.js", "deleteItem(Model, userId, id)").hasRawWrite, false);
    });
    it("allowlistelt nyers írás → NEM vétség", () => {
        assert.strictEqual(rawWriteVerdict("Users/login.js", "Users.updateOne({_id}, {})").violation, false);
    });
});
