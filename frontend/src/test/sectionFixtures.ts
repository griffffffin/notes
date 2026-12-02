/* KÉT SZEKCIÓ A SZINKRON TESZTJEIHEZ - az idézet, és egy szándékosan MÁS ALAKÚ teszt-szekció.

   A szinkron magja és a tár szekció-független (sync/section.ts). Ha a tesztjeik csak idézettel
   futnának, egy rejtett, idézetre szabott feltevés (lapos objektum, szöveges mezők, egy opcionális
   kulcs) zölden átcsúszhatna - és a to-do E2EE-je (E2EE.md 9.) vagy egy új szekció futna bele. A
   teszt-szekció tartalma ezért beágyazott objektum, tömb, logikai érték és null - a JSON minden
   alakja, amit a mag összevet (sameJson) és a tár eltárol.

   A tartalmak a szekció sémáján átmennek (ezt a tár szerződés-tesztje külön is állítja): a
   fixtúra így nem bizonyíthat olyat, amit a valódi adat nem tudna. */

import * as v from "valibot";
import {quoteSection} from "../components/Quotes/quoteSection";
import type {SectionDescriptor} from "../sync/section";
import type {QuoteContent} from "../types/api";

const testContentSchema = v.object({
    title: v.string(),
    tags: v.array(v.string()),
    pinned: v.boolean(),
    meta: v.object({level: v.number(), note: v.nullable(v.string())}),
});
type TestContent = v.InferOutput<typeof testContentSchema>;

const testSection: SectionDescriptor<TestContent> = {name: "contract-test", content: testContentSchema};

/* Egy szekció a tesztekhez: a leírója, egy n-edik, a többitől különböző, érvényes tartalom, és
   UGYANAZ a tartalom más kulcs-sorrenddel (egy régebbi app-verzió így is sorosíthatott - a mag
   ettől nem tekintheti változásnak, l. sync/mirror.ts sameJson). A `big` egy NAGY, érvényes
   tartalom (több mint 64 000 karakter): a lemezes tár az ilyet saját rekordban tartja. */
export type SectionCase<T> = {
    readonly section: SectionDescriptor<T>;
    readonly content: (n: number) => T;
    readonly reordered: (n: number) => T;
    readonly big: (n: number) => T;
};

/* Egy nagy, n-től függő szöveg: a nagy elem határa fölött (sync/indexedDbStore.ts), ékezettel. */
const bigText = (n: number): string => `${n}. nagy elem - ` + "árvíztűrő tükörfúrógép ".repeat(3000);

export const quoteCase: SectionCase<QuoteContent> = {
    section: quoteSection,
    content: (n) => {
        const base = {quote: `Az **${n}.** idézet,\nékezettel és sortöréssel.`, fontSize: 100 + (n % 101),
            createdAt: new Date(Date.UTC(2026, 0, 1) + n * 60_000).toISOString()};
        // Minden harmadik névtelen: a szerző HIÁNYZÓ kulcs, nem `undefined` érték (mint a valódi adatban).
        return n % 3 === 0 ? base : {...base, author: `Szerző ${n}`};
    },
    reordered: (n) => {
        const {quote, author, fontSize, createdAt} = quoteCase.content(n);
        return author === undefined ? {createdAt, fontSize, quote} : {createdAt, author, fontSize, quote};
    },
    big: (n) => ({...quoteCase.content(n), quote: bigText(n)}),
};

export const testCase: SectionCase<TestContent> = {
    section: testSection,
    content: (n) => ({
        title: `Bejegyzés ${n}`,
        tags: n % 2 === 0 ? ["páros", `t${n}`] : [],
        pinned: n % 5 === 0,
        meta: {level: n % 7, note: n % 4 === 0 ? null : `megjegyzés ${n}`},
    }),
    reordered: (n) => {
        const {title, tags, pinned, meta} = testCase.content(n);
        return {meta: {note: meta.note, level: meta.level}, pinned, tags, title};
    },
    big: (n) => ({...testCase.content(n), tags: [bigText(n)]}),
};

/* Szerver-szerű azonosító (24 hexa-jegy, mint egy ObjectId szöveg-alakja). */
export const itemId = (n: number): string => n.toString(16).padStart(24, "0");
