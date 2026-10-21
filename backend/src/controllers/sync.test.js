/* A SZINKRON-VÉGPONT tesztjei (controllers/sync.js) — a VALÓDI router-láncon (auth, egyidejűségi
   plafon, kérés-keret, kurzor-validátor), memóriamodellekkel: az idézet és a sírkő a végrehajtó
   memóriamodell (test/memoryModel.js), a felhasználó a közös számláló-pótlék.

   A LÉNYEG: egy kliens-TÜKÖR, amit csak a lapokból építünk (reset → ürítés; elemek → felvétel;
   sírkövek → törlés), a szerver ÁLLAPOTÁVAL kell egyeznie — akárhogy szórjuk a szinkron lapjait
   az írások közé, akárhol szakítjuk meg és folytatjuk. Ugyanez valódi FerretDB-n is lefut (a
   repón kívüli mérő-szkripttel, 50 000 elemen). */
const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const request = require("supertest");

process.env.JWT_SECRET = process.env.JWT_SECRET || "teszt-titok";

const {sessionCookieFor} = require("../test/authStub");
const {memoryModel, stubTombstones} = require("../test/memoryModel");
const {userCounterStub} = require("../test/userCounterStub");

const counter = userCounterStub();
const Quotes = memoryModel([], {exportName: "quotes", modelName: "Quotes"});
const Todos = memoryModel([], {exportName: "to-dos", modelName: "Todos"});
for (const [file, exports] of [["../models/quotes", Quotes], ["../models/todos", Todos], ["../models/users", counter]]) {
    const resolved = require.resolve(file);
    require.cache[resolved] = {id: resolved, filename: resolved, loaded: true, exports};
}
const Tombstones = stubTombstones();

const routes = require("../routes");
const {createOnce} = require("./createOnce");
const {writeItem, deleteItem} = require("../itemWrite");
const {resolveSlot} = require("../ordering");
const {parseCursor, formatCursor} = require("../syncCursor");
const {PAGE_RECORDS, PAGE_BYTES} = require("./sync");
const {sectionRouter, chainHas} = require("../test/routerProbe");

const app = express();
app.use(express.json({limit: "1mb"}));
app.use(routes);

const id = (number) => number.toString(16).padStart(24, "0");
let nextUser = 0x5000, nextItem = 1;
const freshUser = () => id(nextUser++);
const newItemId = () => id(0x900000 + nextItem++);
const sync = (user, cursor) => request(app).post("/quotes/sync").set("Cookie", sessionCookieFor(user)).send({cursor});

/* A KLIENS: a tükör a lapokból épül, a protokoll szabályai szerint. */
async function syncPage(user, client) {
    const response = await sync(user, client.cursor);
    assert.strictEqual(response.status, 200, JSON.stringify(response.body));
    const page = response.body;
    if (page.reset) client.mirror.clear();
    for (const item of page.items) client.mirror.set(item._id, item);
    for (const gone of page.deleted) {
        const have = client.mirror.get(gone._id);
        if (!have || have.seq < gone.seq) client.mirror.delete(gone._id);
    }
    // A fejléc a következő lap kurzora — pontosan a törzsé; a záró lapon nincs.
    assert.strictEqual(response.headers["sync-next"], page.done ? undefined : page.cursor);
    client.cursor = page.cursor;
    client.pages.push(page);
    return page;
}
async function syncAll(user, client) {
    for (let guard = 0; guard < 10000; guard++) {
        const page = await syncPage(user, client);
        if (page.done) return page;
    }
    throw new Error("a szinkron nem ért véget");
}
const newClient = () => ({cursor: null, mirror: new Map(), pages: []});

/* A szerver állapota a felhasználóra — ugyanabban az alakban, ahogy a tükör tárolja. */
const serverView = (user) => new Map(Quotes.state.filter((item) => item.user === user)
    .map((item) => [String(item._id), {_id: String(item._id), ciphertext: item.ciphertext, order: item.order, seq: item.seq}]));
/* A lapon belül az elemek és a sírkövek is seq-sorrendben jönnek, és minden rekord a lap által
   lefedett (előző kurzor, kurzor] tartományban van — a lapok nem fedik át egymást. */
function assertPagesOrdered(client) {
    let previous = 0;
    for (const page of client.pages) {
        const end = parseCursor(page.cursor).seq;
        if (page.reset) previous = 0;
        for (const list of [page.items, page.deleted]) {
            const seqs = list.map((record) => record.seq);
            assert.deepStrictEqual(seqs, [...seqs].sort((a, b) => a - b), "seq-sorrend a lapon");
            assert.ok(seqs.every((seq) => seq > previous && seq <= end), `a (${previous}, ${end}] tartományban`);
        }
        previous = end;
    }
}
function assertMirrors(user, client, page) {
    assert.deepStrictEqual(new Map([...client.mirror].sort()), new Map([...serverView(user)].sort()), "a tükör = a szerver állapota");
    assert.strictEqual(page.count, serverView(user).size, "a záró lap elemszáma");
}

// Írás-segédek a VALÓDI írási utakon (createOnce, writeItem, deleteItem) — mint a végpontok.
const create = (user, itemId = newItemId(), after = null) => createOnce({
    Model: Quotes, userId: user, document: {_id: itemId, user, ciphertext: "e2ee1.c" + itemId}, placement: {after, before: null},
}).then(() => itemId);
const update = (user, itemId) => writeItem(Quotes, user, itemId, {ciphertext: "e2ee1.u" + nextItem++});
async function move(user, itemId, after) {
    if (itemId === after) return;   // önmaga mögé — a valódi validátor elutasítaná
    const moving = Quotes.state.find((item) => String(item._id) === itemId);
    const slot = await resolveSlot(Quotes, user, {after, before: null}, moving);
    if (!slot.unchanged) await writeItem(Quotes, user, itemId, {}, slot);
}
const remove = (user, itemId) => deleteItem(Quotes, user, itemId);

test("üres fiók: egyetlen záró lap, reset, 0 elem — és a kurzor a számlálón", async () => {
    const user = freshUser();
    const client = newClient();
    const page = await syncAll(user, client);
    assert.deepStrictEqual({reset: page.reset, items: page.items, deleted: page.deleted, done: page.done, count: page.count},
        {reset: true, items: [], deleted: [], done: true, count: 0});
    assert.strictEqual(parseCursor(page.cursor)?.seq, 0);
});

test("teljes szinkron: a tükör a szerver állapota, és a lapok seq-sorrendben, átfedés nélkül fedik le a tartományt", async () => {
    const user = freshUser();
    const ids = [];
    for (let index = 0; index < 30; index++) ids.push(await create(user, newItemId(), ids.at(-1) ?? null));
    for (const itemId of ids.slice(0, 10)) await update(user, itemId);
    for (const itemId of ids.slice(20)) await remove(user, itemId);

    const client = newClient();
    const page = await syncAll(user, client);
    assertMirrors(user, client, page);
    const seqs = client.pages.flatMap((each) => [...each.items, ...each.deleted].map((record) => record.seq));
    assert.strictEqual(new Set(seqs).size, seqs.length, "egy seq legfeljebb egyszer");
    assertPagesOrdered(client);
});

test("a DELTA csak a kurzor óta változottat hozza — a nem változott elem nem jön újra", async () => {
    const user = freshUser();
    const ids = [await create(user), await create(user), await create(user)];
    const client = newClient();
    await syncAll(user, client);

    await update(user, ids[1]);
    await remove(user, ids[2]);
    const page = await syncAll(user, client);

    assert.strictEqual(page.reset, false);
    assert.deepStrictEqual(page.items.map((item) => item._id), [ids[1]]);
    assert.deepStrictEqual(page.deleted.map((gone) => gone._id), [ids[2]]);
    assertMirrors(user, client, page);
});

test("véletlen írások közé szórt, részleges szinkron-lapok után is a tükör = a szerver (megszakítva és folytatva)", async () => {
    const user = freshUser();
    let seed = 7;
    const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    const live = [];
    const client = newClient();
    for (let step = 0; step < 400; step++) {
        const roll = random();
        if (live.length < 3 || roll < 0.35) live.push(await create(user, newItemId(), live.length ? live[Math.floor(random() * live.length)] : null));
        else if (roll < 0.55) await update(user, live[Math.floor(random() * live.length)]);
        else if (roll < 0.7) await move(user, live[Math.floor(random() * live.length)], live[Math.floor(random() * live.length)]);
        else if (roll < 0.8) await create(user, newItemId(), live[0]).then((itemId) => live.push(itemId));   // ugyanoda: újraosztás
        else if (roll < 0.9) await remove(user, live.splice(Math.floor(random() * live.length), 1)[0]);
        else await syncPage(user, client);   // egyetlen lap — a szinkron „megszakad", később folytatódik
    }
    const page = await syncAll(user, client);
    assertMirrors(user, client, page);
});

test(`a lap legfeljebb ${PAGE_RECORDS} rekord — több lapon át is teljes`, async () => {
    const user = freshUser();
    for (let index = 0; index < PAGE_RECORDS + 300; index++) await create(user);
    const client = newClient();
    const page = await syncAll(user, client);
    assert.ok(client.pages.length >= 2, `${client.pages.length} lap`);
    assert.ok(client.pages.every((each) => each.items.length + each.deleted.length <= PAGE_RECORDS));
    assertMirrors(user, client, page);
});

test(`a lap bájt-kerete (~${PAGE_BYTES}) tart: nagy borítékokból kevés fér egy lapra — de legalább egy`, async () => {
    const user = freshUser();
    const big = "e2ee1." + "A".repeat(400000);
    for (let index = 0; index < 6; index++) {
        const itemId = newItemId();
        await createOnce({Model: Quotes, userId: user, document: {_id: itemId, user, ciphertext: big}, placement: {after: null, before: null}});
    }
    // Egy önmagában is keret fölötti boríték: egyedül kerül egy lapra, de átjön.
    const huge = newItemId();
    await createOnce({Model: Quotes, userId: user, document: {_id: huge, user, ciphertext: "e2ee1." + "B".repeat(PAGE_BYTES + 1000)}, placement: {after: null, before: null}});

    const client = newClient();
    const page = await syncAll(user, client);
    for (const each of client.pages.filter((one) => one.items.length > 1)) {
        assert.ok(each.items.reduce((sum, item) => sum + item.ciphertext.length, 0) <= PAGE_BYTES, "a keret alatt");
    }
    assert.ok(client.pages.some((one) => one.items.length === 1 && one.items[0]._id === huge), "a túlméretes egyedül, de átjön");
    assertMirrors(user, client, page);
});

test("elemek és sírkövek VEGYESEN, betelő lapokon át: semmi nem marad ki, és a lapok seq-sorrendben fednek", async () => {
    /* DELTA kell, nem friss szinkron: egy elveszett sírkő csak annál a kliensnél látszik, akinél az
       elem MÁR megvan — friss szinkronban a törölt elem el sem jut a tükörbe (a mutáció-próba így
       találta meg, hogy az első változat nem fogta az elem- és sírkő-fejek összefésülését). */
    const user = freshUser();
    const old = [];
    for (let index = 0; index < PAGE_RECORDS + 200; index++) old.push(await create(user, newItemId(), old.at(-1) ?? null));
    const client = newClient();
    await syncAll(user, client);
    client.pages = [];

    // Létrehozás és törlés felváltva: a delta több mint egy lapnyi, és minden ablakban vegyes.
    for (let index = 0; index < PAGE_RECORDS; index++) {
        await create(user);
        await remove(user, old[index + 1]);
    }
    const page = await syncAll(user, client);
    assert.ok(client.pages.length >= 2, `${client.pages.length} lap`);
    assert.ok(client.pages.some((each) => each.items.length > 0 && each.deleted.length > 0), "vegyes lap");
    assertPagesOrdered(client);
    assertMirrors(user, client, page);

    // Ugyanez frissen is: a tükör a szerver állapota.
    const fresh = newClient();
    assertMirrors(user, fresh, await syncAll(user, fresh));
});

test("ritkás seq-tér (sok módosítás után): az ablak alkalmazkodik, és semmi nem marad ki", async () => {
    const user = freshUser();
    const ids = [await create(user), await create(user), await create(user)];
    for (let round = 0; round < 1500; round++) await update(user, ids[round % 3]);   // ~3000 seq, 3 élő elem
    const original = Quotes.aggregate;
    let windows = 0;
    Quotes.aggregate = (...args) => { windows++; return original(...args); };
    try {
        const client = newClient();
        const page = await syncAll(user, client);
        assertMirrors(user, client, page);
    } finally {
        Quotes.aggregate = original;
    }
    /* Az ablak a ritkás tartományban NŐ: az első (1000 széles) ablak üres, a következő már
       nyolcszoros, és lefedi a maradékot — két kör. Rögzített szélességgel négy kellene. */
    assert.strictEqual(windows, 2, `${windows} ablak`);
});

test("a válasz mezői pontosan a whitelist: elem {_id, ciphertext, order, seq}, sírkő {_id, seq} — tulajdonos soha", async () => {
    const user = freshUser();
    const kept = await create(user);
    await remove(user, await create(user));
    const page = await syncAll(user, newClient());
    assert.deepStrictEqual(Object.keys(page).sort(), ["count", "cursor", "deleted", "done", "items", "reset"]);
    assert.deepStrictEqual(Object.keys(page.items[0]).sort(), ["_id", "ciphertext", "order", "seq"]);
    assert.deepStrictEqual(Object.keys(page.deleted[0]).sort(), ["_id", "seq"]);
    assert.strictEqual(page.items[0]._id, kept);
    assert.ok(!JSON.stringify(page).includes(user), "a tulajdonos azonosítója nem mehet ki");
});

test("MÁS felhasználó elemei és sírkövei SOHA nem jönnek — és a lapok határait sem befolyásolják (több-bérlős szigetelés)", async () => {
    /* A két fiók seq-jei ugyanabban a tartományban járnak (mindkét számláló 1-ről indul): ha a lap
       tervezése nem a kérőre szűkítene, az idegen elemek a saját lapjait töltenék ki — a válasz
       tartalma még helyes volna, a lapok mérete viszont egy idegen fiókról beszélne (oldalcsatorna). */
    const owner = freshUser(), stranger = freshUser();
    for (let index = 0; index < PAGE_RECORDS + 500; index++) await create(stranger);
    await remove(stranger, await create(stranger));
    const mine = await create(owner);

    const client = newClient();
    const page = await syncAll(owner, client);
    assert.deepStrictEqual(page.items.map((item) => item._id), [mine]);
    assert.deepStrictEqual(page.deleted, []);
    assert.strictEqual(page.count, 1);
    assert.strictEqual(client.pages.length, 1, "egyetlen lap: az idegen elemek nem foglalnak helyet");
});

test("ugyanannak a felhasználónak MÁS szekcióbeli törlése nem jön az idézet-szinkronban", async () => {
    /* A to-do számlálója is 1-ről indul: a sírköve ugyanabba a seq-tartományba esik, tehát csak a
       sírkő szekció-szűrője tartja távol. A tartományt KI KELL mondani: néhány idézet kell, hogy az
       idézet-számláló a to-do sírkövének seq-je fölé érjen (a mutáció-próba így találta meg, hogy
       egyetlen idézettel a sírkő a lekérdezett tartományon kívül esett, és a teszt semmit nem fogott). */
    const user = freshUser();
    const todoId = newItemId();
    await createOnce({Model: Todos, userId: user, document: {_id: todoId, user}, placement: {after: null, before: null}});
    await deleteItem(Todos, user, todoId);
    const kept = [];
    for (let index = 0; index < 5; index++) kept.push(await create(user));
    const todoTombstone = Tombstones.state.find((tombstone) => tombstone.user === user && tombstone.section === "to-dos");
    assert.ok(todoTombstone.seq <= counter.counters.get(user).quotes, "a to-do sírköve az idézet-tartományban van");

    const page = await syncAll(user, newClient());
    assert.deepStrictEqual(page.items.map((item) => item._id).sort(), [...kept].sort());
    assert.deepStrictEqual(page.deleted, []);
});

test("MÁS generációjú kurzor: teljes újraszinkron (reset), az elejéről", async () => {
    const user = freshUser();
    await create(user);
    const client = newClient();
    await syncAll(user, client);
    client.cursor = formatCursor("Z".repeat(22), parseCursor(client.cursor).seq);

    const page = await syncPage(user, client);
    assert.strictEqual(page.reset, true);
    assert.strictEqual(page.items.length, 1);
});

test("a számlálónál NAGYOBB kurzor (visszaesett adatbázis): reset, és a generáció forog — a régi kurzorok érvénytelenek", async () => {
    const user = freshUser();
    await create(user);
    const client = newClient();
    await syncAll(user, client);
    const before = parseCursor(client.cursor);
    const other = newClient();
    other.cursor = client.cursor;   // egy MÁSIK eszköz ugyanazzal a kurzorral

    client.cursor = formatCursor(before.generation, before.seq + 1000);
    const page = await syncPage(user, client);
    assert.strictEqual(page.reset, true);
    assert.notStrictEqual(parseCursor(page.cursor).generation, before.generation, "a generáció forgott");

    const otherPage = await syncPage(user, other);
    assert.strictEqual(otherPage.reset, true, "a másik eszköz is újraszinkronizál");
});

test("a sírkő-padló alatti kurzor: reset — a padlón álló még folytat", async () => {
    const user = freshUser();
    await create(user);
    const client = newClient();
    await syncAll(user, client);
    const at = parseCursor(client.cursor);

    counter.floors.set(user, {quotes: at.seq + 1});
    await create(user);
    assert.strictEqual((await syncPage(user, {...client, mirror: new Map(), pages: []})).reset, true);

    counter.floors.set(user, {quotes: at.seq});
    assert.strictEqual((await syncPage(user, {...client, mirror: new Map(), pages: []})).reset, false);
});

test("a félbemaradt törlést a szinkron ELŐBB befejezi: a sírkő ott van, az elemszám stimmel", async () => {
    const user = freshUser();
    const doomed = await create(user);
    await create(user);
    const client = newClient();
    await syncAll(user, client);
    // „Összeomlás": az elem már törölve, a sírköve még nincs, a szándék fent maradt.
    Quotes.state.splice(Quotes.state.findIndex((item) => String(item._id) === doomed), 1);
    counter.pending.set(user, {[`quotes:${doomed}`]: true});

    const page = await syncAll(user, client);
    assert.deepStrictEqual(page.deleted.map((gone) => gone._id), [doomed]);
    assertMirrors(user, client, page);
});

test("a lap a felhasználónkénti zár ALATT épül: egy futó írás közepébe nem olvas bele", async () => {
    const user = freshUser();
    const itemId = await create(user);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const original = Quotes.findByIdAndUpdate;
    Quotes.findByIdAndUpdate = async (...args) => { await gate; return original(...args); };
    try {
        const writing = request(app).post("/quotes/update").set("Cookie", sessionCookieFor(user))
            .send({id: itemId, ciphertext: "e2ee1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA=="}).then((response) => response);
        await new Promise((resolve) => setTimeout(resolve, 30));
        let synced = false;
        const syncing = sync(user, null).then((response) => { synced = true; return response; });
        await new Promise((resolve) => setTimeout(resolve, 50));
        assert.strictEqual(synced, false, "a szinkron az írás végét várja");
        release();
        const [, response] = await Promise.all([writing, syncing]);
        const written = Quotes.state.find((item) => String(item._id) === itemId);
        assert.strictEqual(response.body.items.find((item) => item._id === itemId)?.seq, written.seq, "a lap már a kész írást látja");
    } finally {
        Quotes.findByIdAndUpdate = original;
        release();
    }
});

test("a kurzor kötelező kulcs: hiányzó vagy rossz alakú kurzor 400, általános üzenettel", async () => {
    const user = freshUser();
    const send = (body) => request(app).post("/quotes/sync").set("Cookie", sessionCookieFor(user)).send(body);
    for (const body of [{}, {cursor: "nem-kurzor"}, {cursor: 42}, {cursor: formatCursor("A".repeat(22), 1) + " "}]) {
        const response = await send(body);
        assert.strictEqual(response.status, 400, JSON.stringify(body));
        assert.strictEqual(response.body, "Érvénytelen kurzor.");
    }
});

test("token nélkül 401 (az auth mögött áll)", async () => {
    assert.strictEqual((await request(app).post("/quotes/sync").send({cursor: null})).status, 401);
});

test("a kérés-keret: 600 kérés / 10 perc fiókonként — a 601. 429, Retry-After-rel", async () => {
    const user = freshUser();
    for (let index = 0; index < 600; index++) assert.strictEqual((await sync(user, null)).status, 200, `${index + 1}.`);
    const blocked = await sync(user, null);
    assert.strictEqual(blocked.status, 429);
    assert.ok(Number(blocked.headers["retry-after"]) >= 1);
    assert.strictEqual((await sync(freshUser(), null)).status, 200, "más fiók érintetlen");
});

test("fiókonként 4 szinkron-kérés lehet úton: a többi azonnal 429 — és a túlcsorduló kérés a kérés-keretből sem fogy", async () => {
    const user = freshUser();
    await create(user);
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const original = Quotes.aggregate;
    Quotes.aggregate = async (...args) => { await gate; return original(...args); };
    try {
        // Az első a zár alatt az adatbázisra vár, a másik három a zárra: mind a négy úton van.
        const held = [1, 2, 3, 4].map(() => sync(user, null).then((response) => response));
        await new Promise((resolve) => setTimeout(resolve, 100));
        /* Időkorláttal: ha a plafon nem fog, az 5. kérés a zár előtt sorba áll, és a kapu
           elengedéséig (lent) nem jön válasz — a teszt ne fagyjon le, hanem nevesítve bukjon. */
        const fifth = await Promise.race([sync(user, null), new Promise((resolve) => setTimeout(() => resolve(null), 2000))]);
        assert.ok(fifth, "az 5. kérésre azonnal válasz jön — nem áll sorba");
        assert.strictEqual(fifth.status, 429);
        assert.strictEqual(fifth.headers["retry-after"], "1");
        /* A plafon a kérés-keret ELŐTT áll: a túlcsorduló kérés el sem jut a keretig. Ha fordítva
           állnának, ez a 600 visszautasított kérés kimerítené a 600-as keretet, és a lenti utolsó
           kérés 429-et kapna. */
        for (let index = 0; index < 600; index++) assert.strictEqual((await sync(user, null)).status, 429);
        assert.strictEqual((await sync(freshUser(), null)).status, 200, "más fiók érintetlen");
        release();
        assert.deepStrictEqual((await Promise.all(held)).map((response) => response.status), [200, 200, 200, 200]);
        assert.strictEqual((await sync(user, null)).status, 200, "a kérések végeztével újra van hely");
    } finally {
        Quotes.aggregate = original;
        release();
    }
});

test("az egyidejűségi plafon a /sync láncában áll (a /create-ében nem — a felismerő diszkriminál)", () => {
    const quotes = sectionRouter(routes, "quotes");
    const isConcurrencyLimit = (handle) => typeof handle.activeCallers === "function";
    assert.ok(chainHas(quotes, "sync", isConcurrencyLimit));
    assert.ok(!chainHas(quotes, "create", isConcurrencyLimit));
});
