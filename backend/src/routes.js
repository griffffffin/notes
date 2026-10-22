const router = require("express").Router();
const auth = require("./middleware/auth");
/* Az azonosító és a kért hely ({after, before}) ellenőrzése minden szekcióban
   ugyanaz — egy közös middleware szolgálja ki mindet (korábban szekciónként külön,
   azonos kóddal). A szekció-specifikus szabályok maradnak a saját moduljukban. */
const {validateObjectId, validatePlacement} = require("./middleware/validators");
const {serializePerUser} = require("./userLock");
const {validateTodoBody, validateCategoryFilter, validateColorFilter} = require("./middleware/validateTodo");
const {validateQuoteBody} = require("./middleware/validateQuote");
const {validateSyncBody} = require("./middleware/validateSync");
const {validateDeviceSecretBody} = require("./middleware/validateDevice");
const concurrencyLimit = require("./middleware/concurrencyLimit");
const validateCredentials = require("./middleware/validateCredentials");
const validateClientError = require("./middleware/validateClientError");
const rateLimit = require("./middleware/rateLimit");
/* A fiókonkénti elem-kvóta a create elé kerül; a modell adja a keretét
   (Model.itemQuota), ezért a modellek kellenek a wiringhez. */
const enforceItemQuota = require("./middleware/enforceItemQuota");
/* A tulajdon-ellenőrzés (findOwned) middleware-ként, a per-elem végpontok elé — a
   szabály a láncban látszik, egy helyen, és a bekötése derived-teszttel őrizhető
   (l. requireOwnership.js, ownershipBoundary.test.js). */
const requireOwnership = require("./middleware/requireOwnership");
const Todos = require("./models/todos");
const Quotes = require("./models/quotes");

const usersCreate = require("./controllers/Users/create");
const usersLogin = require("./controllers/Users/login");
const usersRefresh = require("./controllers/Users/refresh");
const usersLogout = require("./controllers/Users/logout");
const usersMe = require("./controllers/Users/me");
const clientError = require("./controllers/clientError");
const draftsKey = require("./controllers/Drafts/key");
const devicesSecret = require("./controllers/Devices/secret");

const todosCreate = require("./controllers/Todos/create");

const todosRead = require("./controllers/Todos/read");
const todosReadOrder = require("./controllers/Todos/readOrder");
const todosReadCategory = require("./controllers/Todos/readCategory");
const todosReadById = require("./controllers/Todos/readById");
const todosReadByCategory = require("./controllers/Todos/readByCategory");
const todosReadByColor = require("./controllers/Todos/readByColor");

const todosUpdate = require("./controllers/Todos/update");
const todosDelete = require("./controllers/Todos/delete");
const todosReorder = require("./controllers/Todos/reorder");

const quotesCreate = require("./controllers/Quotes/create");
const quotesReadOrder = require("./controllers/Quotes/readOrder");
const quotesRead = require("./controllers/Quotes/read");
const quotesReadForEdit = require("./controllers/Quotes/readForEdit");
const quotesUpdate = require("./controllers/Quotes/update");
const quotesDelete = require("./controllers/Quotes/delete");
const quotesReorder = require("./controllers/Quotes/reorder");
const {syncRouter} = require("./controllers/sync");


/* A HITELESÍTÉSI VÉGPONTOK KORLÁTOZÁSA. Mindkettő publikus ÉS drága: egy bcrypt
   hívás ~245 ms CPU-t eszik (password.js), ráadásul a libuv NÉGY szálas
   threadpooljából — négy párhuzamos kérés tehát az egész kiszolgálást megfogja.
   Korlát nélkül ez egyszerre jelszó-szótár próbálgatására ÉS a gép leterhelésére
   is nyitva állna.

   A LOGIN kerete a bőségesebb, mert a jogos használat is ide esik: elgépelt
   jelszó, több eszköz, fejlesztés közbeni ki-be lépegetés. Húsz próbálkozás
   negyed óránként egy embernek sok, egy szótárnak viszont semmi (napi ~1900
   próba — egy értelmes jelszóhoz évmilliók kellenének).

   A REGISZTRÁCIÓ kerete szűkebb: fiókot valóban ritkán hoz létre az ember, itt
   a jogos igény napi néhány. Ez egyben azt is korlátozza, hogy valaki fiókok
   ezreivel töltse meg az adatbázist.

   A sikeres és a sikertelen próbálkozás EGYFORMÁN számít. Ez tudatos: a
   megkülönböztetés csak azt jelentené, hogy a helyes jelszavú kérés ingyen van —
   márpedig a terhelést az is okozza. */
router.use("/user/create",
    rateLimit({
        windowMs: 60 * 60 * 1000,
        max: 5,
        message: "Túl sok regisztrációs kísérlet.",
    }),
    validateCredentials, usersCreate);
/* A BEJELENTKEZÉS KÉT KORLÁT KÖZÖTT áll, és a kettő két különböző támadást zár.

   1) IP-alapú (az első réteg): egy címről ne lehessen sokat próbálni.
   2) FIÓK-alapú (a harmadik réteg, a validáció után): egy adott fiókNÉVRE ne
      lehessen sokat próbálni, AKÁRHÁNY IP-ről. Enélkül egy botnet ezer címről,
      címenként 20 kérést leadva ~20 000 jelszót próbálhatna EGYETLEN fiókra, és
      az IP-korlát ezt nem fogná meg (minden IP a saját vödrében marad).

   ⚠ A FIÓK-KORLÁT DoS-FEGYVER: egy idegen a más nevére küldött kérésekkel ki
   tudja zárni a valódi felhasználót a saját fiókjából. Ezért SZÁNDÉKOSAN
   nagyvonalú a keret (15 perc / 50), jóval tágabb az IP 20-ánál: elég szűk, hogy
   egy szótár-támadás ne férjen bele, de elég tág, hogy pár elgépelés + némi zaj
   ne zárjon ki egy valós embert. A szám nem bűvös érték, hanem kimondott
   kompromisszum a törés és a kizárás kockázata között.

   A fiók-réteg a `validateCredentials` UTÁN áll: onnan a `name` garantáltan
   trimmelt, nem üres string, tehát a kulcsfüggvény nem kell hogy típus-védelmet
   duplikáljon. Kisbetűsítünk és trimmelünk, hogy „Alice" és „alice" ne külön
   vödörbe essen (és így ne lehessen a korlátot a kis-/nagybetűvel megkerülni).

   NEM SZIVÁROGTAT FELSOROLÁST: a 429 a BEKÜLDÖTT névre szól, függetlenül attól,
   létezik-e a fiók — és a bcrypt ELŐTT üt, tehát a login egyenlő-válaszidő
   védelmét (login.js álca-hash) sem befolyásolja. */
router.use("/login",
    rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 20,
        message: "Túl sok bejelentkezési kísérlet.",
    }),
    validateCredentials,
    rateLimit({
        windowMs: 15 * 60 * 1000,
        max: 50,
        message: "Túl sok bejelentkezési kísérlet ehhez a fiókhoz.",
        keyOf: (request) => request.body.name.trim().toLowerCase(),
    }),
    usersLogin);

/* (A korábbi PUBLIKUS /quotes/id — a megosztott idézet-link — az E2EE-átállással
   MEGSZŰNT: egy névtelen látogatónak nincs mesterkulcsa a boríték visszafejtéséhez.
   A publikus megosztás a KÜLÖN menetben épül újra, a Shared táblára + fragment-
   kulcsra, l. e2ee-sharing-design. Ez volt az egyetlen idézet-végpont az auth ELŐTT;
   így most MINDEN idézet-művelet az auth MÖGÖTT van.) */

/* A kliens szerződés-hibáinak fogadása (l. controllers/clientError.js). Az auth
   ELŐTT, mert a szerződés a KIJELENTKEZETT felületen (bejelentkező-/lock-képernyő)
   is elromolhat: a kijelentkezett úton elromlott szerződésről is tudni akarunk.

   KORLÁTOZVA, mert publikus és NAPLÓBA ÍR — korlát nélkül a naplót (és a lemezt)
   tele lehetne írni. Az érték bőséges a valódi használathoz: a kliens
   végpontonként EGYSZER jelent egy oldalbetöltésen belül, tehát
   a 25 végpontból egy elromlott build is jóval húsz alatt marad öt perc alatt. */
router.use("/client-error",
    rateLimit({
        windowMs: 5 * 60 * 1000,
        max: 20,
        message: "Túl sok hiba.",
    }),
    validateClientError, clientError);

// Innentől minden végpont csak érvényes tokennel érhető el.
router.use(auth);

/* Token-megújítás. Az auth MÖGÖTT: csak érvényes tokenért jár friss —
   lejárt tokennel már nem lehet visszakapaszkodni, ez a tétlenségi
   kijelentkezés lényege. */
router.use("/refresh", usersRefresh);

/* KI VAN BEJELENTKEZVE. Az auth MÖGÖTT, és épp ez a szerepe: a kijelentkezett
   hívó 401-et kap, és a felület ebből tudja, hogy nincs munkamenete. A HttpOnly
   süti óta ez az EGYETLEN módja megtudni — a JavaScript a tokent nem látja
   (l. controllers/Users/me.js). */
router.use("/me", usersMe);

/* Kijelentkezés: a felhasználó ÖSSZES munkamenetének visszavonása. Az auth
   MÖGÖTT, két okból is. Egyrészt a visszavonandó fiókot a tokenből vesszük (a
   törzsből véve bárki bárkit kiléptethetne); másrészt így a művelet csak azzal
   a tokennel érhető el, amit épp meg akarunk szüntetni.

   Nincs korlátozva (rateLimit), mert nem publikus és nem drága: egy hitelesített
   kérés, egyetlen írás (a verzió $inc-je és az eszköz-titkok törlése együtt). Aki
   vissza tud élni vele, az kizárólag saját magát tudja kiléptetni. */
router.use("/logout", usersLogout);

/* A piszkozat-titkosítás kulcsa. Az auth MÖGÖTT, mert a kulcsot a TOKENBŐL vett
   felhasználóhoz adjuk ki — ez az egyetlen titok, ami a felhasználó gépén fekvő
   piszkozatokat védi (l. controllers/Drafts/key.js és draftKey.js).

   Szekciótól független, mint a /refresh: a piszkozat minden szekció szerkesztőjét
   szolgálja, ezért nem kerül a /to-dos vagy a /quotes névtér alá. */
router.use("/drafts/key", draftsKey);

/* AZ ESZKÖZ-TITOK (l. deviceSecrets.js) — a helyi, titkosított gyorsítótár kulcsának szerver-oldali
   fele, eszközönként. Az auth MÖGÖTT: a titkot a tokenből vett felhasználónak adjuk, és a munkamenet
   verziójára (request.tokenVersion) feltételesen írunk. Szekciótól független, mint a /drafts/key.

   SOROSÍTVA (serializePerUser): a fiókonkénti plafon döntése a teljes térképet olvassa, és csak utána
   ír — két párhuzamos új eszköz különben ugyanazt a térképet látná, és együtt túllépnék a plafont.

   KORLÁTOZVA fiókonként, saját vödörben (a művelet természetéhez szabva, mint az írásoknál). A kliens
   feloldáskor kéri a titkot (E2EE.md 6.6 F3b-2), tehát a jogos használat ennek töredéke; a keret egy
   ellopott tokent fog meg, ami születéseket pörgetne (mindegyik egy írás és egy bors-művelet). A 429 a
   kliensnek nem végzetes: a helyi tár nélkül, memóriában dolgozik tovább (E2EE.md 6.5). */
const deviceSecretRateLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 60,
    message: "Túl sok eszköz-kérés rövid idő alatt. Próbáld újra kicsit később.",
    keyOf: (request) => request.userId,
});
router.use("/devices/secret", deviceSecretRateLimit, validateDeviceSecretBody, serializePerUser, devicesSecret);

/* A to-do minden végpontja a /to-dos névtér alatt — így a további szekciók
   (pl. /quotes) ütközés nélkül kapják a saját "create", "id", "update"
   végpontjaikat. A user- és auth-útvonalak (login, refresh) szekciótól
   függetlenek, ezért fentebb NEM kerülnek prefix alá. */
/* AZ ÍRÁS-MŰVELETEK FIÓK-ALAPÚ KÉRÉS-KORLÁTOZÁSA — két vödör, a művelet
   természetéhez szabva.

   MIÉRT FIÓK (userId), NEM IP. Ezek a végpontok az `auth` MÖGÖTT állnak (l.
   fentebb, router.use(auth)), tehát a hívót a tokenből ismerjük, és a
   request.userId garantáltan beállított. Amit itt fékezünk, az egy (akár
   ellopott) TOKEN teljes írás-mennyisége — azt a fiók kulcsolja pontosan. Az IP
   itt rossz kulcs volna: egy megosztott kijáraton (egyetem, iroda) sok jogos
   fiók egy vödörbe esne, egy botnet viszont IP-nként szétosztva megkerülné. A
   serializePerUser a PÁRHUZAMOSSÁGOT már fogja (fiókonként egy írás fut); ez a
   MENNYISÉGET.

   MIÉRT KÉT VÖDÖR. A négy írás-művelet nem egyforma kockázatú:

     - a `reorder` a legburstösebb JOGOS művelet (a főoldali húzás), viszont a
       legártalmatlanabb: MEGLÉVŐ elemek sorrendjét cseréli, semmit nem NÖVESZT,
       és a legolcsóbb. Mérve (frontend useSortableCards.ts): egy húzás PONTOSAN
       egy kérés — a köztes „átlépések" lokálisak, csak az `onDragEnd` megy ki.
       Emberi tempó ~40 húzás/perc a felső széle; a 180-as keret ennek ~4×-e,
       tehát a jogos használatot sosem érinti.

     - a `create`/`update`/`delete` a tárhely- és erőforrás-vektor (a `create`
       az egyetlen, ami NÖVESZTI a tárat). Ezek emberi tempójúak: az autosave is
       csak 10 perc TÉTLENSÉG után fut (l. frontend idle.ts), nem gépelés közben.
       A kombinált csúcs ~40/perc körül van; a 90-es, SZOROSABB keret ~2×-e.

   A HÁROM ÍRÁS EGY KÖZÖS VÖDÖRBEN (egy limiter-példány mind a hat route-on,
   to-do ÉS idézet), mert az erőforrás-nyomás a TELJES írás-mennyiséggel arányos,
   nem szekciónként külön. A reorder külön példány.

   AMIT EZ NEM FOG: a LASSÚ, kitartó feltöltést (90/perc órákon át). Arra a helyes
   eszköz egy fiókonkénti elem-darabszám-KVÓTA — külön mechanizmus, külön menetben
   (per-section, modell-deklarált plafon). A kettő két külön tengely: ez a
   SEBESSÉGET, a kvóta a VÉGÖSSZEGET fogja. */
const writeRateLimit = rateLimit({
    windowMs: 60 * 1000,
    max: 90,
    message: "Túl sok írási művelet rövid idő alatt. Próbáld újra kicsit később.",
    keyOf: (request) => request.userId,
});
const reorderRateLimit = rateLimit({
    windowMs: 60 * 1000,
    max: 180,
    message: "Túl sok átrendezés rövid idő alatt. Próbáld újra kicsit később.",
    keyOf: (request) => request.userId,
});

const todosRouter = require("express").Router();

/* AZ ÍRÓ VÉGPONTOK SOROSÍTVA, felhasználónként. Négyen vannak szekciónként (create,
   update, delete, reorder). A hely kiszámítása OLVAS, majd ÍR (a szomszédok sorszáma →
   a felezőpont → az elem írása; szűkösnél egy ablak újraosztása) — két párhuzamos
   kérés ugyanazt a felezőpontot számolhatná, vagy egy újraosztás egy másik írás
   közepébe eshetne. Tranzakció nincs (mérve), tehát a sorosítás tartja egyben; és a
   változás-számláló léptetései is így nem keverednek (changes.js). Az indoklás és a
   mérések: userLock.js.

   Az `auth` MÖGÖTT áll, mert a tokenből vett `request.userId`-re épül. */

/* A LÉTREHOZÁS IS AZONOSÍTÓT KÉR. Az `_id`-t a kliens adja (a szerkesztő
   megnyitásakor születik), mert az egyedi index az egyetlen atomi eszközünk arra,
   hogy egy megismételt kérés ne hozzon létre másodpéldányt — l. createOnce.js.
   Ezért ugyanazok az őrök állnak előtte, mint a módosítás előtt: az azonosító
   alakja, a törzs és a kért hely. A hiányzó azonosító VALIDÁCIÓS HIBA, nem csendes
   visszaesés a szerver-generálásra: a kétoldali kötést jobb kimondani, mint
   feltételezni. A létrehozásnak hely is KELL (az üres listába {after: null, before:
   null}). */
todosRouter.use("/create", writeRateLimit, validateObjectId, enforceItemQuota(Todos), validateTodoBody,
    validatePlacement({required: true}), serializePerUser, todosCreate);

/* A szerkesztő sorszám-léptetőjének forrása: a saját elemek azonosítói, rendezve (l.
   readOrder.js). Csak olvas, ezért nem sorosított. */
todosRouter.use("/order", todosReadOrder);
todosRouter.use("/categories", todosReadCategory);
todosRouter.use("/id", validateObjectId, requireOwnership(Todos), todosReadById);
todosRouter.use("/category", validateCategoryFilter, todosReadByCategory);
todosRouter.use("/color", validateColorFilter, todosReadByColor);

// A módosításnak az id-ja ÉS a törzse is ellenőrzendő, a törlésnek csak az id-ja.
/* A requireOwnership a serializePerUser MÖGÖTT (a betöltött elem — és a sorszáma —
   a zár alatt, frissen), a body-validáció ELŐTT (nincs szüksége a törzsre, csak a
   már ellenőrzött id-ra) — l. requireOwnership.js. A módosításnál a hely
   ELHAGYHATÓ (a tartalom a hely nélkül is változhat). */
todosRouter.use("/update", writeRateLimit, validateObjectId, serializePerUser, requireOwnership(Todos), validateTodoBody,
    validatePlacement({required: false}), todosUpdate);
todosRouter.use("/delete", writeRateLimit, validateObjectId, serializePerUser, requireOwnership(Todos), todosDelete);
// Csak a helyet mozgatja (főoldali húzás) — a tartalomhoz nem nyúl. Külön,
// LAZÁBB vödör (reorderRateLimit): a húzás burstös, de semmit nem növeszt.
todosRouter.use("/reorder", reorderRateLimit, validateObjectId, serializePerUser, requireOwnership(Todos),
    validatePlacement({required: true}), todosReorder);

// A to-do főlistája: POST /to-dos
todosRouter.use(todosRead);

router.use("/to-dos", todosRouter);

/* Az idézetek névtere — a saját lista, a szerkesztő-betöltés és az írás-műveletek,
   MIND az auth mögött (az E2EE után nincs publikus idézet-végpont). Szimmetrikus a
   /to-dos-val, csak vékonyabb. A szerver-oldali szerző-szűrés és keresés
   (/author, /authors, /search, /search-mode) MEGSZŰNT: a tartalom titkosított,
   a szerver nem tud rá szűrni — a kliens-oldali keresés/szűrés F3-ban jön. */
const quotesRouter = require("express").Router();

quotesRouter.use("/create", writeRateLimit, validateObjectId, enforceItemQuota(Quotes), validateQuoteBody,
    validatePlacement({required: true}), serializePerUser, quotesCreate);
quotesRouter.use("/order", quotesReadOrder);
/* A szerkesztő idézet-betöltése — auth MÖGÖTT, tulajdonos-ellenőrzéssel (l.
   readForEdit.js): a titkosított borítékot adja, a kliens fejti. */
quotesRouter.use("/edit", validateObjectId, requireOwnership(Quotes), quotesReadForEdit);

quotesRouter.use("/update", writeRateLimit, validateObjectId, serializePerUser, requireOwnership(Quotes), validateQuoteBody,
    validatePlacement({required: false}), quotesUpdate);
quotesRouter.use("/delete", writeRateLimit, validateObjectId, serializePerUser, requireOwnership(Quotes), quotesDelete);
// Külön, lazább vödör, mint a to-do reorderé — ugyanaz a példány, egy fiók-vödör.
quotesRouter.use("/reorder", reorderRateLimit, validateObjectId, serializePerUser, requireOwnership(Quotes),
    validatePlacement({required: true}), quotesReorder);

/* A SZINKRON (E2EE.md 6.4, controllers/sync.js) — a felhasználó idézeteinek változásai a kliens
   kurzorától, lapokban. Három korlát, a user döntése szerint (2026-10-05), mindegyik mást véd:

     - EGYIDEJŰSÉG fiókonként (≤ 4 úton lévő kérés, a többi 429): a zár előtti sort — és vele a
       memóriát — korlátozza. Négy: két eszköz szinkronizálhat egyszerre, egyenként a lap-átfedés
       két úton lévő kérésével. Ez áll ELÖL: a túlcsorduló kérés a kérés-keretből sem fogy.
     - KÉRÉS-KERET fiókonként (600 / 10 perc): a fiók adatbázis-idejét fogja — egy 1000 elemes lap
       medián 217–225 ms szerveridő (MÉRVE a kész végponton, 50 000 idézeten, E2EE.md 6.6), tehát
       tartósan legfeljebb egy olvasási sáv ~22%-a —, de egy ablakba a legnagyobb kvóta (500 000
       elem = 500 lap) teljes szinkronja is belefér.
     - a közös olvasási HELYEK (readSlots.js, a controllerben): a szerveren egyszerre legfeljebb
       kettő, az összes fiókot együtt számolva. */
const syncConcurrencyLimit = concurrencyLimit({
    max: 4,
    message: "Túl sok egyidejű szinkron-kérés. Próbáld újra kicsit később.",
    keyOf: (request) => request.userId,
});
const syncRateLimit = rateLimit({
    windowMs: 10 * 60 * 1000,
    max: 600,
    message: "Túl sok szinkron-kérés rövid idő alatt. Próbáld újra kicsit később.",
    keyOf: (request) => request.userId,
});
quotesRouter.use("/sync", syncConcurrencyLimit, syncRateLimit, validateSyncBody, syncRouter(Quotes));

// Az idézet-lista: POST /quotes
quotesRouter.use(quotesRead);

router.use("/quotes", quotesRouter);

module.exports = router;
