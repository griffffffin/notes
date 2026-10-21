const mongoose = require("mongoose");
const Schema = mongoose.Schema;
const {publicJsonTransform} = require("../publicJson");
const {isValidOrder} = require("../ordering");
const {isValidSeq} = require("../seq");

/* Az idézetek külön collectionben élnek, nem a to-dók közé keverve (a projekt
   adatmodell-elve: szekciónként külön tábla).

   VÉGPONTOK KÖZÖTTI TITKOSÍTÁS (E2EE). A tartalmi mezők — az idézet szövege, a
   szerző, a betűméret és a létrehozás ideje — MÁR NEM nyílt oszlopok: a kliens egy
   AES-256-GCM borítékba (frontend/src/e2ee/content.ts) sorosítja őket, és az a
   `ciphertext` mező érkezik. A szerver a nyílt szöveget SOHA nem látja (E2EE.md 3–4.
   szakasz). Nyílt marad, ami a szervernek funkcionálisan kell: a tulajdonos (`user`),
   a sorrend (`order`) és a változás-jel (`seq`). A `createdAt` a BLOBBA költözött (a kliens
   állítja), az `updatedAt` pedig megszűnt (E2EE.md 6.3/D7) — időbélyege tehát az idézetnek
   nincs a szerveren. */
const quoteSchema = new Schema({
    /* A tulajdonos azonosítója SZÖVEGKÉNT, nem ObjectId-ref-ként — ugyanabból az
       okból, mint a to-dónál: a tulajdonos-ellenőrzés a tokenből jövő szöveggel
       hasonlítja össze, és ObjectId-vé alakítva a típuseltérés MINDIG hamis
       egyezést adna, azaz mindenki 403-at kapna a sajátjára. (Részletesen a
       todos.js-ben.) */
    user: {
        type: String,
        required: true
    },
    /* A TITKOSÍTOTT TARTALMI BORÍTÉK — az idézet szövege, a szerző, a betűméret és a
       createdAt egyetlen AES-256-GCM borítékba sorosítva (formátum: "e2ee1", az IV
       benne; l. frontend/src/e2ee/aead.ts). A szerver ezt a szöveget csak TÁROLJA és
       VISSZAADJA, sosem értelmezi. Kötelező: tartalom nélkül az idézet értelmetlen.
       A boríték a HELYÉHEZ van kötve (AAD = section|_id), tehát a szerver két
       elem borítékát nem cserélheti ki (swap-támadás) — a GCM-decrypt a kliensen dob. */
    ciphertext: {
        type: String,
        required: true
    },
    // A RITKA sorszám, mint a to-dónál (models/todos.js): biztonságos egész a határon belül.
    order: {
        type: Number,
        required: true,
        validate: {validator: isValidOrder, message: "Érvénytelen sorszám."}
    },
    // A VÁLTOZÁS-JEL — a jelentése és az indoklása a todos.js-ben (ugyanaz a mező, ugyanaz a szabály).
    seq: {
        type: Number,
        required: true,
        validate: {validator: isValidSeq, message: "Érvénytelen változás-jel."}
    }
});

/* Index — a {user, order} a lista szűrését ÉS a hely kiszámítását szolgálja ki
   (a szomszéd keresése korlátos sorszám-ablakban, l. ordering.js). A korábbi
   {user, author} index MEGSZŰNT: a
   szerző a titkosított blobba került, szerver-oldali szerző-szűrés/-autocomplete
   nincs többé (F3 hozza vissza kliens-oldalon). A tervezett elemszámnál (akár
   ~10 000) az order-index nélkül minden oldalbetöltés a teljes collection
   átfésülése lenne. A {user, seq} a szinkron seq-ablakait szolgálja ki (l. todos.js). */
quoteSchema.index({user: 1, order: 1});
quoteSchema.index({user: 1, seq: 1});

/* A HÁLÓZATRA SZÁNT MEZŐK whitelistje (l. publicJson.js). A `user`, a `__v` és a `seq`
   SZÁNDÉKOSAN kimaradnak: a frontend (a mai lista-nézet) nem használja őket, és nem is
   tartoznak a kliensre. A lista- és a szerkesztő-végpont innen kapja a szűkítést; a párja
   a frontend quoteSchema-ja (types/api.ts). A titkosított `ciphertext` viszont KIMEGY —
   azt fejti vissza a kliens a mesterkulccsal. */
quoteSchema.set("toJSON", publicJsonTransform(["_id", "ciphertext", "order"]));

const Quotes = mongoose.model("Quotes", quoteSchema);

// Nyilatkozat a napi exportnak — a fájlnév-előtag jelentése a todos.js-ben.
Quotes.exportName = "quotes";

// Fiókonkénti elem-kvóta — az indoklás és a nagyságrend a todos.js-ben. Az
// idézetek accumuláló szöveges tartalom, ezért a to-dóéval azonos, nagyvonalú
// keret; ha egy szekció töredék marad (pl. zene), az kisebbet deklarál.
Quotes.itemQuota = 500000;

module.exports = Quotes;
