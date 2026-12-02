/* A HELYI TÁR SZERZŐDÉSE - közös tesztkészlet minden tár-háttérnek (store.ts).

   CSAK TESZTEKBŐL hívható (a vitest `describe`/`it`-jét regisztrálja). A memória-tár tesztje
   (memoryStore.test.ts) és a lemezes tár valódi böngészőkben futó tesztje
   (indexedDbStore.browser.test.ts) UGYANEZT futtatja: amit a motor egy tártól vár, az itt egyszer van
   leírva, és a két háttér nem csúszhat el egymástól úgy, hogy a tesztjeik külön-külön zöldek maradnak.

   Minden eset KÉT szekcióval fut (az idézettel és a teszt-szekcióval, test/sectionFixtures.ts). A
   mérce mindenütt a tiszta mag: a beírt változás visszaolvasva PONTOSAN applyChange(előző,
   változás) - a tár nem számol, csak tárol (l. store.ts).

   A HATÁROK, AHOL A LEMEZES TÁR MÁSKÉPP ÍR (E2EE.md 6.6 F3b-2, „C+"), és ezért itt külön eset áll
   rájuk - a memória-tárnak ilyen határa nincs, de ugyanazt kell adnia:
     - a futást NEM ZÁRÓ lapok (első szinkron, újrakezdési kör, és egy teljes tükrön a több lapos delta)
       gyűjtő-rekordokba kerülnek, és a futás záró lapja építi fel belőlük a részeket - üresen is;
     - minden rész (256) érintett, ha sok elem jön;
     - a nagy elem (64 000 karakter fölött) saját rekordot kap. */

import * as v from "valibot";
import {describe, expect, it} from "vitest";
import {itemId, quoteCase, testCase, type SectionCase} from "../test/sectionFixtures";
import {chunkOf} from "./itemMap";
import {applyChange, emptyMirror, immutableContent, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {SectionDescriptor} from "./section";
import type {CommitResult, LoadResult, LocalStore, StoreVersion} from "./store";

/* A commit „committed" ága - VALÓDI vizsgálattal: ha más jött, a teszt itt, kimondva bukik. */
function committed(result: CommitResult): StoreVersion {
    if (result.kind !== "committed") throw new Error(`A commitnak sikerülnie kellett volna, de ${result.kind} lett.`);
    return result.version;
}

/* A betöltés ép ága: betöltve, és a tár semmi sérültet nem talált. */
function intact<T>(result: LoadResult<T>): {mirror: Mirror<T>; version: StoreVersion} {
    if (result.kind !== "loaded") throw new Error(`A betöltésnek sikerülnie kellett volna: ${result.reason}`);
    expect(result.integrity).toStrictEqual({kind: "intact"});
    return result;
}

const load = async <T>(store: LocalStore, section: SectionDescriptor<T>) => intact(await store.load(section));

/* Alapból a nem teljes tükör lapja nem zár, a teljesé zár (`done` = `complete`) - mint a mag egyelemes
   futásainál; a több lapos delta lapjai kimondottan `done: false`-t kapnak. */
const changeOf = <T>(cursor: string, put: MirrorItem<T>[], remove: string[] = [], complete = false, done = complete): Change<T> =>
    ({cursor, complete, put, remove, contentChanged: put.map((item) => item._id), done});

/* Egy elem, amit a HÍVÓ írhatónak tart meg (nem fagyasztott, a mezői átírhatók) - azt az esetet méri,
   amikor egy kód egy beadott objektumot utólag módosít. */
type Writable<V> = {-readonly [K in keyof V]: V[K]};

function describeSection<T>(makeStore: () => Promise<LocalStore>, fixture: SectionCase<T>): void {
    const {section} = fixture;
    // A tükörbe a tartalom fagyasztva kerül (mirror.ts „A tükör változtathatatlan") - a tesztek is így adják.
    const content = (n: number) => immutableContent(fixture.content(n));
    const big = (n: number) => immutableContent(fixture.big(n));
    const item = (n: number, seq: number, overrides: Partial<MirrorItem<T>> = {}): MirrorItem<T> =>
        ({_id: itemId(n), order: n, seq, content: content(n), damage: undefined, confirmed: true, ...overrides});
    /* Minden fajta elem, amit a mag gyárthat: ép, sérült ép példánnyal, sérült példány nélkül, és
       egy újrakezdés előtti, még megerősítetlen. */
    const mixed = (): MirrorItem<T>[] => [
        item(1, 11),
        item(2, 12, {damage: "gcm"}),
        item(3, 13, {content: undefined, damage: "schema"}),
        item(4, 14, {confirmed: false}),
    ];

    describe(`szekció: ${section.name}`, () => {
        it("a fixtúrák átmennek a szekció sémáján (a teszt-adat valódi alakú)", () => {
            for (const value of [...mixed().map((one) => one.content), big(1)])
                if (value !== undefined) expect(() => v.parse(section.content, value)).not.toThrow();
        });

        it("üres indulás: kurzor nélküli, nem teljes, üres tükör", async () => {
            const {mirror} = await load(await makeStore(), section);
            expect(mirror).toStrictEqual(emptyMirror<T>());
        });

        it("kör: a beírt változás visszaolvasva = applyChange(előző, változás) - minden elemfajtával", async () => {
            const store = await makeStore();
            const before = await load(store, section);
            const change = changeOf("c1", mixed(), [], true);
            committed(await store.commit(section, before.version, change));
            expect((await load(store, section)).mirror).toStrictEqual(applyChange(before.mirror, change));
        });

        it("felülírás és törlés egy változásban", async () => {
            const store = await makeStore();
            const first = committed(await store.commit(section, (await load(store, section)).version, changeOf("c1", mixed(), [], true)));
            const second = changeOf("c2", [item(5, 21), item(9, 22, {_id: itemId(1)})], [itemId(2), itemId(4)], true);
            const expected = applyChange(applyChange(emptyMirror<T>(), changeOf("c1", mixed(), [], true)), second);
            committed(await store.commit(section, first, second));
            expect((await load(store, section)).mirror).toStrictEqual(expected);
        });

        it("több lapos kör (nem teljes tükör), közben újraolvasva, aztán a záró lap - minden ponton pontos", async () => {
            const store = await makeStore();
            let expected = emptyMirror<T>();
            let version = (await load(store, section)).version;
            const pages = [
                changeOf("p1", Array.from({length: 40}, (_, index) => item(index + 1, index + 1))),
                changeOf("p2", [item(41, 41), item(3, 50, {content: content(300)})], [itemId(7)]),
                changeOf("p3", [item(42, 51, {damage: "json"})], [itemId(41)]),
            ];
            for (const page of pages) {
                version = committed(await store.commit(section, version, page));
                expected = applyChange(expected, page);
                expect((await load(store, section)).mirror).toStrictEqual(expected);
            }
            const closing = changeOf("done", [item(43, 60)], [itemId(1)], true);
            committed(await store.commit(section, version, closing));
            expected = applyChange(expected, closing);
            expect((await load(store, section)).mirror).toStrictEqual(expected);
            // A záró lap után a tükör teljes: egy következő, teljes tükörre írt lap is pontos.
            const delta = changeOf("d1", [item(2, 70, {content: content(301)})], [itemId(42)], true);
            committed(await store.commit(section, (await load(store, section)).version, delta));
            expect((await load(store, section)).mirror).toStrictEqual(applyChange(expected, delta));
        });

        it("több lapos delta egy teljes tükrön (nem záró lapok), közben újraolvasva, aztán a záró lap - minden ponton pontos", async () => {
            const store = await makeStore();
            const full = changeOf("c1", Array.from({length: 60}, (_, index) => item(index + 1, index + 1)), [], true);
            let version = committed(await store.commit(section, (await load(store, section)).version, full));
            let expected = applyChange(emptyMirror<T>(), full);
            const pages = [
                changeOf("d1", Array.from({length: 30}, (_, index) => item(index + 1, 100 + index, {content: content(500 + index)})), [], true, false),
                changeOf("d2", [item(61, 200), item(2, 201, {damage: "gcm"})], [itemId(40), itemId(41)], true, false),
            ];
            for (const page of pages) {
                version = committed(await store.commit(section, version, page));
                expected = applyChange(expected, page);
                expect((await load(store, section)).mirror).toStrictEqual(expected);
            }
            const closing = changeOf("d3", [item(62, 300)], [itemId(1)], true, true);
            committed(await store.commit(section, (await load(store, section)).version, closing));
            expected = applyChange(expected, closing);
            expect((await load(store, section)).mirror).toStrictEqual(expected);
            // A futás után egy egyelemes delta is pontos.
            const delta = changeOf("d4", [item(3, 400, {content: content(401)})], [], true);
            committed(await store.commit(section, (await load(store, section)).version, delta));
            expect((await load(store, section)).mirror).toStrictEqual(applyChange(expected, delta));
        });

        it("a záró lap üresen is lezárja a futást: utána a tükör pontos, és egy következő írás is", async () => {
            const store = await makeStore();
            const full = changeOf("c1", [item(1, 1), item(2, 2)], [], true);
            let version = committed(await store.commit(section, (await load(store, section)).version, full));
            const open = changeOf("d1", [item(1, 10, {content: content(10)})], [], true, false);
            version = committed(await store.commit(section, version, open));
            const expected = applyChange(applyChange(emptyMirror<T>(), full), open);
            // Ugyanaz a kurzor, nincs elem: a tükörben semmi nem változik - a lemezes tár mégis lezárja a futást.
            version = committed(await store.commit(section, version, changeOf("d1", [], [], true, true)));
            expect((await load(store, section)).mirror).toStrictEqual(expected);
            const after = changeOf("d2", [item(2, 20)], [], true);
            committed(await store.commit(section, (await load(store, section)).version, after));
            expect((await load(store, section)).mirror).toStrictEqual(applyChange(expected, after));
        });

        it("újrakezdés egy teljes tükrön: minden elem megerősítetlen lesz, a kör végén a söprés után pontos", async () => {
            const store = await makeStore();
            const full = changeOf("c1", Array.from({length: 30}, (_, index) => item(index + 1, index + 1)), [], true);
            let version = committed(await store.commit(section, (await load(store, section)).version, full));
            let expected = applyChange(emptyMirror<T>(), full);
            // Az újrakezdés első lapja (mark): mindenki megerősítetlen, a tükör nem teljes.
            const mark = changeOf("r1", [...expected.items.values()].map((one) => ({...one, confirmed: false})));
            version = committed(await store.commit(section, version, mark));
            expected = applyChange(expected, mark);
            expect((await load(store, section)).mirror).toStrictEqual(expected);
            // A záró lap: amit hozott, megerősített; amit nem, a söprés törli.
            const sweep = changeOf("r2", [item(1, 100), item(2, 101)],
                Array.from({length: 28}, (_, index) => itemId(index + 3)), true);
            committed(await store.commit(section, version, sweep));
            expect((await load(store, section)).mirror).toStrictEqual(applyChange(expected, sweep));
        });

        it("CAS: a sikeres commit új verziót ad, és a régi verzióval a következő commit conflict - semmit nem ír", async () => {
            const store = await makeStore();
            const stale = (await load(store, section)).version;
            const fresh = committed(await store.commit(section, stale, changeOf("c1", [item(1, 11)])));
            expect(fresh.matches(stale)).toBe(false);
            const written = (await load(store, section)).mirror;

            expect(await store.commit(section, stale, changeOf("c2", [item(2, 12)]))).toStrictEqual({kind: "conflict"});
            expect((await load(store, section)).mirror).toStrictEqual(written);
        });

        it("a verzió stabil: két olvasás ugyanazt adja, és a commit verziója = a következő olvasásé", async () => {
            const store = await makeStore();
            const one = (await load(store, section)).version;
            expect(one.matches((await load(store, section)).version)).toBe(true);
            const next = committed(await store.commit(section, one, changeOf("c1", [item(1, 11)])));
            expect(next.matches((await load(store, section)).version)).toBe(true);
        });

        it("üres változás (semmi nem változik, a kurzor sem): nem ír, a verzió marad", async () => {
            const store = await makeStore();
            const version = committed(await store.commit(section, (await load(store, section)).version, changeOf("c1", [item(1, 11)], [], true)));
            const written = (await load(store, section)).mirror;
            const same = committed(await store.commit(section, version, changeOf("c1", [], [], true)));
            expect(same.matches(version)).toBe(true);
            expect((await load(store, section)).mirror).toStrictEqual(written);
            // A régi verzió tovább is érvényes: semmi nem íródott közben.
            committed(await store.commit(section, version, changeOf("c2", [item(2, 12)], [], true)));
        });

        it("sok elem (mind a 256 rész érintett): mind visszajön, és a részleges módosítás is pontos", async () => {
            const store = await makeStore();
            const many = Array.from({length: 1300}, (_, index) => item(index + 1, index + 1));
            const first = changeOf("c1", many, [], true);
            const version = committed(await store.commit(section, (await load(store, section)).version, first));
            const afterFirst = applyChange(emptyMirror<T>(), first);
            expect((await load(store, section)).mirror).toStrictEqual(afterFirst);

            const updated = Array.from({length: 100}, (_, index) => item(index + 1, 5000 + index, {content: content(9000 + index)}));
            const removed = Array.from({length: 700}, (_, index) => itemId(600 + index));
            const second = changeOf("c2", updated, removed, true);
            committed(await store.commit(section, version, second));
            expect((await load(store, section)).mirror).toStrictEqual(applyChange(afterFirst, second));
        });

        it("nagy elem (64 000 karakter fölött): kör, egy szomszéd módosítása, a nagy tartalom cseréje, törlés", async () => {
            const store = await makeStore();
            let expected = emptyMirror<T>();
            let version = (await load(store, section)).version;
            const steps: Change<T>[] = [
                changeOf("c1", [item(1, 1, {content: big(1)}), item(2, 2), item(3, 3, {content: big(3), damage: "gcm"})], [], true),
                changeOf("c2", [item(2, 4, {content: content(20)})], [], true),
                changeOf("c3", [item(1, 5, {content: big(10)}), item(3, 6, {content: content(30)})], [], true),
                changeOf("c4", [], [itemId(1)], true),
            ];
            for (const step of steps) {
                version = committed(await store.commit(section, version, step));
                expected = applyChange(expected, step);
                expect((await load(store, section)).mirror).toStrictEqual(expected);
            }
        });

        it("a betöltött elemek és a tartalmuk - a beágyazottak is - fagyasztottak: egy átírási kísérlet hangosan elhasal", async () => {
            const deeplyFrozen = (value: unknown): boolean =>
                typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(deeplyFrozen));
            const store = await makeStore();
            committed(await store.commit(section, (await load(store, section)).version, changeOf("c1", mixed(), [], true)));
            const {mirror} = await load(store, section);
            expect(mirror.items.size).toBe(mixed().length);
            for (const stored of mirror.items.values()) {
                expect(deeplyFrozen(stored)).toBe(true);
                expect(() => Object.assign(stored, {order: -1})).toThrow(TypeError);
            }
        });

        it("a korábban olvasott tükör nem változik egy későbbi commit után", async () => {
            const store = await makeStore();
            const loaded = await load(store, section);
            committed(await store.commit(section, loaded.version, changeOf("c1", mixed())));
            const held = await load(store, section);
            const frozen = structuredClone({cursor: held.mirror.cursor, items: [...held.mirror.items.values()]});
            committed(await store.commit(section, held.version, changeOf("c2", [item(1, 99, {content: content(77)})], [itemId(3)])));
            expect({cursor: held.mirror.cursor, items: [...held.mirror.items.values()]}).toStrictEqual(frozen);
        });

        it("a tár másolatot tart: a commit után módosított hívói objektum nem szivárog be - egy KÖVETKEZŐ írással sem", async () => {
            const store = await makeStore();
            const mutable: Writable<MirrorItem<T>> = {_id: itemId(1), order: 1, seq: 11, content: content(1), damage: undefined, confirmed: true};
            const version = committed(await store.commit(section, (await load(store, section)).version, changeOf("c1", [mutable], [], true)));
            mutable.order = 999;
            mutable.content = content(2);
            /* Egy következő írás - KÖZBENSŐ betöltés nélkül, ahogy a motor is dolgozik (a betöltés a lemezről
               frissítené a tár saját tükrét, és elfedné a hibát) -, ami a lemezes tárnál ugyanazt a részt írja
               újra (egy szomszéd a részben, itemMap.ts): a módosított hívói objektum ekkor sem kerülhet ki. */
            const neighbour = Array.from({length: 5000}, (_, index) => index + 2).find((n) => chunkOf(itemId(n)) === chunkOf(itemId(1)));
            if (neighbour === undefined) throw new Error("Nincs szomszéd a részben.");
            committed(await store.commit(section, version, changeOf("c2", [item(neighbour, 12)], [], true)));
            const stored = (await load(store, section)).mirror.items.get(itemId(1));
            expect(stored?.order).toBe(1);
            expect(stored?.content).toStrictEqual(content(1));
        });
    });
}

export function describeStoreContract(name: string, makeStore: () => Promise<LocalStore>): void {
    describe(`a helyi tár szerződése (${name})`, () => {
        describeSection(makeStore, quoteCase);
        describeSection(makeStore, testCase);

        describe("a szekciók között", () => {
            const someChange = <T>({content}: SectionCase<T>, cursor: string): Change<T> =>
                changeOf(cursor, [{_id: itemId(1), order: 1, seq: 1, content: immutableContent(content(1)), damage: undefined, confirmed: true}]);
            const mirrorOf = async <T>(store: LocalStore, section: SectionDescriptor<T>): Promise<Mirror<T>> =>
                (await load(store, section)).mirror;

            it("függetlenek: az egyik commitja a másik tükrét és verzióját nem érinti", async () => {
                const store = await makeStore();
                const testVersion = (await load(store, testCase.section)).version;
                committed(await store.commit(quoteCase.section, (await load(store, quoteCase.section)).version, someChange(quoteCase, "q1")));
                expect(await mirrorOf(store, testCase.section)).toStrictEqual(emptyMirror());
                expect(testVersion.matches((await load(store, testCase.section)).version)).toBe(true);
                committed(await store.commit(testCase.section, testVersion, someChange(testCase, "t1")));
                expect((await mirrorOf(store, quoteCase.section)).cursor).toBe("q1");
            });

            it("clearAll: minden szekció üres lesz", async () => {
                const store = await makeStore();
                committed(await store.commit(quoteCase.section, (await load(store, quoteCase.section)).version, someChange(quoteCase, "q1")));
                committed(await store.commit(testCase.section, (await load(store, testCase.section)).version, someChange(testCase, "t1")));
                expect(await store.clearAll()).toStrictEqual({kind: "cleared"});
                expect(await mirrorOf(store, quoteCase.section)).toStrictEqual(emptyMirror());
                expect(await mirrorOf(store, testCase.section)).toStrictEqual(emptyMirror());
            });

            it("ABA-őr: a törlés előtti verzió a törlés után SEM ír - az üres szekcióé sem, aminek a friss párja szintén „első\"", async () => {
                const store = await makeStore();
                const emptyBefore = (await load(store, testCase.section)).version;
                const writtenBefore = committed(await store.commit(quoteCase.section, (await load(store, quoteCase.section)).version, someChange(quoteCase, "q1")));
                expect(await store.clearAll()).toStrictEqual({kind: "cleared"});

                expect(await store.commit(testCase.section, emptyBefore, someChange(testCase, "t1"))).toStrictEqual({kind: "conflict"});
                expect(await store.commit(quoteCase.section, writtenBefore, someChange(quoteCase, "q2"))).toStrictEqual({kind: "conflict"});
                expect(await mirrorOf(store, testCase.section)).toStrictEqual(emptyMirror());
                expect(await mirrorOf(store, quoteCase.section)).toStrictEqual(emptyMirror());

                const fresh = (await load(store, quoteCase.section)).version;
                committed(await store.commit(quoteCase.section, fresh, someChange(quoteCase, "q3")));
                expect((await mirrorOf(store, quoteCase.section)).cursor).toBe("q3");
            });

            it("close után minden művelet unavailable", async () => {
                const store = await makeStore();
                const version = (await load(store, quoteCase.section)).version;
                store.close();
                expect((await store.load(quoteCase.section)).kind).toBe("unavailable");
                expect((await store.commit(quoteCase.section, version, someChange(quoteCase, "q1"))).kind).toBe("unavailable");
                expect((await store.clearAll()).kind).toBe("unavailable");
            });
        });
    });
}
