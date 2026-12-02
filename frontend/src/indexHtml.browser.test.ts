import {describe, expect, it} from "vitest";
import indexHtml from "../index.html?raw";

/* AZ INDEX.HTML BÖNGÉSZŐ-SZINTŰ KAPCSOLÓI - valódi böngészőkben (vitest.config.js, `browser`
   projekt).

   Az index.html <html> elemén álló három attribútum (spellcheck, translate,
   writingsuggestions) azért van ott, hogy ÖRÖKLŐDJÖN: a lap minden mezőjére érvényes legyen,
   mezőnkénti felsorolás nélkül. Hogy tényleg öröklődik-e, azt a böngészőmotor dönti el, nem a
   jsdom, ezért fut ez a teszt valódi böngészőkben. A mező tényleges, örökölt állapotát a böngésző
   a mező DOM-tulajdonságain mutatja meg (`spellcheck`, `translate`, `writingSuggestions`).

   AZ ÍRÁSSEGÉD NEM MINDEN MOTORBAN LÉTEZIK. MÉRVE (2026-11-26, 2026-12-01): a Firefox 157-ben és a
   Playwright Linuxos WebKitjében (27.2) nincs ilyen funkció, tehát `writingSuggestions` tulajdonság
   sincs - ott nincs mit kikapcsolni, és az attribútum ártalmatlan. Ahol a böngésző ismeri
   (Chromium), ott az öröklését is állítjuk. */

const page = new DOMParser().parseFromString(indexHtml, "text/html");
const ROOT_SWITCHES = ["spellcheck", "translate", "writingsuggestions"] as const;

const knowsWritingSuggestions = "writingSuggestions" in HTMLElement.prototype;

const effectiveState = (field: HTMLElement) => ({
    spellcheck: field.spellcheck,
    translate: field.translate,
    ...(knowsWritingSuggestions ? {writingSuggestions: field.writingSuggestions} : {}),
});
/* Mindhárom kapcsoló be- vagy kikapcsolva - az írássegédé csak ott, ahol a böngésző ismeri. */
const allSwitches = (on: boolean) => ({
    spellcheck: on,
    translate: on,
    ...(knowsWritingSuggestions ? {writingSuggestions: String(on)} : {}),
});

describe("index.html - a böngésző saját szolgáltatásai az egész appra ki vannak kapcsolva", () => {
    it("a fordítás felajánlását a <head> notranslate-metája tiltja", () => {
        expect(page.head.querySelector('meta[name="google"]')?.getAttribute("content")).toBe("notranslate");
    });

    it("a <html> kapcsolói egy valódi böngészőben a lap mezőire is érvényesek", () => {
        const root = document.documentElement;
        const saved = ROOT_SWITCHES.map((name) => [name, root.getAttribute(name)] as const);
        const field = document.createElement("textarea");
        document.body.append(field);
        try {
            /* KONTROLL: a kapcsolók nélkül a böngésző alapja a bekapcsolt állapot. Enélkül a lenti
               állítás akkor is átmenne, ha az öröklés nem működne. */
            for (const name of ROOT_SWITCHES) root.removeAttribute(name);
            expect(effectiveState(field)).toEqual(allSwitches(true));

            for (const name of ROOT_SWITCHES) {
                const value = page.documentElement.getAttribute(name);
                if (value === null) throw new Error(`Az index.html <html> eleméről hiányzik: ${name}`);
                root.setAttribute(name, value);
            }
            expect(effectiveState(field)).toEqual(allSwitches(false));
        } finally {
            field.remove();
            for (const [name, value] of saved) {
                if (value === null) root.removeAttribute(name);
                else root.setAttribute(name, value);
            }
        }
    });
});
