/* AZ ESZKÖZ-TITOK TESZTJEI (deviceSecrets.js) — a logika közvetlenül, a végpont pedig a VALÓDI routes.js
   láncán át (auth, kérés-korlát, validátor, zár, controller). A söprés és az ütemezés:
   deviceSecretSweep.test.js.

   MIÉRT ÉR EZ ALAPOS TESZTET. Mert minden hibája NÉMA. Egy kijelentkezés után életben maradt titok semmit
   nem ront el a felületen — csak a lemezen fekvő maradvány nem hal meg, pedig az egész ezért létezik. Egy
   második, felülíró születés sem szól: a kliens csendben eldobja a helyi tárat és újraszinkronizál. Egy
   fél-bejegyzés (titok nélküli lejárat) pedig csak a következő feloldáskor derülne ki, másik titokként.

   A FELHASZNÁLÓ-TÁR VÉGREHAJTÓ pótlék (test/userStore.js): a lekérdezéseket tényleg lefuttatja, a
   FerretDB-n MÉRT viselkedéssel — a hiányzó mező nem egyenlő 0-val, a beágyazott `$set` megteremti a
   szülőt, a `$set`+`$unset` ütközés hiba. A közbeszólásokat (kijelentkezés, söprés az olvasás és az írás
   között) a `hooks` állítja elő determinisztikusan.

   Adatbázis nincs: a modellt a require-gyorsítótáron át cseréljük, MINDEN más betöltése ELŐTT. */
const test = require("node:test");
const assert = require("node:assert");
const path = require("node:path");
const {randomBytes} = require("node:crypto");
const express = require("express");
const request = require("supertest");
const {userStore} = require("./test/userStore");

process.env.JWT_SECRET = "teszt-titok-csak-a-teszthez";
process.env.E2EE_PEPPER = Buffer.alloc(32, 7).toString("base64");

const store = userStore();
const modelPath = require.resolve("./models/users");
require.cache[modelPath] = {id: modelPath, filename: modelPath, loaded: true, path: path.dirname(modelPath), exports: store.Users};

const {sessionCookieFor} = require("./test/authStub");
const {deviceSecretFor} = require("./deviceSecrets");
const {sealWithPepper, openWithPepper} = require("./e2ee/pepper");
const {canonicalBase64} = require("./e2ee/envelope");
const routes = require("./routes");

/* A SZÁMOK ITT KIÍRVA, nem a modulból véve: a modul értékei EZEKHEZ kötöttek — a kliens 32 bájtos sót vár,
   a 7 nap, a 8 eszköz és a 2 napos visszatérés a user döntése —, nem fordítva. A modulhoz hasonlítva a teszt önmagára vizsgálna
   (a draftKey.test.js tanulsága, mutáció-próbával mérve). */
const SECRET_LENGTH = 32;
const LIFETIME = 7;
const CAP = 8;
const RETURN_AFTER = 2;
const DAY = 24 * 60 * 60 * 1000;

// A logika-tesztek saját, rögzített napja (2024-10-04), és egy nap dele.
const TODAY = 20000;
const at = (day) => day * DAY + 12 * 60 * 60 * 1000;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const device = (index) => ALPHABET[index].repeat(21) + "A";
const [A, B, C] = [device(0), device(1), device(2)];

// Egy tárolt bejegyzés, ahogy a kód írja: borsozott véletlen titok + lejárati nap (+ visszatérő-e).
const entry = (expiresDay, {returning = false} = {}) =>
    ({secret: sealWithPepper(randomBytes(32).toString("base64")), expiresDay, ...(returning ? {returning: true} : {})});

let nextUser = 0;
/* Egy fiók a tárban. `tokenVersion: null` = a mező NÉLKÜLI régi fiók (a bevezetése előtt született, és
   azóta nem jelentkezett ki — ilyen fiók lehet). Minden fiók új azonosítót kap,
   így a végpont-tesztek kérés-korlát vödrei sem keverednek. */
function addUser({tokenVersion = 0, deviceSecrets} = {}) {
    const id = (++nextUser).toString(16).padStart(24, "0");
    const document = {_id: id, name: `teszt-${nextUser}`, password: "$2b$11$hamis-hash"};
    if (tokenVersion !== null) document.tokenVersion = tokenVersion;
    if (deviceSecrets !== undefined) document.deviceSecrets = deviceSecrets;
    store.documents.set(id, document);
    return id;
}
const secretsOf = (user) => store.documents.get(user).deviceSecrets;
// Hány sikeres SZÜLETÉS volt (a teljes bejegyzés beírása) egy eszközre.
const birthsOf = (deviceId) =>
    store.writes.filter((write) => write.matched && write.update.$set?.[`deviceSecrets.${deviceId}`]).length;

test.beforeEach(() => store.reset());

test("új eszköz: 32 véletlen bájtot kap — a tárban BORSOZVA, a lejárat a mai nap + 7", async () => {
    const user = addUser();

    const result = await deviceSecretFor(user, 0, A, at(TODAY));

    assert.strictEqual(canonicalBase64(result.secret)?.length, SECRET_LENGTH,
        "A titok nem 32 bájt kanonikus base64-ben — a kliens HKDF-sója pontosan ennyit vár.");
    const stored = secretsOf(user)[A];
    assert.deepStrictEqual(Object.keys(stored).sort(), ["expiresDay", "secret"]);
    assert.ok(stored.secret.startsWith("pepper1."), "A tárban nem a borsozott alak áll — egy kiszivárgott dump kiadná.");
    assert.ok(!stored.secret.includes(result.secret), "A nyers titok ott áll a tárban.");
    assert.strictEqual(openWithPepper(stored.secret), result.secret);
    assert.strictEqual(stored.expiresDay, TODAY + LIFETIME);
});

test("ugyanaz az eszköz később ugyanazt a titkot kapja, és a lejárata kitolódik", async () => {
    const user = addUser();

    const first = await deviceSecretFor(user, 0, A, at(TODAY));
    const later = await deviceSecretFor(user, 0, A, at(TODAY + 3));

    assert.strictEqual(later.secret, first.secret,
        "Új titkot kapott egy élő eszköz: a kliens eldobná a helyi tárát, és mindent újra letöltene.");
    assert.strictEqual(secretsOf(user)[A].expiresDay, TODAY + 3 + LIFETIME);
    assert.strictEqual(birthsOf(A), 1);
});

test("ugyanazon a napon a második hívás nem ír — nincs mit kitolni", async () => {
    const user = addUser();
    await deviceSecretFor(user, 0, A, at(TODAY));
    const writesBefore = store.counts.updateOne;

    const again = await deviceSecretFor(user, 0, A, at(TODAY));

    assert.strictEqual(store.counts.updateOne, writesBefore, "Változás nélkül is írt az adatbázisba.");
    assert.strictEqual(again.secret, openWithPepper(secretsOf(user)[A].secret));
});

test("két eszköz két külön titkot kap", async () => {
    const user = addUser();

    const first = await deviceSecretFor(user, 0, A, at(TODAY));
    const second = await deviceSecretFor(user, 0, B, at(TODAY));

    assert.notStrictEqual(first.secret, second.secret);
    assert.deepStrictEqual(Object.keys(secretsOf(user)).sort(), [A, B].sort());
});

test("a lejárati napján a titok még él, másnap új születik a helyére", async () => {
    const user = addUser();
    const first = await deviceSecretFor(user, 0, A, at(TODAY));              // lejár: TODAY + 7

    const onLastDay = await deviceSecretFor(user, 0, A, at(TODAY + LIFETIME));

    assert.strictEqual(onLastDay.secret, first.secret, "A lejárati napján már nem adta ki a titkot.");

    const other = addUser();
    const original = await deviceSecretFor(other, 0, A, at(TODAY));
    const dayAfter = await deviceSecretFor(other, 0, A, at(TODAY + LIFETIME + 1));

    assert.notStrictEqual(dayAfter.secret, original.secret, "A lejárt titkot adta ki — a 7 napos határ nem köt.");
    assert.strictEqual(openWithPepper(secretsOf(other)[A].secret), dayAfter.secret);
    assert.strictEqual(secretsOf(other)[A].expiresDay, TODAY + LIFETIME + 1 + LIFETIME);
});

test("lusta törlés: bármelyik eszköz hívása kiveszi a fiók lejárt és hibás alakú bejegyzéseit", async () => {
    const live = device(3);
    const user = addUser({deviceSecrets: {
        [B]: entry(TODAY - 1),               // lejárt
        [C]: {expiresDay: TODAY + 3},        // fél-bejegyzés: lejárat van, titok nincs
        [live]: entry(TODAY + 2),            // él — marad
    }});

    await deviceSecretFor(user, 0, A, at(TODAY));

    assert.deepStrictEqual(Object.keys(secretsOf(user)).sort(), [A, live].sort());

    // A KITOLÁS útján is: egy már élő eszköz későbbi hívása ugyanígy takarít.
    secretsOf(user)[B] = entry(TODAY);                 // ma még él, holnap már lejárt
    await deviceSecretFor(user, 0, A, at(TODAY + 1));
    assert.deepStrictEqual(Object.keys(secretsOf(user)).sort(), [A, live].sort(), "A kitolás nem vette ki a lejárt bejegyzést.");
});

test("a saját fél- vagy hibás bejegyzés helyére ép titok születik — belőle semmi nem megy ki", async () => {
    for (const broken of [{expiresDay: TODAY + 3}, {secret: 5, expiresDay: TODAY + 3}, "szemét"]) {
        const user = addUser({deviceSecrets: {[A]: broken}});

        const result = await deviceSecretFor(user, 0, A, at(TODAY));

        assert.strictEqual(openWithPepper(secretsOf(user)[A].secret), result.secret, JSON.stringify(broken));
        assert.strictEqual(secretsOf(user)[A].expiresDay, TODAY + LIFETIME);
    }
});

test(`a plafon: ${CAP} élő egynapos mellé az új a LEGKORÁBBAN lejárót (a legrégebben születettet) szorítja ki`, async () => {
    const entries = {[device(0)]: entry(TODAY)};      // a legkorábban lejáró — még él
    for (let index = 1; index < CAP; index++) entries[device(index)] = entry(TODAY + 1 + (index % 5));
    const user = addUser({deviceSecrets: entries});

    await deviceSecretFor(user, 0, device(40), at(TODAY));

    const kept = Object.keys(secretsOf(user));
    assert.strictEqual(kept.length, CAP, `A plafon nem köt: ${kept.length} eszköz maradt.`);
    assert.ok(!kept.includes(device(0)), "Nem a legkorábban lejáró esett ki.");
    assert.ok(kept.includes(device(40)));
});

test("a plafon döntetlennél a kisebb azonosítót ejti — a tárolás sorrendjétől függetlenül", async () => {
    /* A tárolási sorrend SZÁNDÉKOSAN fordított (C a B előtt): a stabil rendezés a döntetlent a beszúrási
       sorrendre hagyná, és akkor ez a teszt a kimondott szabály hiányában is zöld volna. */
    const entries = {[C]: entry(TODAY), [B]: entry(TODAY)};
    for (let index = 3; index <= CAP; index++) entries[device(index)] = entry(TODAY + 4);
    const user = addUser({deviceSecrets: entries});

    await deviceSecretFor(user, 0, device(40), at(TODAY));

    const kept = Object.keys(secretsOf(user));
    assert.ok(!kept.includes(B) && kept.includes(C), `A döntetlenből nem a kisebb azonosító esett ki: ${kept.join(", ")}`);
});

/* A „VISSZATÉRŐ" SZABÁLY (deviceSecrets.js RETURN_AFTER_DAYS): visszatérő az az eszköz, amelyik legalább két
   naptári nappal a születése után újra hív. A privát lap — éjfélen átnyúlva is — egynapos marad. */
test("éjfélen átnyúló használat: a másnapi hívás nem tesz visszatérővé, és a lejáratot sem tolja ki", async () => {
    const user = addUser();
    const first = await deviceSecretFor(user, 0, A, at(TODAY));
    const writesBefore = store.counts.updateOne;

    const nextDay = await deviceSecretFor(user, 0, A, at(TODAY + 1));

    assert.strictEqual(nextDay.secret, first.secret);
    assert.strictEqual(secretsOf(user)[A].returning, undefined, "Egy éjfélen átnyúló (pl. privát) lap visszatérőnek számított.");
    assert.strictEqual(secretsOf(user)[A].expiresDay, TODAY + LIFETIME,
        "Az egynapos bejegyzés lejárata kitolódott — a születés napja ebből olvasható ki, nem csúszhat.");
    assert.strictEqual(store.counts.updateOne, writesBefore, "Változás nélkül is írt.");
});

test("a születése után 2 nappal hívó eszköz visszatérő lesz, és onnantól minden későbbi nap kitolja", async () => {
    const user = addUser();
    const first = await deviceSecretFor(user, 0, A, at(TODAY));

    const returned = await deviceSecretFor(user, 0, A, at(TODAY + RETURN_AFTER));

    assert.strictEqual(returned.secret, first.secret);
    assert.strictEqual(secretsOf(user)[A].returning, true, "A 2 nap múlva visszatérő eszköz nem lett visszatérő.");
    assert.strictEqual(secretsOf(user)[A].expiresDay, TODAY + RETURN_AFTER + LIFETIME);

    await deviceSecretFor(user, 0, A, at(TODAY + RETURN_AFTER + 1));
    assert.strictEqual(secretsOf(user)[A].expiresDay, TODAY + RETURN_AFTER + 1 + LIFETIME, "A visszatérőt a másnapi hívás nem tolta ki.");
});

test("a plafon az EGYNAPOST ejti — akkor is, ha egy visszatérő korábban jár le", async () => {
    const regular = device(1);
    const entries = {[regular]: entry(TODAY + 1, {returning: true})};      // a valódi eszköz, régen látva
    for (let index = 2; index <= CAP; index++) entries[device(index)] = entry(TODAY + 3 + (index % 4));
    const user = addUser({deviceSecrets: entries});

    await deviceSecretFor(user, 0, device(40), at(TODAY));

    const kept = Object.keys(secretsOf(user));
    assert.strictEqual(kept.length, CAP);
    assert.ok(kept.includes(regular),
        "Egy visszatérő (valódi) eszköz esett ki egy egynapos helyett: a privát lapok így kiszoríthatnák a telefont.");
});

test("ha mindenki visszatérő, a legkorábban lejáró visszatérő esik ki", async () => {
    const entries = {};
    for (let index = 1; index <= CAP; index++) entries[device(index)] = entry(TODAY + index, {returning: true});
    const user = addUser({deviceSecrets: entries});

    await deviceSecretFor(user, 0, device(40), at(TODAY));

    const kept = Object.keys(secretsOf(user));
    assert.strictEqual(kept.length, CAP);
    assert.ok(!kept.includes(device(1)) && kept.includes(device(40)));
});

test("egynapos áradat (privát lapok, friss profilok, ellopott token) egy visszatérő eszközt sem szorít ki", async () => {
    const regulars = [device(1), device(2), device(3)];
    const user = addUser({deviceSecrets: Object.fromEntries(regulars.map((id, index) => [id, entry(TODAY + 1 + index, {returning: true})]))});

    for (let index = 10; index < 10 + 3 * CAP; index++) await deviceSecretFor(user, 0, device(index), at(TODAY));

    const kept = Object.keys(secretsOf(user));
    assert.strictEqual(kept.length, CAP);
    assert.ok(regulars.every((id) => kept.includes(id)), `Egy visszatérő eszköz kiesett: ${kept.join(", ")}`);
});

test("kijelentkezés az olvasás és az írás KÖZÖTT: nincs titok, a válasz „visszavonva”", async () => {
    const user = addUser();
    store.hooks.beforeUpdate = () => {
        store.hooks.beforeUpdate = null;
        const document = store.documents.get(user);          // a logout.js írása, egy lépésben
        document.tokenVersion = (document.tokenVersion ?? 0) + 1;
        delete document.deviceSecrets;
    };

    const result = await deviceSecretFor(user, 0, A, at(TODAY));

    assert.deepStrictEqual(result, {revoked: true});
    assert.strictEqual(secretsOf(user), undefined,
        "A kijelentkezés UTÁN titok született: túlélné a „kijelentkezés mindenhonnan”-t, és a lemezen maradt gyorsítótár nem halna meg.");
});

test("a már visszavont munkamenet nem kap titkot, és nem is ír", async () => {
    const user = addUser({tokenVersion: 1});

    assert.deepStrictEqual(await deviceSecretFor(user, 0, A, at(TODAY)), {revoked: true});
    assert.strictEqual(store.counts.updateOne, 0);
});

test("régi fiók tokenVersion mező NÉLKÜL: a 0-s munkamenet érvényes, nem „visszavonva”", async () => {
    const user = addUser({tokenVersion: null});

    const result = await deviceSecretFor(user, 0, A, at(TODAY));

    assert.strictEqual(typeof result.secret, "string",
        "A mező nélküli régi fiók visszavontnak látszott — élesben minden feloldáskor 401, azaz kiléptetés.");
    assert.strictEqual(openWithPepper(secretsOf(user)[A].secret), result.secret);
});

test("a munkamenet-verzió pontosan egyezzen: a 0 és az 1 nem illik egy 2-es fiókra, a 2 igen", async () => {
    const user = addUser({tokenVersion: 2});

    assert.deepStrictEqual(await deviceSecretFor(user, 0, A, at(TODAY)), {revoked: true});
    assert.deepStrictEqual(await deviceSecretFor(user, 1, A, at(TODAY)), {revoked: true});
    assert.strictEqual(typeof (await deviceSecretFor(user, 2, A, at(TODAY))).secret, "string");
});

test("a söprés az olvasás és a kitolás KÖZÖTT törölte a bejegyzést: nem marad fél-bejegyzés", async () => {
    const user = addUser({deviceSecrets: {[A]: entry(TODAY + 3)}});
    store.hooks.beforeUpdate = () => {
        store.hooks.beforeUpdate = null;
        delete secretsOf(user)[A];
    };

    const result = await deviceSecretFor(user, 0, A, at(TODAY));

    const stored = secretsOf(user)[A];
    assert.strictEqual(typeof stored?.secret, "string", `Fél-bejegyzés maradt (titok nélküli lejárat): ${JSON.stringify(stored)}`);
    assert.strictEqual(openWithPepper(stored.secret), result.secret, "A kiadott titok nincs a tárban.");
});

test("ha közben MÁS titok került a bejegyzésbe, nem a régit adja ki — azt, ami a tárban áll", async () => {
    const user = addUser({deviceSecrets: {[A]: entry(TODAY + 3)}});
    store.hooks.beforeUpdate = () => {
        store.hooks.beforeUpdate = null;
        secretsOf(user)[A] = entry(TODAY + 5);         // egy másik írás épp most cserélte
    };

    const result = await deviceSecretFor(user, 0, A, at(TODAY));

    assert.strictEqual(result.secret, openWithPepper(secretsOf(user)[A].secret),
        "A kliens olyan titkot kapott, ami már nincs a tárban: a következő hívása más titkot kapna, és eldobná a helyi tárát.");
});

/* IDŐKORLÁTTAL: egy végtelen újrapróbáló ciklus az eseményhurkot folyamatosan dolgoztatja (minden kör
   olvas és ír), tehát a futtató magától sosem állna meg — a korlát nélkül ez a teszt örökre beragadna. */
test("tartós közbeszólásnál hangos hiba — nem végtelen ciklus", {timeout: 5000}, async () => {
    const user = addUser();
    // Minden írás előtt valaki más egy friss, MÁS titkot tesz a helyére — a feltétel így sosem illeszkedik.
    store.hooks.beforeUpdate = () => {
        const document = store.documents.get(user);
        document.deviceSecrets = {...document.deviceSecrets, [A]: entry(TODAY + 5)};
    };

    await assert.rejects(() => deviceSecretFor(user, 0, A, at(TODAY)), /kísérletből sem illeszkedett/);
});

test("párhuzamos első hívások ugyanarra az eszközre: egy titok, egy születés — zár nélkül is, a szűrő véd", async () => {
    const user = addUser();

    const results = await Promise.all([1, 2, 3].map(() => deviceSecretFor(user, 0, A, at(TODAY))));

    assert.strictEqual(new Set(results.map((result) => result.secret)).size, 1,
        "A párhuzamos hívások eltérő titkot kaptak: az egyik lap a másik helyi tárát tenné olvashatatlanná.");
    assert.strictEqual(birthsOf(A), 1, `A titok ${birthsOf(A)}-szor született meg.`);
    assert.strictEqual(openWithPepper(secretsOf(user)[A].secret), results[0].secret);
});

test("érvénytelen azonosítóból nem lesz adatbázis-útvonal: a függvény maga is elutasítja", async () => {
    const user = addUser();

    for (const invalid of ["a.b", "A".repeat(21) + "P", "$" + "A".repeat(21), 42, undefined]) {
        await assert.rejects(() => deviceSecretFor(user, 0, invalid, at(TODAY)), /eszköz-azonosító/, String(invalid));
    }
    assert.strictEqual(store.counts.findOne + store.counts.updateOne, 0);
});

test("nem egész munkamenet-verzióval hangos hiba — a kijelentkezés feltétele nem gyengülhet csendben", async () => {
    const user = addUser();

    for (const invalid of [undefined, null, "0", 0.5]) {
        await assert.rejects(() => deviceSecretFor(user, invalid, A, at(TODAY)), /munkamenet-verzió/, String(invalid));
    }
    assert.strictEqual(store.counts.findOne + store.counts.updateOne, 0);
});

test("az idegen alakú kulcshoz nem nyúl, és a plafonba sem számolja", async () => {
    const entries = {"rossz.kulcs": entry(TODAY - 9)};
    for (let index = 1; index < CAP; index++) entries[device(index)] = entry(TODAY + 2);
    const user = addUser({deviceSecrets: entries});

    await deviceSecretFor(user, 0, A, at(TODAY));

    const kept = Object.keys(secretsOf(user));
    assert.ok(kept.includes("rossz.kulcs"), "Egy idegen kulcsot törölt — abból útvonalat épített.");
    assert.strictEqual(kept.filter((key) => key !== "rossz.kulcs").length, CAP, "Az idegen kulcs beleszámított a plafonba.");
    assert.ok(store.writes.every((write) => !JSON.stringify(write.update).includes("rossz.kulcs")),
        "Az írásban ott az idegen kulcsból épített útvonal.");
});

test("ha a tárolt titok nem nyitható (más bors), hiba — és a lejáratát sem tolja ki", async () => {
    const original = process.env.E2EE_PEPPER;
    let foreign;
    try {
        process.env.E2EE_PEPPER = Buffer.alloc(32, 9).toString("base64");
        foreign = {secret: sealWithPepper(randomBytes(32).toString("base64")), expiresDay: TODAY + 2};
    } finally {
        process.env.E2EE_PEPPER = original;
    }
    const user = addUser({deviceSecrets: {[A]: foreign}});

    await assert.rejects(() => deviceSecretFor(user, 0, A, at(TODAY)));

    assert.strictEqual(secretsOf(user)[A].expiresDay, TODAY + 2, "Kitolta egy olyan titok lejáratát, amit ki sem tudott adni.");
    assert.strictEqual(store.counts.updateOne, 0);
});

/* A VÉGPONT — a valódi routes.js láncán át. A kérések a valódi órával futnak, tehát a tárolt bejegyzések
   lejárata a MAI naphoz igazodik. */
const app = express();
app.use(express.json());
app.use(routes);
const post = (user, body, tokenVersion = 0) =>
    request(app).post("/devices/secret").set("Cookie", sessionCookieFor(user, tokenVersion)).send(body);
const realToday = () => Math.floor(Date.now() / DAY);

test("végpont: token nélkül 401, és a titok-logikáig sem jut", async () => {
    const response = await request(app).post("/devices/secret").send({deviceId: A});

    assert.strictEqual(response.status, 401);
    assert.strictEqual(store.counts.findOne + store.counts.updateOne, 0);
});

test("végpont: csak a kanonikus, 22 karakteres base64url azonosító megy át — minden más 400", async () => {
    const user = addUser();
    const invalid = {
        "hiányzik": {},
        "szám": {deviceId: 42},
        "null": {deviceId: null},
        "üres": {deviceId: ""},
        "21 karakter": {deviceId: A.slice(1)},
        "23 karakter": {deviceId: A + "A"},
        "nem kanonikus utolsó karakter (ugyanarra a 16 bájtra dekódol)": {deviceId: "A".repeat(21) + "P"},
        "base64-kitöltés": {deviceId: "A".repeat(21) + "="},
        "szabványos base64-karakter": {deviceId: "A".repeat(20) + "+A"},
        "pont (útvonal-injekció)": {deviceId: "A".repeat(20) + ".A"},
        "dollár (operátor)": {deviceId: "$" + "A".repeat(21)},
    };

    for (const [name, body] of Object.entries(invalid)) {
        const response = await post(user, body);
        assert.strictEqual(response.status, 400, `${name}: ${response.status}`);
        assert.strictEqual(response.body, "Érvénytelen eszköz-azonosító.");
    }
    assert.strictEqual(store.counts.findOne, 0, "Érvénytelen kérés jutott el az adatbázisig.");
});

test("végpont: a válasz a PUSZTA titok — se bors-boríték, se lejárat, se a többi eszköz; új és meglévő is 200", async () => {
    const user = addUser({deviceSecrets: {[B]: entry(realToday() + 3)}});

    const first = await post(user, {deviceId: A});
    const second = await post(user, {deviceId: A});

    for (const response of [first, second]) {
        assert.strictEqual(response.status, 200);
        assert.strictEqual(typeof response.body, "string", "A válasz nem puszta szöveg.");
        assert.strictEqual(canonicalBase64(response.body)?.length, SECRET_LENGTH);
    }
    assert.strictEqual(second.body, first.body);
    assert.strictEqual(openWithPepper(secretsOf(user)[A].secret), first.body);
    for (const leak of ["pepper1", "expiresDay", B]) {
        assert.ok(!first.text.includes(leak), `A válaszban ott áll: ${leak}`);
    }
});

test("végpont: ha a kérés közben kijelentkeztek, 401 „A munkamenet visszavonva.”", async () => {
    const user = addUser();
    store.hooks.beforeFindOne = () => {
        store.hooks.beforeFindOne = null;
        store.documents.get(user).tokenVersion = 1;         // az auth után, a titok-olvasás előtt
    };

    const response = await post(user, {deviceId: A});

    assert.strictEqual(response.status, 401);
    assert.strictEqual(response.body, "A munkamenet visszavonva.");
    assert.strictEqual(secretsOf(user), undefined);
});

test("végpont: két párhuzamos új eszköz mellett is pontos a plafon — a zár sorosít", async () => {
    const entries = {};
    for (let index = 1; index < CAP; index++) entries[device(index)] = entry(realToday() + 1 + (index % 5));
    const user = addUser({deviceSecrets: entries});

    const responses = await Promise.all([post(user, {deviceId: device(50)}), post(user, {deviceId: device(51)})]);

    assert.deepStrictEqual(responses.map((response) => response.status), [200, 200]);
    assert.strictEqual(Object.keys(secretsOf(user)).length, CAP,
        "A párhuzamos születések átlépték a plafont — a végpont láncából hiányzik a zár (serializePerUser).");
});

test("végpont: fiókonként 60 kérés / 10 perc — a 61. 429, és nem jut el az adatbázisig", async () => {
    const user = addUser();
    for (let index = 0; index < 60; index++) {
        assert.strictEqual((await post(user, {deviceId: A})).status, 200, `a(z) ${index + 1}. kérés`);
    }
    const readsBefore = store.counts.findOne;

    const blocked = await post(user, {deviceId: A});

    assert.strictEqual(blocked.status, 429);
    assert.strictEqual(store.counts.findOne, readsBefore, "A korláton túli kérés is olvasott.");
    // A vödör a FIÓKÉ, nem az IP-é: egy másik fiók ugyanarról a címről tovább kérhet.
    assert.strictEqual((await post(addUser(), {deviceId: A})).status, 200);
});
