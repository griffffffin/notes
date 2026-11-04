import {expect, it} from "vitest";
import {withSession} from "./sessionRequest";

/* A KÖZÖS KÉRÉS-BEÁLLÍTÁS két tulajdonsága. Mindkettő elromlása NÉMA volna: semmi nem hibázik,
   csak a kérések viselkednek másképp.

   Az ÉRTÉKET (15 s) szándékosan nem rögzítjük - az hangolási kérdés. Azt kérjük számon, ami
   nélkül a beállítás értelmét veszti. */

it("az időkorlát VÉGES: egy néma szerver mellett sem függ örökké a kérés", () => {
    /* Az axiosnál a 0 azt jelenti, hogy NINCS időkorlát - egy ilyen „egyszerűsítés” után a
       betöltő-jelzők a végtelenségig pöröghetnének, hibaüzenet nélkül. */
    expect(withSession.timeout).toBeGreaterThan(0);
    expect(Number.isFinite(withSession.timeout)).toBe(true);
});

it("minden hitelesített kérés viszi a sütit", () => {
    /* Nélküle fejlesztés közben (Vite az 5173-on, API a 3001-en: két origin) minden kérés
       hitelesítetlenül menne el, és 401-et kapna - miközben a süti ott van a böngészőben. */
    expect(withSession.withCredentials).toBe(true);
});
