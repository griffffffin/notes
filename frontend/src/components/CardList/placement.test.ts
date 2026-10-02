import {describe, expect, it} from "vitest";
import {dropPlacement, placementAt, positionOf} from "./placement";

/* A KLIENS FELE az áthelyezésnek: mit kér a húzás és a léptető. A szerver fele (hova
   kerül ebből az elem) a backend tesztjeiben él (backend/src/ordering.test.js,
   controllers/placement.test.js) — a kettő ugyanazt a szándékot mondja ki:
   „közvetlenül X után" / „közvetlenül Y előtt". */

describe("a húzás helye: csak a célkártya", () => {
    it("LEFELÉ húzva a célkártya UTÁN", () => {
        expect(dropPlacement(0, 2, "c")).toEqual({after: "c", before: null});
    });

    it("FELFELÉ húzva a célkártya ELÉ", () => {
        expect(dropPlacement(2, 0, "a")).toEqual({after: null, before: "a"});
    });

    it("a szomszédos kártyára is: lefelé mögé, felfelé elé", () => {
        expect(dropPlacement(1, 2, "c")).toEqual({after: "c", before: null});
        expect(dropPlacement(2, 1, "b")).toEqual({after: null, before: "b"});
    });

    it("SZŰRT nézetben is csak a célkártya megy — a globális szomszédot a szerver keresi", () => {
        /* A szűrt lista indexei a részhalmazé; a kérés ettől függetlenül ugyanaz: a
           célkártya azonosítója és az irány. Nincs benne a nézet másik szomszédja, ami
           globálisan nem is szomszéd. */
        expect(dropPlacement(2, 1, "b")).toEqual({after: null, before: "b"});
    });
});

describe("a léptető helye: mindkét szomszéd, a mozgatott elem nélkül", () => {
    const ids = ["a", "b", "c"];

    it("LÉTREHOZÁS: az 1. hely a lista eleje", () => {
        expect(placementAt(ids, 1, null)).toEqual({after: null, before: "a"});
    });

    it("LÉTREHOZÁS: középen a két szomszéd közé", () => {
        expect(placementAt(ids, 2, null)).toEqual({after: "a", before: "b"});
    });

    it("LÉTREHOZÁS: az N+1. hely a lista vége", () => {
        expect(placementAt(ids, 4, null)).toEqual({after: "c", before: null});
    });

    it("LÉTREHOZÁS üres listába: nincs szomszéd", () => {
        expect(placementAt([], 1, null)).toEqual({after: null, before: null});
    });

    it("MÓDOSÍTÁS: a pozíció a saját helye NÉLKÜLI listában értendő — felfelé", () => {
        // A c-t az 1. helyre: a és b elé.
        expect(placementAt(ids, 1, "c")).toEqual({after: null, before: "a"});
    });

    it("MÓDOSÍTÁS: lefelé, a lista végére", () => {
        // Az a-t a 3. (utolsó) helyre: a nélkül [b, c], tehát c után.
        expect(placementAt(ids, 3, "a")).toEqual({after: "c", before: null});
    });

    it("MÓDOSÍTÁS: a jelenlegi pozíció a jelenlegi szomszédokat adja", () => {
        expect(placementAt(ids, 2, "b")).toEqual({after: "a", before: "c"});
    });

    it("a határon kívüli pozíció a lista szélére esik (elavult, közben rövidült lista)", () => {
        expect(placementAt(ids, 9, null)).toEqual({after: "c", before: null});
        expect(placementAt(ids, 0, null)).toEqual({after: null, before: "a"});
    });
});

describe("a látható pozíció: a hely a rendezett listában, 1-től", () => {
    it("megtalálja", () => {
        expect(positionOf(["a", "b", "c"], "c")).toBe(3);
        expect(positionOf(["a", "b", "c"], "a")).toBe(1);
    });

    it("a listában nem szereplő elemre null — nem egy kitalált szám", () => {
        expect(positionOf(["a", "b"], "x")).toBeNull();
    });
});
