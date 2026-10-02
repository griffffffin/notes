/* A SORSZÁMOZÁS ÉPSÉGÉNEK ELLENŐRZÉSE — a MEGLÉVŐ adaton.

   A RITKA sorszámozás (src/ordering.js) szabálya: minden elem sorszáma BIZTONSÁGOS
   EGÉSZ a ±2^52 határon belül, és a lista sorrendje az (order, _id) kulcs. Az
   azonosító egyedi, tehát ha minden sorszám érvényes, a kulcs SZIGORÚAN rendezi a
   listát — ez az invariáns. A hézag nem hiba (az a tartalék hely), és a régi, sűrű
   1..N sorozat sem kell már.

   KÉT KÜLÖNBÖZŐ SÚLYÚ LELET:
     - HIBÁS sorszám (hiányzó, nem szám, nem egész, határon kívüli): a rendezés
       kiszámíthatatlan, a hely-számítás rossz eredményt adhat → HIBA;
     - HOLTVERSENY (két elem ugyanazon a sorszámon): NEM hiba — a kulcs az
       azonosítóval feloldja, és a következő odaillő beszúrás újraosztással szét is
       választja őket —, de TÁJÉKOZTATÁS: a szerver a valódi szomszédok közé számol,
       tehát maga nem hoz létre ilyet. Ha mégis van, egy régi sérülés vagy egy kézi
       beavatkozás nyoma, amiről tudni érdemes.

   MIÉRT KELL EZ A SZKRIPT. Mert a szabály korábban MEGSÉRÜLHETETT (a sűrű
   sorszámozásnál a megkettőzött létrehozás ütközést és hézagot hagyott, mérve
   2026-08-21), és mert a ritka sorszámozásra átállás (scripts/spread-ordering.js)
   előtt és után is tudni kell, ép-e az adat.

   Ez a szkript CSAK OLVAS. Nem javít semmit: egy néma automatikus beavatkozás pont az,
   amit ez a projekt kerül.

   Futtatás:  node --env-file=.env scripts/check-ordering.js
   Kilépési kód: 0 = minden szekció ép, 1 = van sérülés (vagy hiba). */

/* Az env-et a Node tölti a `--env-file`-lal (l. a Futtatás-sort és src/app.js
   indoklását); korábban itt `dotenv` állt. A TESZT (check-ordering.test.js) csak a
   tiszta `problemsFor`-t importálja, DB nélkül — annak nem kell env-fájl. */
const mongoose = require("mongoose");
const {discoverSections} = require("./exportSections");
const {isValidOrder} = require("../src/ordering");

/* Egy felhasználó egy szekción belüli elemei ({_id, order}). A két lelet külön, mert a
   súlyuk más (l. fent): a HIBÁS sorszámú elemek azonosítói, és a HOLTVERSENYBEN álló
   (érvényes) sorszámok. A sorrend nem számít — a find() sorrendje nem garantált. */
function problemsFor(items) {
    const invalid = items.filter((item) => !isValidOrder(item.order)).map((item) => String(item._id));
    const seen = new Map();
    for (const item of items) {
        if (isValidOrder(item.order)) seen.set(item.order, (seen.get(item.order) ?? 0) + 1);
    }
    const ties = [...seen].filter(([, count]) => count > 1).map(([order]) => order).sort((a, b) => a - b);
    return {invalid, ties};
}

async function main() {
    /* A szekciókat a MODELLEK mondják meg, nincs kézi lista — ugyanaz a felderítés,
       amit a napi export használ. A `errors` a nyilatkozat nélküli modelleké: azokat
       kiírjuk és a végén bukunk, de a nyilatkozó szekciókat attól még megnézzük
       (a hangos hiba ne vigye magával a működő ellenőrzést). */
    const {sections, errors} = discoverSections();
    for (const error of errors) console.error(error);
    await mongoose.connect(process.env.DATABASE);

    let broken = 0;
    for (const section of sections) {
        // Csak a mezők kellenek, amiből a szabály áll — a tartalom nem tartozik ránk.
        const items = await section.model.find({}, {user: 1, order: 1}).lean();
        const byUser = new Map();
        for (const item of items) {
            const key = String(item.user);
            if (!byUser.has(key)) byUser.set(key, []);
            byUser.get(key).push(item);
        }

        for (const [user, userItems] of byUser) {
            const {invalid, ties} = problemsFor(userItems);
            if (invalid.length > 0) {
                broken++;
                console.error(`${section.name}: a(z) ${user} felhasználónál HIBÁS sorszám ${invalid.length} ` +
                    `elemen (${userItems.length} elemből): ${invalid.slice(0, 10).join(", ")}` +
                    (invalid.length > 10 ? ", …" : ""));
            }
            if (ties.length > 0) {
                console.log(`${section.name}: a(z) ${user} felhasználónál HOLTVERSENY ${ties.length} sorszámon ` +
                    "(nem hiba — az azonosító dönt —, de a szerver maga nem hoz létre ilyet).");
            }
        }
        console.log(`${section.name}: ${items.length} elem, ${byUser.size} felhasználó — megnézve`);
    }

    await mongoose.disconnect();
    if (errors.length > 0) {
        console.error("\nVolt nyilatkozat nélküli modell — azt a szekciót NEM néztem meg.");
        process.exit(1);
    }
    if (broken > 0) {
        console.error(`\n${broken} sérült lista. A javítás EMBERI döntés — a szkript szándékosan nem nyúl hozzá.`);
        process.exit(1);
    }
    console.log("\nMinden lista sorszámozása ép: minden sorszám érvényes, a sorrend (order, _id) szerint szigorú.");
}

/* A tiszta szabály KÜLÖN is kimondva — a tesztje adatbázis nélkül futtatható,
   és az `require.main` vizsgálat miatt a szkript importáláskor nem indul el. */
module.exports = {problemsFor};

if (require.main === module) main().catch(async (error) => {
    console.error("A sorszám-ellenőrzés elhasalt:", error);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(1);
});
