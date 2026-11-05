/* A SZEKCIÓ-LEÍRÓ - amit a szinkron magja és a helyi tár egy szekcióról tud (E2EE.md 6.6 F3b).

   A mag és a tár SZEKCIÓ-FÜGGETLEN: nem tudja, hogy idézetet, to-dót vagy filmet tárol. Amit
   egy szekcióról tudnia kell, az ebben a leíróban áll, és a hívó adja át. A tesztjeik ezért KÉT
   szekcióval futnak (az idézettel és egy más alakú teszt-szekcióval, src/test/sectionFixtures.ts),
   hogy egy rejtett, csak az idézetre szabott feltevés ne csúszhasson be.

   Ami NINCS benne (még): a szinkron végpontja. Azt a szinkron-motor használja majd (F3b-3), és ott
   kerül a leíróba - ma nem volna hívója. */

import type {Validator} from "../types/api";

export type SectionDescriptor<T> = {
    /* A szekció BELSŐ neve. Két helyen is ez a kulcs: a tartalom-boríték AAD-jének első tagja
       (`${name}|${_id}`, e2ee/content.ts) és a helyi tárban a szekció azonosítója. Stabil címke:
       ha változna, a szerveren lévő minden boríték olvashatatlanná válna (a GCM-címke bukik) - ezért
       köti arany boríték (Quotes/quoteContent.test.ts) és szerződés-teszt
       (backend/src/frontendContract.test.js). */
    readonly name: string;
    /* A visszafejtett tartalom sémája. A tartalmat mi titkosítjuk, de a visszafejtett JSON egy
       régebbi app-verzióból is jöhet: a határon séma szűr, nem hit (CLAUDE.md). */
    readonly content: Validator<T>;
};
