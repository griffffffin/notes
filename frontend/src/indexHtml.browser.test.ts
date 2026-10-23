import {describe, expect, it} from "vitest";
import indexHtml from "../index.html?raw";

/* AZ INDEX.HTML BÖNGÉSZŐ-SZINTŰ KAPCSOLÓI — valódi Chromiumban (vitest.config.js, `chromium`
   projekt).

   Az index.html <html> elemén álló három attribútum (spellcheck, translate,
   writingsuggestions) azért van ott, hogy ÖRÖKLŐDJÖN: a lap minden mezőjére érvényes legyen,
   mezőnkénti felsorolás nélkül. Hogy tényleg öröklődik-e, azt a böngészőmotor dönti el, nem a
   jsdom, ezért fut ez a teszt Chromiumban. A mező tényleges, örökölt állapotát a böngésző a
   mező DOM-tulajdonságain mutatja meg (`spellcheck`, `translate`, `writingSuggestions`). */

const page = new DOMParser().parseFromString(indexHtml, "text/html");
const ROOT_SWITCHES = ["spellcheck", "translate", "writingsuggestions"] as const;

const effectiveState = (field: HTMLElement) => ({
    spellcheck: field.spellcheck,
    translate: field.translate,
    writingSuggestions: field.writingSuggestions,
});

describe("index.html — a böngésző saját szolgáltatásai az egész appra ki vannak kapcsolva", () => {
    it("a fordítás felajánlását a <head> notranslate-metája tiltja", () => {
        expect(page.head.querySelector('meta[name="google"]')?.getAttribute("content")).toBe("notranslate");
    });

    it("a <html> kapcsolói egy valódi böngészőben a lap mezőire is érvényesek", () => {
        const root = document.documentElement;
        const saved = ROOT_SWITCHES.map((name) => [name, root.getAttribute(name)] as const);
        const field = document.createElement("textarea");
        document.body.append(field);
        try {
            /* KONTROLL: a kapcsolók nélkül a Chromium alapja a bekapcsolt állapot. Enélkül a lenti
               állítás akkor is átmenne, ha az öröklés nem működne. */
            for (const name of ROOT_SWITCHES) root.removeAttribute(name);
            expect(effectiveState(field)).toEqual({spellcheck: true, translate: true, writingSuggestions: "true"});

            for (const name of ROOT_SWITCHES) {
                const value = page.documentElement.getAttribute(name);
                if (value === null) throw new Error(`Az index.html <html> eleméről hiányzik: ${name}`);
                root.setAttribute(name, value);
            }
            expect(effectiveState(field)).toEqual({spellcheck: false, translate: false, writingSuggestions: "false"});
        } finally {
            field.remove();
            for (const [name, value] of saved) {
                if (value === null) root.removeAttribute(name);
                else root.setAttribute(name, value);
            }
        }
    });
});
