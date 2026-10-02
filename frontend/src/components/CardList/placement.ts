import type {Id} from "../../types/api";

/* A KÉRT HELY a szerver felé — a két szomszéd azonosítója, vagy null.

   A sorszámot a kliens NEM küldi: a ritka (hézagos) sorszámot a szerver számolja, a
   felhasználónkénti zár alatt (backend/src/ordering.js). A kliens azt mondja meg, HOVA
   akarja tenni az elemet: „közvetlenül X után" (`after`), „közvetlenül Y előtt"
   (`before`). Ha a nézete közben elavult (egy másik eszközön átrendeztek), a szerver a
   valódi szomszédokat keresi meg — a szándék akkor is teljesül, holtverseny nélkül.

   A felületen látható sorszám (a szerkesztő léptetője) ezért SZÁRMAZTATOTT: a rendezett
   listában elfoglalt hely, 1-től. A tárolt érték rendezési kulcs, nem pozíció — a kliens
   nem is kapja meg a szerkesztőhöz. */
export type Placement = {after: Id | null; before: Id | null};

/**
 * A HÚZÁS helye: CSAK a célkártya — lefelé húzva UTÁNA, felfelé ELÉ kerül az elem.
 *
 * Ez a dnd-kit `arrayMove` jelentése: az elem a célkártya indexére ugrik, tehát lefelé
 * mozgatva a célkártya mögé, felfelé elé. A MÁSIK szomszédot szándékosan nem küldjük:
 * egy szűrt vagy találati nézetben a lista részhalmaz, a kliens a globális szomszédot nem
 * ismeri — a célkártya viszont mindkét nézetben ugyanazt jelenti, és a szerver a GLOBÁLIS
 * helyét keresi meg. (Korábban ugyanígy a célkártya sorszáma ment, nem az index.)
 *
 * @param from      a húzott kártya indexe a (nézet) listában
 * @param to        a célkártya indexe ugyanott — különböznie kell a `from`-tól
 * @param targetId  a célkártya azonosítója
 */
export const dropPlacement = (from: number, to: number, targetId: Id): Placement =>
    from < to ? {after: targetId, before: null} : {after: null, before: targetId};

/**
 * A SZERKESZTŐ LÉPTETŐJÉNEK helye: a `position` (1-től) a mozgatott elem NÉLKÜLI
 * listában értendő, és mindkét szomszédot küldjük — a szerkesztő a teljes listát ismeri.
 *
 * A határon kívüli pozíció a lista szélére esik: egy elavult (közben rövidült) listánál
 * se küldjünk értelmetlen kérést.
 *
 * @param ids       a rendezett azonosító-lista (/to-dos/order, /quotes/order)
 * @param position  a léptető értéke, 1-től
 * @param itemId    a szerkesztett elem — létrehozásnál null (még nincs a listában)
 */
export function placementAt(ids: readonly Id[], position: number, itemId: Id | null): Placement {
    const others = itemId === null ? ids : ids.filter((id) => id !== itemId);
    const index = Math.min(Math.max(position - 1, 0), others.length);
    return {after: others[index - 1] ?? null, before: others[index] ?? null};
}

/** A látható pozíció: a helye a rendezett listában, 1-től — vagy null, ha nincs benne. */
export function positionOf(ids: readonly Id[], itemId: Id): number | null {
    const index = ids.indexOf(itemId);
    return index === -1 ? null : index + 1;
}
