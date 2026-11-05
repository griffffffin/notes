/* A HELYI TÁR SZERZŐDÉSE - közös tesztkészlet minden tár-háttérnek (store.ts).

   CSAK TESZTEKBŐL hívható (a vitest `describe`/`it`-jét regisztrálja). A memória-tár tesztje
   (memoryStore.test.ts) és a lemezes tár valódi Chromiumban futó tesztje (a 3. pont) UGYANEZT
   futtatja: amit a motor egy tártól vár, az itt egyszer van leírva, és a két háttér nem csúszhat el
   egymástól úgy, hogy a tesztjeik külön-külön zöldek maradnak.

   Minden eset KÉT szekcióval fut (az idézettel és a teszt-szekcióval, test/sectionFixtures.ts). A
   mérce mindenütt a tiszta mag: a beírt változás visszaolvasva PONTOSAN applyChange(előző,
   változás) - a tár nem számol, csak tárol (l. store.ts). */

import * as v from "valibot";
import {describe, expect, it} from "vitest";
import {itemId, quoteCase, testCase, type SectionCase} from "../test/sectionFixtures";
import {applyChange, emptyMirror, type Change, type Mirror, type MirrorItem} from "./mirror";
import type {SectionDescriptor} from "./section";
import type {CommitResult, LocalStore, StoreVersion} from "./store";

/* A lemezes tár egy vödörbe legfeljebb ennyi elemet tesz (E2EE.md 6.6 F3b-2). A „sok elem" eset
   több vödörnyit ír, hogy a vödrök közti vágás ott is mérve legyen, ahol a memória-tárnak nincs
   ilyen határa. */
const BUCKET_ITEMS = 512;

/* A commit „committed" ága - VALÓDI vizsgálattal: ha conflict jött, a teszt itt, kimondva bukik. */
function committed(result: CommitResult): StoreVersion {
    if (result.kind !== "committed") throw new Error("A commitnak sikerülnie kellett volna, de conflict lett.");
    return result.version;
}

const changeOf = <T>(cursor: string, put: MirrorItem<T>[], remove: string[] = [], complete = false): Change<T> =>
    ({cursor, complete, put, remove, contentChanged: put.map((item) => item._id)});

function describeSection<T>(makeStore: () => Promise<LocalStore>, {section, content}: SectionCase<T>): void {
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
            for (const {content: value} of mixed()) if (value !== undefined) expect(() => v.parse(section.content, value)).not.toThrow();
        });

        it("üres indulás: kurzor nélküli, nem teljes, üres tükör", async () => {
            const {mirror} = await (await makeStore()).load(section);
            expect(mirror).toStrictEqual(emptyMirror<T>());
        });

        it("kör: a beírt változás visszaolvasva = applyChange(előző, változás) - minden elemfajtával", async () => {
            const store = await makeStore();
            const before = await store.load(section);
            const change = changeOf("c1", mixed());
            committed(await store.commit(section, before.version, change));
            expect((await store.load(section)).mirror).toStrictEqual(applyChange(before.mirror, change));
        });

        it("felülírás és törlés egy változásban", async () => {
            const store = await makeStore();
            const first = committed(await store.commit(section, (await store.load(section)).version, changeOf("c1", mixed())));
            const second = changeOf("c2", [item(5, 21), item(9, 22, {_id: itemId(1)})], [itemId(2), itemId(4)], true);
            const expected = applyChange(applyChange(emptyMirror<T>(), changeOf("c1", mixed())), second);
            committed(await store.commit(section, first, second));
            expect((await store.load(section)).mirror).toStrictEqual(expected);
        });

        it("CAS: a sikeres commit új verziót ad, és a régi verzióval a következő commit conflict - semmit nem ír", async () => {
            const store = await makeStore();
            const stale = (await store.load(section)).version;
            const fresh = committed(await store.commit(section, stale, changeOf("c1", [item(1, 11)])));
            expect(fresh.matches(stale)).toBe(false);
            const written = (await store.load(section)).mirror;

            expect(await store.commit(section, stale, changeOf("c2", [item(2, 12)]))).toStrictEqual({kind: "conflict"});
            expect((await store.load(section)).mirror).toStrictEqual(written);
        });

        it("a verzió stabil: két olvasás ugyanazt adja, és a commit verziója = a következő olvasásé", async () => {
            const store = await makeStore();
            const one = (await store.load(section)).version;
            expect(one.matches((await store.load(section)).version)).toBe(true);
            const next = committed(await store.commit(section, one, changeOf("c1", [item(1, 11)])));
            expect(next.matches((await store.load(section)).version)).toBe(true);
        });

        it(`sok elem (${BUCKET_ITEMS} fölött, több vödörnyi): mind visszajön, és a részleges módosítás is pontos`, async () => {
            const store = await makeStore();
            const many = Array.from({length: 1300}, (_, index) => item(index + 1, index + 1));
            const first = changeOf("c1", many);
            const version = committed(await store.commit(section, (await store.load(section)).version, first));
            const afterFirst = applyChange(emptyMirror<T>(), first);
            expect((await store.load(section)).mirror).toStrictEqual(afterFirst);

            const updated = Array.from({length: 100}, (_, index) => item(index + 1, 5000 + index, {content: content(9000 + index)}));
            const removed = Array.from({length: 700}, (_, index) => itemId(600 + index));
            const second = changeOf("c2", updated, removed, true);
            committed(await store.commit(section, version, second));
            expect((await store.load(section)).mirror).toStrictEqual(applyChange(afterFirst, second));
        });

        it("a korábban olvasott tükör nem változik egy későbbi commit után", async () => {
            const store = await makeStore();
            const loaded = await store.load(section);
            committed(await store.commit(section, loaded.version, changeOf("c1", mixed())));
            const held = await store.load(section);
            const frozen = structuredClone({cursor: held.mirror.cursor, items: [...held.mirror.items.values()]});
            committed(await store.commit(section, held.version, changeOf("c2", [item(1, 99, {content: content(77)})], [itemId(3)])));
            expect({cursor: held.mirror.cursor, items: [...held.mirror.items.values()]}).toStrictEqual(frozen);
        });

        it("a tár másolatot tart: a commit után módosított hívói objektum nem szivárog be", async () => {
            const store = await makeStore();
            const mutable = {_id: itemId(1), order: 1, seq: 11, content: content(1), damage: undefined, confirmed: true};
            committed(await store.commit(section, (await store.load(section)).version, changeOf("c1", [mutable])));
            mutable.order = 999;
            mutable.content = content(2);
            const stored = (await store.load(section)).mirror.items.get(itemId(1));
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
                changeOf(cursor, [{_id: itemId(1), order: 1, seq: 1, content: content(1), damage: undefined, confirmed: true}]);
            const load = <T>(store: LocalStore, section: SectionDescriptor<T>): Promise<Mirror<T>> =>
                store.load(section).then(({mirror}) => mirror);

            it("függetlenek: az egyik commitja a másik tükrét és verzióját nem érinti", async () => {
                const store = await makeStore();
                const testVersion = (await store.load(testCase.section)).version;
                committed(await store.commit(quoteCase.section, (await store.load(quoteCase.section)).version, someChange(quoteCase, "q1")));
                expect(await load(store, testCase.section)).toStrictEqual(emptyMirror());
                expect(testVersion.matches((await store.load(testCase.section)).version)).toBe(true);
                committed(await store.commit(testCase.section, testVersion, someChange(testCase, "t1")));
                expect((await load(store, quoteCase.section)).cursor).toBe("q1");
            });

            it("clearAll: minden szekció üres lesz", async () => {
                const store = await makeStore();
                committed(await store.commit(quoteCase.section, (await store.load(quoteCase.section)).version, someChange(quoteCase, "q1")));
                committed(await store.commit(testCase.section, (await store.load(testCase.section)).version, someChange(testCase, "t1")));
                await store.clearAll();
                expect(await load(store, quoteCase.section)).toStrictEqual(emptyMirror());
                expect(await load(store, testCase.section)).toStrictEqual(emptyMirror());
            });

            it("ABA-őr: a törlés előtti verzió a törlés után SEM ír - az üres szekcióé sem, aminek a friss párja szintén „első\"", async () => {
                const store = await makeStore();
                const emptyBefore = (await store.load(testCase.section)).version;
                const writtenBefore = committed(await store.commit(quoteCase.section, (await store.load(quoteCase.section)).version, someChange(quoteCase, "q1")));
                await store.clearAll();

                expect(await store.commit(testCase.section, emptyBefore, someChange(testCase, "t1"))).toStrictEqual({kind: "conflict"});
                expect(await store.commit(quoteCase.section, writtenBefore, someChange(quoteCase, "q2"))).toStrictEqual({kind: "conflict"});
                expect(await load(store, testCase.section)).toStrictEqual(emptyMirror());
                expect(await load(store, quoteCase.section)).toStrictEqual(emptyMirror());

                const fresh = (await store.load(quoteCase.section)).version;
                committed(await store.commit(quoteCase.section, fresh, someChange(quoteCase, "q3")));
                expect((await load(store, quoteCase.section)).cursor).toBe("q3");
            });
        });
    });
}
