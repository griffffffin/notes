import {describe, expect, it, vi} from "vitest";
import {itemId, quoteCase, testCase, type SectionCase} from "../test/sectionFixtures";
import {ItemMap} from "./itemMap";
import {
    applyChange, applyPage, emptyMirror, sameJson,
    type DecodedItem, type DecodedPage, type Mirror, type MirrorItem, type PageOutcome, type Tombstone,
} from "./mirror";

/* A SZINKRON TISZTA MAGJÁNAK TESZTJEI (mirror.ts) - minden szabály KÉT szekcióval (az idézettel és
   egy más alakú teszt-szekcióval, l. test/sectionFixtures.ts), hogy egy idézetre szabott feltevés ne
   csúszhasson be. A lapok a szerver lapjának visszafejtett alakjai (DecodedPage). */

type Applied<T> = Extract<PageOutcome<T>, {kind: "applied"}>;

/* Az eredmény „applied" ága - VALÓDI vizsgálattal: ha nem az, a teszt itt, a fajtával bukik. */
function applied<T>(outcome: PageOutcome<T>): Applied<T> {
    if (outcome.kind !== "applied") throw new Error(`"applied" lapot vártam, ez jött: ${JSON.stringify(outcome)}`);
    return outcome;
}

/* Egy elem a tükörből - hangosan, ha nincs ott. */
function itemOf<T>(mirror: Mirror<T>, id: string): MirrorItem<T> {
    const item = mirror.items.get(id);
    if (item === undefined) throw new Error(`Nincs ilyen elem a tükörben: ${id}`);
    return item;
}

/* A tükör összevethető pillanatképe (a Map nem JSON): a mutáció-mentesség és a mély egyezés méréséhez. */
const snapshot = <T>(mirror: Mirror<T>): string => JSON.stringify({
    cursor: mirror.cursor, complete: mirror.complete,
    items: [...mirror.items.values()].map((item) => ({...item, content: item.content ?? "-"})),
});

function describeMirror<T>(name: string, {content, reordered}: SectionCase<T>): void {
    const good = (n: number, seq: number, order = n): DecodedItem<T> => ({_id: itemId(n), order, seq, content: content(n)});
    const page = (cursor: string, parts: {reset?: boolean; items?: DecodedItem<T>[]; deleted?: Tombstone[]} = {}): DecodedPage<T> => ({
        cursor, reset: parts.reset ?? false, items: parts.items ?? [], deleted: parts.deleted ?? [], done: false,
    });
    const done = (cursor: string, count: number, parts: {reset?: boolean; items?: DecodedItem<T>[]; deleted?: Tombstone[]} = {}): DecodedPage<T> => ({
        ...page(cursor, parts), done: true, count,
    });
    /* Egy teljes, kész tükör n elemmel (1..n, seq = 10·i), egy első szinkronon át. */
    const fullMirror = (n: number): Mirror<T> => {
        const items = Array.from({length: n}, (_, index) => good(index + 1, 10 * (index + 1)));
        return applied(applyPage(emptyMirror<T>(), null, done("c0", n, {reset: true, items}))).next;
    };

    describe(`a tiszta mag (${name})`, () => {
        describe("változtathatatlanság (a tükör fagyasztott - mirror.ts „A tükör változtathatatlan\")", () => {
            const deeplyFrozen = (value: unknown): boolean =>
                typeof value !== "object" || value === null || (Object.isFrozen(value) && Object.values(value).every(deeplyFrozen));

            it("amit egy lap gyárt - ép, sérült és újrakezdéskor megjelölt elem -, az fagyasztott, a tartalma mélyen is", () => {
                const mirror = fullMirror(3);
                const damaged: DecodedItem<T> = {_id: itemId(2), order: 2, seq: 99, damage: "gcm"};
                const marked = applied(applyPage(mirror, "c0", page("r1", {reset: true, items: [good(4, 1), damaged]})));
                for (const produced of [...mirror.items.values(), ...marked.change.put]) {
                    expect(deeplyFrozen(produced)).toBe(true);
                    // Az ES-modul szigorú módjában az átírás nem némán marad el, hanem dob.
                    expect(() => Object.assign(produced, {order: -1})).toThrow(TypeError);
                }
            });

            it("a beérkező tartalom-objektumot fagyasztja (a mag a sajátjaként tartja meg, nem másolja)", () => {
                const fresh = content(1);
                const {next} = applied(applyPage(emptyMirror<T>(), null,
                    page("c1", {reset: true, items: [{_id: itemId(1), order: 1, seq: 1, content: fresh}]})));
                expect(itemOf(next, itemId(1)).content).toBe(fresh);
                expect(deeplyFrozen(fresh)).toBe(true);
            });
        });

        describe("folytonosság-őr", () => {
            it("más kurzorról kért lap: stale, semmi nem változik", () => {
                const mirror = fullMirror(2);
                const before = snapshot(mirror);
                expect(applyPage(mirror, "régi-kurzor", page("c1", {items: [good(3, 99)]}))).toEqual({kind: "stale"});
                expect(applyPage(emptyMirror<T>(), "c0", page("c1"))).toEqual({kind: "stale"});
                expect(snapshot(mirror)).toBe(before);
            });
        });

        describe("első szinkron", () => {
            it("a reset lap elemei megerősítettek, de a tükör a záró lapig nem teljes", () => {
                const outcome = applied(applyPage(emptyMirror<T>(), null, page("c1", {reset: true, items: [good(1, 5), good(2, 6)]})));
                expect(outcome.next.cursor).toBe("c1");
                expect(outcome.next.complete).toBe(false);
                expect(outcome.next.items.size).toBe(2);
                expect(itemOf(outcome.next, itemId(1))).toEqual({_id: itemId(1), order: 1, seq: 5, content: content(1), damage: undefined, confirmed: true});
                expect(outcome.fullResync).toBe(false);
                expect(outcome.change.contentChanged.toSorted()).toEqual([itemId(1), itemId(2)]);

                const last = applied(applyPage(outcome.next, "c1", done("c2", 3, {items: [good(3, 7)]})));
                expect(last.next.complete).toBe(true);
                expect(last.next.items.size).toBe(3);
            });

            it("a záró lap elemszáma nem egyezik: countMismatch, és nem íródik semmi", () => {
                const mirror = applied(applyPage(emptyMirror<T>(), null, page("c1", {reset: true, items: [good(1, 5)]}))).next;
                expect(applyPage(mirror, "c1", done("c2", 3, {items: [good(2, 6)]})))
                    .toEqual({kind: "countMismatch", expected: 3, actual: 2});
            });
        });

        describe("delta: a sorszám-szabály", () => {
            it("nagyobb seq felülírja a tartalmat; a régi tükör érintetlen", () => {
                const mirror = fullMirror(2);
                const before = snapshot(mirror);
                const outcome = applied(applyPage(mirror, "c0", page("c1", {items: [{...good(9, 50), _id: itemId(1)}]})));
                expect(itemOf(outcome.next, itemId(1)).content).toEqual(content(9));
                expect(itemOf(outcome.next, itemId(1)).seq).toBe(50);
                expect(outcome.change.contentChanged).toEqual([itemId(1)]);
                expect(outcome.next.complete).toBe(true);
                expect(snapshot(mirror)).toBe(before);
            });

            it("kisebb vagy egyenlő seq-ű változat nem ír felül (egy megismételt lap nem árt)", () => {
                const mirror = fullMirror(2);
                const outcome = applied(applyPage(mirror, "c0", page("c1", {
                    items: [{...good(9, 10), _id: itemId(1)}, {...good(8, 3), _id: itemId(2)}],
                })));
                expect(outcome.change.put).toEqual([]);
                expect(outcome.next.items).toBe(mirror.items);
                expect(itemOf(outcome.next, itemId(1)).content).toEqual(content(1));
            });

            it("csak a sorrend változott: a tartalom-objektum a RÉGI marad, és nincs tartalom-változás", () => {
                const mirror = fullMirror(2);
                const oldContent = itemOf(mirror, itemId(1)).content;
                const outcome = applied(applyPage(mirror, "c0", page("c1", {items: [good(1, 60, 77)]})));
                expect(itemOf(outcome.next, itemId(1)).order).toBe(77);
                expect(itemOf(outcome.next, itemId(1)).content).toBe(oldContent);
                expect(outcome.change.contentChanged).toEqual([]);
                expect(outcome.change.put.map((item) => item._id)).toEqual([itemId(1)]);
            });

            it("a kulcsok más sorrendje sem tartalom-változás (sameJson): a régi objektum marad", () => {
                const mirror = fullMirror(1);
                const kept = itemOf(mirror, itemId(1)).content;
                const outcome = applied(applyPage(mirror, "c0", page("c1", {items: [{_id: itemId(1), order: 1, seq: 70, content: reordered(1)}]})));
                expect(outcome.change.contentChanged).toEqual([]);
                expect(itemOf(outcome.next, itemId(1)).content).toBe(kept);
            });

            it("új elem: felírva, tartalom-változásként", () => {
                const outcome = applied(applyPage(fullMirror(1), "c0", page("c1", {items: [good(5, 80)]})));
                expect(outcome.next.items.size).toBe(2);
                expect(outcome.change.contentChanged).toEqual([itemId(5)]);
            });
        });

        describe("sírkő", () => {
            it("a nála kisebb seq-ű elemet törli, a nagyobbat meghagyja, az ismeretlent figyelmen kívül hagyja", () => {
                const mirror = fullMirror(3); // seq: 10, 20, 30
                const outcome = applied(applyPage(mirror, "c0", page("c1", {deleted: [
                    {_id: itemId(1), seq: 15}, {_id: itemId(2), seq: 20}, {_id: itemId(3), seq: 25}, {_id: itemId(9), seq: 99},
                ]})));
                expect(outcome.change.remove).toEqual([itemId(1)]);
                expect([...outcome.next.items.keys()].toSorted()).toEqual([itemId(2), itemId(3)]);
            });
        });

        describe("sérült elem", () => {
            it("a sérült változat megjelöl, de az utolsó ÉP tartalom marad (ugyanaz az objektum)", () => {
                const mirror = fullMirror(1);
                const kept = itemOf(mirror, itemId(1)).content;
                const outcome = applied(applyPage(mirror, "c0", page("c1", {items: [{_id: itemId(1), order: 1, seq: 40, damage: "gcm"}]})));
                const item = itemOf(outcome.next, itemId(1));
                expect(item.damage).toBe("gcm");
                expect(item.seq).toBe(40);
                expect(item.content).toBe(kept);
                expect(outcome.change.contentChanged).toEqual([]);
            });

            it("új, sérült elem: nincs ép tartalom - senki számára nem olvasható", () => {
                const outcome = applied(applyPage(fullMirror(1), "c0", page("c1", {items: [{_id: itemId(4), order: 4, seq: 40, damage: "schema"}]})));
                expect(itemOf(outcome.next, itemId(4))).toEqual({_id: itemId(4), order: 4, seq: 40, content: undefined, damage: "schema", confirmed: true});
            });

            it("egy későbbi ép változat leveszi a jelölést; egyező tartalomnál a régi objektum marad", () => {
                const mirror = fullMirror(1);
                const kept = itemOf(mirror, itemId(1)).content;
                const damaged = applied(applyPage(mirror, "c0", page("c1", {items: [{_id: itemId(1), order: 1, seq: 40, damage: "json"}]}))).next;
                const healed = applied(applyPage(damaged, "c1", page("c2", {items: [good(1, 41)]})));
                expect(itemOf(healed.next, itemId(1)).damage).toBeUndefined();
                expect(itemOf(healed.next, itemId(1)).content).toBe(kept);
                expect(healed.change.contentChanged).toEqual([]);

                const changed = applied(applyPage(damaged, "c1", page("c2", {items: [{...good(6, 41), _id: itemId(1)}]})));
                expect(itemOf(changed.next, itemId(1)).content).toEqual(content(6));
                expect(changed.change.contentChanged).toEqual([itemId(1)]);
            });
        });

        describe("a futás vége (`done`): a változás a lapét viszi tovább", () => {
            it("nem záró lap: done hamis - egy teljes tükrön is, és a tükör teljes marad", () => {
                const outcome = applied(applyPage(fullMirror(3), "c0", page("c1", {items: [good(1, 99)]})));
                expect(outcome.change.done).toBe(false);
                expect(outcome.change.complete).toBe(true);
            });

            it("záró lap: done igaz, és a tükör teljes", () => {
                const outcome = applied(applyPage(fullMirror(3), "c0", done("c1", 3, {items: [good(1, 99)]})));
                expect(outcome.change.done).toBe(true);
                expect(outcome.change.complete).toBe(true);
            });

            it("újrakezdés: a jelölő lap nem zár (done hamis, a tükör nem teljes), a kör záró lapja zár", () => {
                const marked = applied(applyPage(fullMirror(3), "c0", page("r1", {reset: true, items: [good(1, 1)]})));
                expect(marked.change.done).toBe(false);
                expect(marked.change.complete).toBe(false);
                const closed = applied(applyPage(marked.next, "r1", done("r2", 1)));
                expect(closed.change.done).toBe(true);
                expect(closed.change.complete).toBe(true);
            });
        });

        describe("ismétlődő azonosító a lapon", () => {
            it.each([
                ["két elem", (pageOf: typeof page) => pageOf("c1", {items: [good(1, 50), good(1, 51)]})],
                ["elem és sírkő", (pageOf: typeof page) => pageOf("c1", {items: [good(1, 50)], deleted: [{_id: itemId(1), seq: 52}]})],
                ["két sírkő", (pageOf: typeof page) => pageOf("c1", {deleted: [{_id: itemId(1), seq: 52}, {_id: itemId(1), seq: 53}]})],
            ])("%s: invalidPage, a lap nem kerül be", (_, build) => {
                expect(applyPage(fullMirror(1), "c0", build(page))).toEqual({kind: "invalidPage", duplicateId: itemId(1)});
            });
        });

        describe("szerver-oldali újrakezdés: mark-and-sweep", () => {
            it("a reset minden meglévő elemet megerősítetlenné tesz; a tükör nem teljes; a tartalom nem változik", () => {
                const mirror = fullMirror(3);
                const outcome = applied(applyPage(mirror, "c0", page("g2.1", {reset: true})));
                expect([...outcome.next.items.values()].every((item) => !item.confirmed)).toBe(true);
                expect(outcome.next.complete).toBe(false);
                expect(outcome.fullResync).toBe(true);
                expect(outcome.change.contentChanged).toEqual([]);
                expect(itemOf(outcome.next, itemId(2)).content).toBe(itemOf(mirror, itemId(2)).content);
            });

            it("az újra hozott elem a seq-étől függetlenül felülír (a visszaállított számláló kisebb lehet)", () => {
                const mirror = fullMirror(2); // seq: 10, 20
                const outcome = applied(applyPage(mirror, "c0", page("g2.1", {reset: true, items: [{...good(7, 1), _id: itemId(2)}]})));
                const item = itemOf(outcome.next, itemId(2));
                expect(item.seq).toBe(1);
                expect(item.content).toEqual(content(7));
                expect(item.confirmed).toBe(true);
                expect(itemOf(outcome.next, itemId(1)).confirmed).toBe(false);
            });

            it("a sírkő a megerősítetlen elemet a seq-étől függetlenül törli", () => {
                const mirror = applied(applyPage(fullMirror(2), "c0", page("g2.1", {reset: true}))).next;
                const outcome = applied(applyPage(mirror, "g2.1", page("g2.2", {deleted: [{_id: itemId(2), seq: 1}]})));
                expect(outcome.change.remove).toEqual([itemId(2)]);
            });

            it("a kör záró lapja kisöpri, amit a kör nem hozott újra - és az elemszám egyezik", () => {
                const mirror = fullMirror(3);
                const started = applied(applyPage(mirror, "c0", page("g2.1", {reset: true, items: [good(1, 1)]}))).next;
                const swept = applied(applyPage(started, "g2.1", done("g2.2", 2, {items: [good(3, 2)]})));
                expect([...swept.next.items.keys()].toSorted()).toEqual([itemId(1), itemId(3)]);
                expect(swept.change.remove).toEqual([itemId(2)]);
                expect(swept.next.complete).toBe(true);
                expect([...swept.next.items.values()].every((item) => item.confirmed)).toBe(true);
            });

            it("a kör sérült változata mellett a régi kör ÉP példánya megmarad (a söprés sem viszi el)", () => {
                const mirror = fullMirror(1);
                const kept = itemOf(mirror, itemId(1)).content;
                const outcome = applied(applyPage(mirror, "c0", done("g2.1", 1, {reset: true,
                    items: [{_id: itemId(1), order: 1, seq: 3, damage: "gcm"}]})));
                expect(itemOf(outcome.next, itemId(1))).toEqual({_id: itemId(1), order: 1, seq: 3, content: kept, damage: "gcm", confirmed: true});
            });

            it("reset és záró lap egyben (kis szekció): jelölés, megerősítés és söprés egy lapon", () => {
                const outcome = applied(applyPage(fullMirror(3), "c0", done("g2.1", 1, {reset: true, items: [good(2, 4)]})));
                expect([...outcome.next.items.keys()]).toEqual([itemId(2)]);
                expect(outcome.change.remove.toSorted()).toEqual([itemId(1), itemId(3)]);
            });

            it("újabb reset a kör közben: a már megerősítettek is újra megerősítetlenek", () => {
                const first = applied(applyPage(fullMirror(2), "c0", page("g2.1", {reset: true, items: [good(1, 1)]}))).next;
                const second = applied(applyPage(first, "g2.1", page("g3.1", {reset: true})));
                expect([...second.next.items.values()].map((item) => item.confirmed)).toEqual([false, false]);
                expect(second.fullResync).toBe(true);
            });

            it("üres tükör resetje nem teljes újraszinkron (a vészfék nem számolja)", () => {
                expect(applied(applyPage(emptyMirror<T>(), null, page("c1", {reset: true}))).fullResync).toBe(false);
            });
        });

        describe("azonosság: a háttér-szinkron nem villan", () => {
            it("üres delta egy kész tükrön: UGYANAZ az objektum jön vissza", () => {
                const mirror = fullMirror(2);
                const outcome = applied(applyPage(mirror, "c0", done("c0", 2)));
                expect(outcome.next).toBe(mirror);
                expect(outcome.change.put).toEqual([]);
                expect(outcome.change.remove).toEqual([]);
            });

            it("csak a kurzor lépett (egy ismeretlen elem sírköve): új tükör, de a RÉGI elem-térkép", () => {
                const mirror = fullMirror(2);
                const outcome = applied(applyPage(mirror, "c0", page("c1", {deleted: [{_id: itemId(9), seq: 99}]})));
                expect(outcome.next).not.toBe(mirror);
                expect(outcome.next.cursor).toBe("c1");
                expect(outcome.next.items).toBe(mirror.items);
            });

            it("egy kész tükör záró lapja nem járja be a teljes tükröt - a söprés csak egy körben fut", () => {
                /* A söprés feltétele tiszta gyorsítás (mirror.ts): az EREDMÉNYEN nem látszik, csak a
                   költségen - MÉRVE a Pi-n 50 000 elemnél ~25-45 ms záró laponként, az üres deltán is.
                   Ezért a teszt a bejárást figyeli; a kör közbeni eset a kontroll (ott be kell járnia). */
                const mirror = fullMirror(5);
                const walked = vi.spyOn(mirror.items, "values");
                applied(applyPage(mirror, "c0", done("c1", 6, {items: [good(9, 99)]})));
                expect(walked).not.toHaveBeenCalled();

                const inRound = applied(applyPage(mirror, "c0", page("g2.1", {reset: true}))).next;
                const walkedInRound = vi.spyOn(inRound.items, "values");
                applied(applyPage(inRound, "g2.1", done("g2.2", 0)));
                expect(walkedInRound).toHaveBeenCalled();
            });

            it("a bemenő tükör sosem változik (egy nagy, vegyes lap után sem)", () => {
                const mirror = fullMirror(5);
                const before = snapshot(mirror);
                applyPage(mirror, "c0", done("g2.1", 2, {reset: true, items: [good(1, 1), {_id: itemId(2), order: 2, seq: 2, damage: "gcm"}]}));
                applyPage(mirror, "c0", page("c1", {items: [good(3, 99)], deleted: [{_id: itemId(4), seq: 99}]}));
                expect(snapshot(mirror)).toBe(before);
            });
        });
    });
}

describeMirror("idézet", quoteCase);
describeMirror("teszt-szekció", testCase);

describe("applyChange", () => {
    it("töröl és felír, másolaton - a régi tükör érintetlen", () => {
        const item = (id: string, seq: number): MirrorItem<string> =>
            ({_id: id, order: 1, seq, content: id, damage: undefined, confirmed: true});
        const mirror: Mirror<string> = {cursor: "a", complete: true, items: ItemMap.of([item("x", 1), item("y", 2)])};
        const next = applyChange(mirror, {cursor: "b", complete: true, put: [item("z", 3)], remove: ["x"], contentChanged: ["z"], done: true});
        expect([...next.items.keys()].toSorted()).toEqual(["y", "z"]);
        expect([...mirror.items.keys()].toSorted()).toEqual(["x", "y"]);
        expect(next.cursor).toBe("b");
    });
});

describe("sameJson", () => {
    it.each([
        [{a: 1, b: [1, {c: null}]}, {b: [1, {c: null}], a: 1}, true],
        [[1, 2], [2, 1], false],
        [{a: 1}, {a: 1, b: 2}, false],
        [{a: 1, b: undefined}, {a: 1, c: undefined}, false],
        [{a: []}, {a: {}}, false],
        ["1", 1, false],
        [null, {}, false],
        [0, -0, true],
        [true, true, true],
    ])("%j ~ %j: %s", (left, right, expected) => {
        expect(sameJson(left, right)).toBe(expected);
    });
});
