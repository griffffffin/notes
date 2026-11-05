/* AZ IDÉZET-SZEKCIÓ LEÍRÓJA - a szinkron magjának és a helyi tárnak (sync/section.ts), és az
   idézet-tartalom titkosításának (quoteContent.ts). EGY forrás az AAD-címkének: ha a két hely
   külön konstanst tartana, egy átnevezés csak az egyiket vinné magával, és a tükörbe írt
   tartalom nem egyezne a szerkesztő borítékaival. */

import type {SectionDescriptor} from "../../sync/section";
import {quoteContentSchema, type QuoteContent} from "../../types/api";

/* A `name` NEM az endpoint és NEM a navigációs út (azok külön fogalmak, l. endpoints.ts), csak
   véletlenül egyforma a szöveg. A szerveren lévő minden idézet-boríték ezzel a címkével készült
   (AAD = `quotes|<_id>`), és a mentés-visszafejtő a mentésfájl nevéből (Quotes.exportName)
   ugyanezt rakja össze: a kettő egyezését a backend/src/frontendContract.test.js köti. */
export const quoteSection: SectionDescriptor<QuoteContent> = {
    name: "quotes",
    content: quoteContentSchema,
};
