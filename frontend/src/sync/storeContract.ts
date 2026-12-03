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
import type {QuoteContent} from "../types/api";
import {chunkOf} from "./itemMap";
import {applyChange, emptyMirror, immutableContent, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {CommitResult, LoadResult, LocalStore, SectionStore, StoreVersion} from "./store";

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

const load = async <T>(store: SectionStore<T>) => intact(await store.load());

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
            const {mirror} = await load((await makeStore()).section(section));
            expect(mirror).toStrictEqual(emptyMirror<T>());
        });

        it("kör: a beírt változás visszaolvasva = applyChange(előző, változás) - minden elemfajtával", async () => {
            const store = (await makeStore()).section(section);
            const before = await load(store);
            const change = changeOf("c1", mixed(), [], true);
            committed(await store.commit(before.version, change));
            expect((await load(store)).mirror).toStrictEqual(applyChange(before.mirror, change));
        });

        it("felülírás és törlés egy változásban", async () => {
            const store = (await makeStore()).section(section);
            const first = committed(await store.commit((await load(store)).version, changeOf("c1", mixed(), [], true)));
            const second = changeOf("c2", [item(5, 21), item(9, 22, {_id: itemId(1)})], [itemId(2), itemId(4)], true);
            const expected = applyChange(applyChange(emptyMirror<T>(), changeOf("c1", mixed(), [], true)), second);
            committed(await store.commit(first, second));
            expect((await load(store)).mirror).toStrictEqual(expected);
        });

        it("több lapos kör (nem teljes tükör), közben újraolvasva, aztán a záró lap - minden ponton pontos", async () => {
            const store = (await makeStore()).section(section);
            let expected = emptyMirror<T>();
            let version = (await load(store)).version;
            const pages = [
                changeOf("p1", Array.from({length: 40}, (_, index) => item(index + 1, index + 1))),
                changeOf("p2", [item(41, 41), item(3, 50, {content: content(300)})], [itemId(7)]),
                changeOf("p3", [item(42, 51, {damage: "json"})], [itemId(41)]),
            ];
            for (const page of pages) {
                version = committed(await store.commit(version, page));
                expected = applyChange(expected, page);
                expect((await load(store)).mirror).toStrictEqual(expected);
            }
            const closing = changeOf("done", [item(43, 60)], [itemId(1)], true);
            committed(await store.commit(version, closing));
            expected = applyChange(expected, closing);
            expect((await load(store)).mirror).toStrictEqual(expected);
            // A záró lap után a tükör teljes: egy következő, teljes tükörre írt lap is pontos.
            const delta = changeOf("d1", [item(2, 70, {content: content(301)})], [itemId(42)], true);
            committed(await store.commit((await load(store)).version, delta));
            expect((await load(store)).mirror).toStrictEqual(applyChange(expected, delta));
        });

        it("több lapos delta egy teljes tükrön (nem záró lapok), közben újraolvasva, aztán a záró lap - minden ponton pontos", async () => {
            const store = (await makeStore()).section(section);
            const full = changeOf("c1", Array.from({length: 60}, (_, index) => item(index + 1, index + 1)), [], true);
            let version = committed(await store.commit((await load(store)).version, full));
            let expected = applyChange(emptyMirror<T>(), full);
            const pages = [
                changeOf("d1", Array.from({length: 30}, (_, index) => item(index + 1, 100 + index, {content: content(500 + index)})), [], true, false),
                changeOf("d2", [item(61, 200), item(2, 201, {damage: "gcm"})], [itemId(40), itemId(41)], true, false),
            ];
            for (const page of pages) {
                version = committed(await store.commit(version, page));
                expected = applyChange(expected, page);
                expect((await load(store)).mirror).toStrictEqual(expected);
            }
            const closing = changeOf("d3", [item(62, 300)], [itemId(1)], true, true);
            committed(await store.commit((await load(store)).version, closing));
            expected = applyChange(expected, closing);
            expect((await load(store)).mirror).toStrictEqual(expected);
            // A futás után egy egyelemes delta is pontos.
            const delta = changeOf("d4", [item(3, 400, {content: content(401)})], [], true);
            committed(await store.commit((await load(store)).version, delta));
            expect((await load(store)).mirror).toStrictEqual(applyChange(expected, delta));
        });

        it("a záró lap üresen is lezárja a futást: utána a tükör pontos, és egy következő írás is", async () => {
            const store = (await makeStore()).section(section);
            const full = changeOf("c1", [item(1, 1), item(2, 2)], [], true);
            let version = committed(await store.commit((await load(store)).version, full));
            const open = changeOf("d1", [item(1, 10, {content: content(10)})], [], true, false);
            version = committed(await store.commit(version, open));
            const expected = applyChange(applyChange(emptyMirror<T>(), full), open);
            // Ugyanaz a kurzor, nincs elem: a tükörben semmi nem változik - a lemezes tár mégis lezárja a futást.
            version = committed(await store.commit(version, changeOf("d1", [], [], true, true)));
            expect((await load(store)).mirror).toStrictEqual(expected);
            const after = changeOf("d2", [item(2, 20)], [], true);
            committed(await store.commit((await load(store)).version, after));
            expect((await load(store)).mirror).toStrictEqual(applyChange(expected, after));
        });

        it("újrakezdés egy teljes tükrön: minden elem megerősítetlen lesz, a kör végén a söprés után pontos", async () => {
            const store = (await makeStore()).section(section);
            const full = changeOf("c1", Array.from({length: 30}, (_, index) => item(index + 1, index + 1)), [], true);
            let version = committed(await store.commit((await load(store)).version, full));
            let expected = applyChange(emptyMirror<T>(), full);
            // Az újrakezdés első lapja (mark): mindenki megerősítetlen, a tükör nem teljes.
            const mark = changeOf("r1", [...expected.items.values()].map((one) => ({...one, confirmed: false})));
            version = committed(await store.commit(version, mark));
            expected = applyChange(expected, mark);
            expect((await load(store)).mirror).toStrictEqual(expected);
            // A záró lap: amit hozott, megerősített; amit nem, a söprés törli.
            const sweep = changeOf("r2", [item(1, 100), item(2, 101)],
                Array.from({length: 28}, (_, index) => itemId(index + 3)), true);
            committed(await store.commit(version, sweep));
            expect((await load(store)).mirror).toStrictEqual(applyChange(expected, sweep));
        });

        it("CAS: a sikeres commit új verziót ad, és a régi verzióval a következő commit conflict - semmit nem ír", async () => {
            const store = (await makeStore()).section(section);
            const stale = (await load(store)).version;
            const fresh = committed(await store.commit(stale, changeOf("c1", [item(1, 11)])));
            expect(fresh.matches(stale)).toBe(false);
            const written = (await load(store)).mirror;

            expect(await store.commit(stale, changeOf("c2", [item(2, 12)]))).toStrictEqual({kind: "conflict"});
            expect((await load(store)).mirror).toStrictEqual(written);
        });

        it("a verzió stabil: két olvasás ugyanazt adja, és a commit verziója = a következő olvasásé", async () => {
            const store = (await makeStore()).section(section);
            const one = (await load(store)).version;
            expect(one.matches((await load(store)).version)).toBe(true);
            const next = committed(await store.commit(one, changeOf("c1", [item(1, 11)])));
            expect(next.matches((await load(store)).version)).toBe(true);
        });

        it("két betöltés írás nélkül UGYANAZT a tükör-objektumot adja - az üres szekcióé is (a felület így nem rajzol újra)", async () => {
            const store = (await makeStore()).section(section);
            const empty = await load(store);
            expect((await load(store)).mirror).toBe(empty.mirror);
            committed(await store.commit(empty.version, changeOf("c1", mixed(), [], true)));
            const written = (await load(store)).mirror;
            expect((await load(store)).mirror).toBe(written);
        });

        it("egy írás után a betöltésben csak az érintett elem és része új: a többi rész és elem a régi objektum", async () => {
            const store = (await makeStore()).section(section);
            const many = Array.from({length: 600}, (_, index) => item(index + 1, index + 1));
            committed(await store.commit((await load(store)).version, changeOf("c1", many, [], true)));
            const before = await load(store);
            const target = itemId(7);
            const changed = item(7, 700, {content: content(707)});
            committed(await store.commit(before.version, changeOf("c2", [changed], [], true)));
            const after = (await load(store)).mirror;
            expect(after.items.get(target)).toStrictEqual(changed);
            for (const [index, part] of after.items.chunks.entries())
                if (index !== chunkOf(target)) expect(part).toBe(before.mirror.items.chunks[index]);
            for (const one of before.mirror.items.values())
                if (one._id !== target) expect(after.items.get(one._id)).toBe(one);
        });

        it("üres változás (semmi nem változik, a kurzor sem): nem ír, a verzió marad", async () => {
            const store = (await makeStore()).section(section);
            const version = committed(await store.commit((await load(store)).version, changeOf("c1", [item(1, 11)], [], true)));
            const written = (await load(store)).mirror;
            const same = committed(await store.commit(version, changeOf("c1", [], [], true)));
            expect(same.matches(version)).toBe(true);
            expect((await load(store)).mirror).toStrictEqual(written);
            // A régi verzió tovább is érvényes: semmi nem íródott közben.
            committed(await store.commit(version, changeOf("c2", [item(2, 12)], [], true)));
        });

        it("sok elem (mind a 256 rész érintett): mind visszajön, és a részleges módosítás is pontos", async () => {
            const store = (await makeStore()).section(section);
            const many = Array.from({length: 1300}, (_, index) => item(index + 1, index + 1));
            const first = changeOf("c1", many, [], true);
            const version = committed(await store.commit((await load(store)).version, first));
            const afterFirst = applyChange(emptyMirror<T>(), first);
            expect((await load(store)).mirror).toStrictEqual(afterFirst);

            const updated = Array.from({length: 100}, (_, index) => item(index + 1, 5000 + index, {content: content(9000 + index)}));
            const removed = Array.from({length: 700}, (_, index) => itemId(600 + index));
            const second = changeOf("c2", updated, removed, true);
            committed(await store.commit(version, second));
            expect((await load(store)).mirror).toStrictEqual(applyChange(afterFirst, second));
        });

        it("nagy elem (64 000 karakter fölött): kör, egy szomszéd módosítása, a nagy tartalom cseréje, törlés", async () => {
            const store = (await makeStore()).section(section);
            let expected = emptyMirror<T>();
            let version = (await load(store)).version;
            const steps: Change<T>[] = [
                changeOf("c1", [item(1, 1, {content: big(1)}), item(2, 2), item(3, 3, {content: big(3), damage: "gcm"})], [], true),
                changeOf("c2", [item(2, 4, {content: content(20)})], [], true),
                changeOf("c3", [item(1, 5, {content: big(10)}), item(3, 6, {content: content(30)})], [], true),
                changeOf("c4", [], [itemId(1)], true),
            ];
            for (const step of steps) {
                version = committed(await store.commit(version, step));
                expected = applyChange(expected, step);
                expect((await load(store)).mirror).toStrictEqual(expected);
            }
        });

        it("a betöltött elemek és a tartalmuk - a beágyazottak is - fagyasztottak: egy átírási kísérlet hangosan elhasal", async () => {
            const deeplyFrozen = (value: unknown): boolean =>
                typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(deeplyFrozen));
            const store = (await makeStore()).section(section);
            committed(await store.commit((await load(store)).version, changeOf("c1", mixed(), [], true)));
            const {mirror} = await load(store);
            expect(mirror.items.size).toBe(mixed().length);
            for (const stored of mirror.items.values()) {
                expect(deeplyFrozen(stored)).toBe(true);
                expect(() => Object.assign(stored, {order: -1})).toThrow(TypeError);
            }
        });

        it("a korábban olvasott tükör nem változik egy későbbi commit után", async () => {
            const store = (await makeStore()).section(section);
            const loaded = await load(store);
            committed(await store.commit(loaded.version, changeOf("c1", mixed())));
            const held = await load(store);
            const frozen = structuredClone({cursor: held.mirror.cursor, items: [...held.mirror.items.values()]});
            committed(await store.commit(held.version, changeOf("c2", [item(1, 99, {content: content(77)})], [itemId(3)])));
            expect({cursor: held.mirror.cursor, items: [...held.mirror.items.values()]}).toStrictEqual(frozen);
        });

        it("a tár másolatot tart: a commit után módosított hívói objektum nem szivárog be - egy KÖVETKEZŐ írással sem", async () => {
            const store = (await makeStore()).section(section);
            const mutable: Writable<MirrorItem<T>> = {_id: itemId(1), order: 1, seq: 11, content: content(1), damage: undefined, confirmed: true};
            const version = committed(await store.commit((await load(store)).version, changeOf("c1", [mutable], [], true)));
            mutable.order = 999;
            mutable.content = content(2);
            /* Egy következő írás - KÖZBENSŐ betöltés nélkül, ahogy a motor is dolgozik (a betöltés a lemezről
               frissítené a tár saját tükrét, és elfedné a hibát) -, ami a lemezes tárnál ugyanazt a részt írja
               újra (egy szomszéd a részben, itemMap.ts): a módosított hívói objektum ekkor sem kerülhet ki. */
            const neighbour = Array.from({length: 5000}, (_, index) => index + 2).find((n) => chunkOf(itemId(n)) === chunkOf(itemId(1)));
            if (neighbour === undefined) throw new Error("Nincs szomszéd a részben.");
            committed(await store.commit(version, changeOf("c2", [item(neighbour, 12)], [], true)));
            const stored = (await load(store)).mirror.items.get(itemId(1));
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
            const mirrorOf = async <T>(store: SectionStore<T>): Promise<Mirror<T>> => (await load(store)).mirror;
            /* Egy tár a két szekció kezelőjével. */
            const opened = async () => {
                const store = await makeStore();
                return {store, quotes: store.section(quoteCase.section), tests: store.section(testCase.section)};
            };

            it("függetlenek: az egyik commitja a másik tükrét és verzióját nem érinti", async () => {
                const {quotes, tests} = await opened();
                const testVersion = (await load(tests)).version;
                committed(await quotes.commit((await load(quotes)).version, someChange(quoteCase, "q1")));
                expect(await mirrorOf(tests)).toStrictEqual(emptyMirror());
                expect(testVersion.matches((await load(tests)).version)).toBe(true);
                committed(await tests.commit(testVersion, someChange(testCase, "t1")));
                expect((await mirrorOf(quotes)).cursor).toBe("q1");
            });

            it("clearAll: minden szekció üres lesz", async () => {
                const {store, quotes, tests} = await opened();
                committed(await quotes.commit((await load(quotes)).version, someChange(quoteCase, "q1")));
                committed(await tests.commit((await load(tests)).version, someChange(testCase, "t1")));
                expect(await store.clearAll()).toStrictEqual({kind: "cleared"});
                expect(await mirrorOf(quotes)).toStrictEqual(emptyMirror());
                expect(await mirrorOf(tests)).toStrictEqual(emptyMirror());
            });

            it("ABA-őr: a törlés előtti verzió a törlés után SEM ír - az üres szekcióé sem, aminek a friss párja szintén „első\"", async () => {
                const {store, quotes, tests} = await opened();
                const emptyBefore = (await load(tests)).version;
                const writtenBefore = committed(await quotes.commit((await load(quotes)).version, someChange(quoteCase, "q1")));
                expect(await store.clearAll()).toStrictEqual({kind: "cleared"});

                expect(await tests.commit(emptyBefore, someChange(testCase, "t1"))).toStrictEqual({kind: "conflict"});
                expect(await quotes.commit(writtenBefore, someChange(quoteCase, "q2"))).toStrictEqual({kind: "conflict"});
                expect(await mirrorOf(tests)).toStrictEqual(emptyMirror());
                expect(await mirrorOf(quotes)).toStrictEqual(emptyMirror());

                const fresh = (await load(quotes)).version;
                committed(await quotes.commit(fresh, someChange(quoteCase, "q3")));
                expect((await mirrorOf(quotes)).cursor).toBe("q3");
            });

            it("close után minden művelet unavailable - egy utána kért kezelőé is", async () => {
                const {store, quotes} = await opened();
                const version = (await load(quotes)).version;
                store.close();
                expect((await quotes.load()).kind).toBe("unavailable");
                expect((await quotes.commit(version, someChange(quoteCase, "q1"))).kind).toBe("unavailable");
                expect((await store.clearAll()).kind).toBe("unavailable");
                const late = store.section({name: "kesobbi", content: testCase.section.content});
                expect((await late.load()).kind).toBe("unavailable");
            });
        });

        describe("a kezelő (store.ts `SectionStore`)", () => {
            it("egy szekció-névre tárolónként egy kezelő: a második kérés hangosan bukik - más leíró-objektummal is", async () => {
                const store = await makeStore();
                store.section(quoteCase.section);
                expect(() => store.section(quoteCase.section)).toThrow("már van kezelője");
                expect(() => store.section({...quoteCase.section})).toThrow("már van kezelője");
                // Egy másik tárban ugyanaz a név szabad.
                expect((await (await makeStore()).section(quoteCase.section).load()).kind).toBe("loaded");
            });

            it("a kezelő a szekció típusát rögzíti: más tartalmú változás nem fordul le, és a kezelő nem szélesíthető", () => {
                /* FORDÍTÁSI teszt (a `tsc` futtatja, l. store.ts `SectionStore`): ha a `commit` metódus volna, vagy a
                   kezelő típusa más okból szélesíthetővé válna, a két `@ts-expect-error` „fölösleges" lenne, és a
                   típusellenőrzés bukna. A függvényt nem hívjuk: a sorai csak a fordítónak szólnak. */
                const typeOnly = (quotes: SectionStore<QuoteContent>, version: StoreVersion, change: Change<unknown>): void => {
                    // @ts-expect-error - ismeretlen alakú tartalom nem írható az idézet-szekcióba
                    void quotes.commit(version, change);
                    // @ts-expect-error - az idézet-kezelő nem adható értékül egy `unknown` tartalmú kezelőnek
                    void (quotes satisfies SectionStore<unknown>);
                };
                expect(typeOnly).toBeTypeOf("function");
            });
        });
    });
}
