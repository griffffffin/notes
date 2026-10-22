/* A LEJÁRT ESZKÖZ-TITKOK SÖPRÉSE ÉS ÜTEMEZÉSE (deviceSecrets.js: sweepExpiredDeviceSecrets,
   scheduleDeviceSecretSweep).

   MIÉRT KELL A SÖPRÉS, HA A HÍVÁSOK LUSTÁN TAKARÍTANAK. Mert a vissza nem térő eszköz (eladott telefon,
   törölt böngésző-profil) soha többé nem hív: a lejárt titka nélküle örökre az adatbázisban — és minden
   későbbi mentésben — maradna. Ez sem hibázik semmit, ezért kell rá teszt: a „kriptográfiailag halott"
   ígéret csendben csak a kiadásra volna igaz, a tárra nem.

   A felhasználó-tár ugyanaz a végrehajtó pótlék, mint a deviceSecrets.test.js-ben (test/userStore.js). */
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");
const {randomBytes} = require("node:crypto");
const {userStore} = require("./test/userStore");

process.env.E2EE_PEPPER = Buffer.alloc(32, 7).toString("base64");

const store = userStore();
const modelPath = require.resolve("./models/users");
require.cache[modelPath] = {id: modelPath, filename: modelPath, loaded: true, path: path.dirname(modelPath), exports: store.Users};

const {sweepExpiredDeviceSecrets, scheduleDeviceSecretSweep} = require("./deviceSecrets");
const {sealWithPepper} = require("./e2ee/pepper");

// Kiírva, nem a modulból: a söprés NAPONTA fut, és ez a teszt ezt a számot kéri számon.
const DAY = 24 * 60 * 60 * 1000;
const TODAY = 20000;
const at = (day) => day * DAY + 12 * 60 * 60 * 1000;
const realToday = () => Math.floor(Date.now() / DAY);
const device = (letter) => letter.repeat(21) + "A";
const [A, B, C] = [device("A"), device("B"), device("C")];
const entry = (expiresDay) => ({secret: sealWithPepper(randomBytes(32).toString("base64")), expiresDay});

let nextUser = 0;
function addUser(deviceSecrets) {
    const id = (++nextUser).toString(16).padStart(24, "0");
    store.documents.set(id, {_id: id, name: `teszt-${nextUser}`, password: "hash", tokenVersion: 0,
        ...(deviceSecrets === undefined ? {} : {deviceSecrets})});
    return id;
}
const secretsOf = (user) => store.documents.get(user).deviceSecrets;

test.beforeEach(() => store.reset());

test("a söprés a lejártakat törli, az élőket hagyja — minden fiókon, és csak a lejártakra ír", async () => {
    const first = addUser({[A]: entry(TODAY - 1), [B]: entry(TODAY)});
    const second = addUser({[C]: entry(TODAY - 30)});
    addUser();                                        // térkép nélküli fiók: nincs mit söpörni

    const removed = await sweepExpiredDeviceSecrets(at(TODAY));

    assert.strictEqual(removed, 2);
    assert.deepStrictEqual(Object.keys(secretsOf(first)), [B], "A lejárati napján álló titok is eltűnt, vagy a lejárt maradt.");
    assert.deepStrictEqual(Object.keys(secretsOf(second)), []);
    assert.strictEqual(store.writes.length, 2, "Az élő bejegyzésekre is írt (fölösleges írás bejegyzésenként, naponta).");
});

test("egy KÖZBEN megújított bejegyzést nem töröl", async () => {
    const user = addUser({[A]: entry(TODAY - 1)});
    store.hooks.beforeUpdate = () => {
        store.hooks.beforeUpdate = null;
        secretsOf(user)[A].expiresDay = TODAY + 7;     // az eszköz épp most hívott
    };

    assert.strictEqual(await sweepExpiredDeviceSecrets(at(TODAY)), 0);
    assert.ok(secretsOf(user)[A], "A söprés egy közben megújított titkot törölt: az eszköz új titkot kapna, és eldobná a helyi tárát.");
});

test("az idegen kulcshoz és a hibás alakú lejárathoz nem nyúl — abból útvonal sem épül", async () => {
    const user = addUser({"rossz.kulcs": entry(TODAY - 5), [A]: {secret: "x", expiresDay: "tegnap"}});

    assert.strictEqual(await sweepExpiredDeviceSecrets(at(TODAY)), 0);
    assert.deepStrictEqual(Object.keys(secretsOf(user)).sort(), ["rossz.kulcs", A].sort());
    assert.strictEqual(store.writes.length, 0);
});

test("indításkor azonnal lefut, utána PONTOSAN naponta — és az ismétlés ugyanazt a söprést futtatja", async () => {
    // Az ütemező a valódi órával söpör, ezért itt a MAI naphoz képest lejárt bejegyzés kell.
    const user = addUser({[A]: entry(realToday() - 1)});
    const runs = [];
    let wake = null;
    const nextRun = () => new Promise((resolve) => { wake = resolve; });
    const scheduled = [];
    const fakeTimer = {unref() { return this; }};

    let pending = nextRun();
    const timer = scheduleDeviceSecretSweep({
        onDone: (removed) => { runs.push(removed); wake(); },
        onError: (error) => assert.fail(error),
        repeat: (task, milliseconds) => { scheduled.push({task, milliseconds}); return fakeTimer; },
    });
    await pending;

    assert.strictEqual(timer, fakeTimer);
    assert.deepStrictEqual(runs, [1], "Indításkor nem futott le — egy leállás után nem pótolná a kimaradt napokat.");
    assert.strictEqual(scheduled.length, 1);
    assert.strictEqual(scheduled[0].milliseconds, DAY, "A söprés nem naponta ismétlődik.");

    // A következő napi futás: ugyanaz a söprés, ugyanazokkal a jelzésekkel.
    secretsOf(user)[B] = entry(realToday() - 1);
    pending = nextRun();
    scheduled[0].task();
    await pending;
    assert.deepStrictEqual(runs, [1, 1]);
    assert.deepStrictEqual(Object.keys(secretsOf(user)), []);
});

test("az időzítő nem tartja életben a folyamatot (unref)", async () => {
    let finished;
    const firstRun = new Promise((resolve) => { finished = resolve; });

    const timer = scheduleDeviceSecretSweep({onDone: () => finished(), onError: (error) => finished(error)});
    try {
        assert.strictEqual(timer.hasRef(), false, "Az időzítő életben tartja a folyamatot — a leállás rá várna.");
    } finally {
        clearInterval(timer);
        // Az azonnali futás végét megvárjuk, hogy ne lógjon át a következő tesztbe.
        assert.strictEqual(await firstRun, undefined);
    }
});

test("a söprés hibája az onError-ba megy — nem nyelődik el", async () => {
    const failure = new Error("az adatbázis nem válaszol");
    const originalFind = store.Users.find;
    store.Users.find = () => { throw failure; };
    let reported;
    const done = new Promise((resolve) => { reported = resolve; });

    const timer = scheduleDeviceSecretSweep({onDone: () => reported("onDone"), onError: (error) => reported(error)});
    try {
        assert.strictEqual(await done, failure, "A söprés hibája nem az onError-hoz jutott — a naplóban nem látszana.");
    } finally {
        clearInterval(timer);
        store.Users.find = originalFind;
    }
});

/* A BEKÖTÉS: az app.js az adatbázis-kapcsolat UTÁN ütemezi, pontosan egyszer. Szövegből olvasva, tehát
   csak a sorrendet és a darabszámot látja — azt nem, hogy a hívás a `.then`-en BELÜL áll. A szándéka: ha
   a hívás kikerül az app.js-ből, a söprés némán megszűnne (a napló egy hiányzó info-során kívül semmi nem
   jelezné), és ez a teszt ezt mondja ki hangosan. */
test("az app.js az adatbázis-kapcsolat után, pontosan egyszer ütemezi a söprést", () => {
    const source = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
    const connect = source.indexOf("mongoose.connect(");
    const calls = [...source.matchAll(/scheduleDeviceSecretSweep\s*\(/g)].map((match) => match.index);

    assert.ok(connect >= 0, "Nem találom a mongoose.connect( hívást az app.js-ben — ha az alakja változott, vezesd át ezt a tesztet.");
    assert.strictEqual(calls.length, 1, `A söprés ütemezése ${calls.length}-szer áll az app.js-ben (pontosan egyszer kell).`);
    assert.ok(calls[0] > connect, "A söprés ütemezése a kapcsolódás ELŐTT áll — az első futás a kapcsolat nélküli pufferben várna.");
});
