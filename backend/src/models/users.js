const mongoose = require("mongoose");
const Schema = mongoose.Schema;

const Users = mongoose.model("Users", new Schema({
    name: {
        type: String,
        required: true,
        unique: true
    },
    password: {
        type: String,
        required: true
    },
    /* MUNKAMENET-VISSZAVONÁS. A kiadott JWT ezt a számot is magával viszi (token.js),
       és az auth middleware minden kérésnél összeveti a tárolttal. Kijelentkezéskor
       eggyel nő (controllers/Users/logout.js), amitől MINDEN korábban kiadott token
       azonnal érvénytelenné válik — minden eszközön, egyszerre.

       Miért fér bele: az auth MÁR MA IS kiolvassa a felhasználót minden védett
       kérésnél (a törölt fiók miatt), tehát az összevetés nem jelent új
       adatbázis-fordulót — csak egy mezővel többet olvas ugyanabból a sorból.

       A `default: 0` a MEGLÉVŐ fiókok miatt lényeges, és MÉRVE van (2026-08-24,
       élő FerretDB-n): a mező nélkül tárolt régi dokumentumokra a `findById` is
       0-t ad, nem `undefined`-ot, az `$inc` pedig a hiányzó mezőt létrehozza.
       A bevezetés tehát senkit nem zár ki az adatbázis miatt. A náluk MÁR KIADOTT
       tokenekben viszont nincs `ver` mező, és azokat az auth szándékosan
       elutasítja: az élesítés egyszeri, globális kiléptetéssel jár. */
    tokenVersion: {
        type: Number,
        default: 0,
        required: true
    },
    /* A SZEKCIÓNKÉNTI VÁLTOZÁS-SZÁMLÁLÓ (l. changes.js): minden elem-írás —
       létrehozás, módosítás, átsorolás, TÖRLÉS — lépteti a saját szekciójáét. A kulcs
       a szekció neve (Model.exportName: "to-dos", "quotes"). A napi mentés ebből
       dönti el, változott-e egy szekció a legutóbbi mentése óta
       (scripts/daily-export.js).

       MAP, nem szekciónként felsorolt almezők. Egy kézi mezőlista egy új szekciónál
       elfelejthető volna — és akkor nem hiba keletkezne, hanem a `strict` séma a fel
       nem sorolt kulcs `$inc`-jét NÉMÁN eldobná: a számláló nem mozdulna, és az új
       szekció mentése elmaradna. A Map bármely kulcsot számként fogad.

       Nem `required`, és alapértéke sincs: a mező nélkül született (régebbi) fiók
       számlálói 0-nak számítanak (a mentés így olvassa), az első `$inc` pedig
       létrehozza őket. */
    changes: {
        type: Map,
        of: Number
    },
    /* A TÖRLÉS SZÁNDÉK-NAPLÓJA (l. src/deletions.js, changes.js). Egy törlés két írás — az
       elem törlése és a sírkő —, tranzakció pedig nincs (MÉRVE: a FerretDB v2.7 a
       `commitTransaction`-t sem ismeri). Ezért a törlés a seq-foglalással EGY atomi írásban
       feljegyzi ide, hogy „ez az elem törlés alatt áll" (kulcs: `<szekció>:<azonosító>`), és a
       sikeres végén kiveszi. Ha félbeszakad, a bejegyzés itt marad, és a felhasználó következő,
       zár alatti művelete ugyanabban a szekcióban befejezi. Normál esetben ÜRES.

       MAP, mint a `changes`: a kulcs adatból jön; nem `required`, alapértéke sincs. */
    pendingDeletes: {
        type: Map,
        of: Boolean
    },
    /* A SÍRKŐ-PADLÓ szekciónként (l. src/deletions.js): a legnagyobb seq, ameddig a régi
       sírkövek már törölve lehetnek — a sírkövek száma fiókonként és szekciónként korlátos.
       Az ennél régebbi kurzorú eszköz a szinkronban teljes újraszinkront kap, mert a közben
       törölt elemekről már nem biztos, hogy van sírkő. A mező nélküli fiók padlója 0. */
    syncFloors: {
        type: Map,
        of: Number
    },
    /* A SZINKRON GENERÁCIÓJA szekciónként (l. src/syncGeneration.js): 16 véletlen bájt
       base64url-ben, ami egy adatbázis-visszaállítás után forog — az eltérő generációjú kliens-
       kurzor teljes újraszinkront kap. Lustán születik, az első szinkronnál. */
    syncGenerations: {
        type: Map,
        of: String
    },
    /* A PISZKOZAT-TITKOSÍTÁS KULCSA — 32 véletlen bájt base64-ben. A miértje (mit
       véd, mit nem, és miért lustán születik) a draftKey.js élén.

       NEM `required`, és ez szándékos: a mező LUSTÁN keletkezik, az első
       kulcs-kérésnél (POST /drafts/key). Kötelezővé téve a már létező fiókok
       minden mentése elszállna — beleértve a bejelentkezéskori jelszó-
       áthashelést is (controllers/Users/login.js) —, vagyis egy tárolási
       részlet döntené el, be tud-e lépni valaki.

       A `select: false` SZÁNDÉKOSAN NINCS rajta. Csábító volna (a kulcs titok),
       de itt épp ellenkezőleg működne: a kulcsot a saját végpontja ADJA KI a
       tulajdonosának, tehát minden olvasáshoz külön `+draftKey`-t kellene kérni —
       egy elfelejtett `+` pedig nem hibázna, csak `undefined`-ot adna, amiből a
       kódunk azt hinné, "még nincs kulcs", és GENERÁLNA egy újat. Az pedig
       felülírná a régit, és minden addigi piszkozat olvashatatlanná válna, némán.
       A kifelé menő adatot ezért nem a séma szűri, hanem a válaszok whitelistje
       (l. controllers/Drafts/key.js). */
    draftKey: {
        type: String
    },
    /* AZ ESZKÖZ-TITKOK (l. src/deviceSecrets.js): a helyi, titkosított gyorsítótár kulcsának
       szerver-oldali fele, eszközönként egy (E2EE.md 6.5 O6). A kulcs a kliens eszköz-azonosítója,
       az érték a titok BORSOZVA (e2ee/pepper.js), a lejárati NAP, és hogy az eszköz VISSZATÉRŐ-e (legalább két
       nappal az első napja után is hívott — a plafon előbb az egynaposakat szorítja ki).

       A FELHASZNÁLÓ-DOKUMENTUMON él, nem külön gyűjteményben: a kijelentkezés UGYANABBAN az atomi
       írásban törli mindet, amelyikben a tokenVersion-t növeli (controllers/Users/logout.js).
       Két gyűjteményhez két írás kellene, tranzakció pedig nincs (MÉRVE) — egy közbeeső összeomlás
       titkot hagyhatna életben egy „mindenhonnan" kijelentkezett fiókon.

       MAP, mint a `changes`: a kulcs adatból jön. Nem `required`, alapértéke sincs: lustán
       születik, az első eszköz-titok-kérésnél.

       A belső mezőkön SZÁNDÉKOSAN nincs `required`: a Mongoose az `updateOne`-nál nem futtat
       validátort, tehát az védelmet csak ígérne. A fél-bejegyzés (titok nélküli lejárat) ellen a
       deviceSecrets.js feltételes írásai védenek, teszttel. Az `_id: false` azért kell, mert a
       Mongoose különben minden bejegyzésnek saját azonosítót gyártana. */
    deviceSecrets: {
        type: Map,
        of: new Schema({
            secret: {type: String},
            expiresDay: {type: Number},
            returning: {type: Boolean},
        }, {_id: false}),
    },
    /* AZ E2EE-BEIRATKOZÁS mezői — a végpontok közötti titkosítás kulcs-hierarchiája
       (l. frontend e2ee/masterKey.ts, backend e2ee/enrollment.js). A `wrappedMk` a
       jelszóból származtatott kulccsal becsomagolt mesterkulcs, a szerveren még egyszer
       BORSOZVA (e2ee/pepper.js); a `kdfSalt` és a `kdf` a kliens KDF-jének sója és
       paraméterei, hogy feloldáskor ugyanazt a kulcsot számolja. A szerver ezekkel
       SEMMIT nem számol (nem futtat Argon2-t), csak tárolja és a tulajdonosnak visszaadja.

       OPCIONÁLIS, mint a draftKey: a régi (E2EE előtti) fiókoknak nincs, és egy tárolási
       részlet ne döntse el, be tud-e lépni valaki. Az F4-élesítéskor válik kötelezővé
       (tiszta újraregisztráció), l. a repó E2EE.md-jét. */
    wrappedMk: {
        type: String
    },
    kdfSalt: {
        type: String
    },
    kdf: {
        algorithm: {type: String},
        memorySize: {type: Number},
        iterations: {type: Number},
        parallelism: {type: Number},
    },
    createdAt: {
        type: Date,
        default: Date.now,
        required: true
    }
}));

/* SOHA ne exportáld — ezért kimondott `null`, nem hiányzó nyilatkozat. A napi
   export (scripts/exportSections.js) a modellek mappáját fésüli át, tehát ide is
   betévedne: a fájl a JELSZÓ-HASHEKET írná ki sima szöveges JSON-ba, amit a napi
   mentés-lehúzás egy másik gépre is átmásol. A hash nem jelszó, de offline
   törésnek kitett adat — a mentés-láncban semmi keresnivalója. A `draftKey` óta
   ez a tiltás még súlyosabb: az MÁR NEM hash, hanem maga a titok, amivel a
   felhasználó gépén fekvő piszkozatok visszafejthetők.

   A `null` egyben az is, hogy VÉGIGGONDOLTUK: a felderítő a nyilatkozat nélküli
   modellt hibának veszi, így egy jövőbeli, szintén nem-mentendő modell sem
   maradhat "véletlenül" kimondatlan. */
Users.exportName = null;

/* NINCS elem-kvóta — kimondott `null`, nem hiányzó nyilatkozat. A kvóta a
   FELHASZNÁLÓI TARTALOM szekcióira való (to-do, idézet…); a felhasználói fiók nem
   ilyen, a létrehozását a /user/create saját rate limitje fogja (routes.js). A
   `null` itt ugyanaz a „VÉGIGGONDOLTUK", mint az exportName-nél: a gate
   (itemQuota.test.js) a nyilatkozat nélküli modellt hibának veszi, tehát egy
   jövőbeli, szintén kvóta-nélküli modell sem maradhat kimondatlan. */
Users.itemQuota = null;

module.exports = Users;
