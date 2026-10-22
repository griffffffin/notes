const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");
const Users = require("../models/users");
const {readTokenCookie} = require("../tokenCookie");
const {projectEnrollment, ENROLLMENT_FIELDS} = require("../e2ee/enrollment");

/* AZ AUTH CSAK AZT OLVASSA, AMIT HASZNÁL — beengedő lista (vetítés), nem a teljes dokumentum.

   MIÉRT. Az auth MINDEN védett kérésnél lefut, és korábban a teljes felhasználó-dokumentumot olvasta: a
   jelszó-hasht, a piszkozat-kulcsot, a számlálókat és az eszköz-titkok térképét is (deviceSecrets.js) —
   egyiket sem használja. MÉRVE (2026-10-22, Pi, FerretDB, a valódi modell, 2000 olvasás): egy teli,
   16 bejegyzéses térkép a mediánt 4,11 ms-ról 4,93 ms-ra emelte; ezzel a listával 4,14 ms, a térkép
   méretétől függetlenül. Mellékhaszna a legkisebb jogosultság: a jelszó-hash és a titkok be sem kerülnek
   ennek a forró útnak a memóriájába.

   MIÉRT BEENGEDŐ, NEM KIZÁRÓ ({deviceSecrets: 0}). A kizáró lista minden jövőbeli nagy vagy titkos mezőt
   ugyanígy beolvasna, amíg valaki fel nem veszi a kizártak közé; a beengedőből egy új mező magától kimarad.
   Az ára: ha az auth egyszer ÚJ mezőt kezd használni, azt ide fel kell venni. Ezt nem a figyelem őrzi,
   hanem egy teszt (authProjection.test.js): ugyanazt a kérést a TELJES és a VETÍTETT dokumentummal is
   lefuttatja, és amit az auth a kérésre tesz, annak egyeznie kell.

   NEM ELLENTMONDÁS a draftKey.js „vetítést szándékosan nem kérünk" döntésével: ott a vetítés VÉDELMET
   ígérne (a kimenetet a controller whitelistje szűri, egy elgépelt mezőnév pedig némán hatástalan volna).
   Itt a vetítés nem védelem, hanem költség és legkisebb jogosultság — és az elcsúszását a teszt hangosan
   jelzi.

   A tokenVersion alapértéke (0) a vetítéssel is érvényes: a Mongoose a KIVÁLASZTOTT mezőkre alkalmazza a
   séma alapértékét — MÉRVE a mező nélküli régi fiókon is (2026-10-22). */
const AUTH_FIELDS = Object.fromEntries(["name", "tokenVersion", ...ENROLLMENT_FIELDS].map((field) => [field, 1]));

/* Minden védett végpont előtt fut: a HttpOnly SÜTIBŐL veszi az aláírt JWT-t,
   ellenőrzi, és a benne igazolt user-azonosítót teszi a request.userId-ba — a
   kliens által a body-ban küldött user-értéknek a védett végpontokon nincs
   többé szerepe.

   A TOKEN KORÁBBAN AZ `Authorization: Bearer` FEJLÉCBEN JÖTT, és a böngészőben
   JavaScript tette oda. Az a forma szerkezetileg kiszolgáltatta a tokent minden
   befecskendezett szkriptnek; a sütit a JS már nem is látja (l. tokenCookie.js).
   A fejléces utat NEM tartjuk meg tartalékként: két elfogadott bemenet közül a
   gyengébb határozná meg a biztonságot, és egy XSS pontosan azt választaná.

   FONTOS: az érvényes aláírás CSAK azt bizonyítja, hogy a tokent mi állítottuk
   ki, és azóta nem hamisították meg. Azt NEM, hogy a benne szereplő fiók ma is
   létezik — a JWT magában hordozza az állítást, nem kérdez rá senkire. Ezért a
   törölt fiók tokenje a lejáratáig (7 nap) tovább élt: a szerver beengedte, sőt
   a nevében létre lehetett hozni és törölni is to-dót. A lenti létezés-
   ellenőrzés ezt zárja le. Ára: minden védett kérés egy adatbázis-olvasással
   jár — elsődleges kulcson, tehát ezen a méreten elhanyagolható. */
module.exports = async (request, response, next) => {
    const token = readTokenCookie(request);
    if (!token) return response.status(401).json("Hiányzó token.");

    let payload;
    try {
        payload = jwt.verify(token, process.env.JWT_SECRET);
    } catch {
        return response.status(401).json("Érvénytelen token.");
    }

    // Formailag hibás azonosító: ilyet mi nem állítunk ki, nincs értelme
    // adatbázishoz fordulni vele (különben CastError-t kapnánk).
    if (!mongoose.isValidObjectId(payload.id)) return response.status(401).json("Érvénytelen token.");

    let user;
    try {
        user = await Users.findById(payload.id, AUTH_FIELDS);
    } catch {
        /* Itt az adatbázis mondott nemet, nem a felhasználó. Ezt SZÁNDÉKOSAN
           nem 401-gyel jelezzük: a kliens a 401-re kijelentkeztet, és egy múló
           adatbázis-hiba nem dobhatja ki a felhasználót. */
        return response.status(503).json("Az adatbázis nem elérhető.");
    }
    if (!user) return response.status(401).json("A felhasználó nem létezik.");

    /* A MUNKAMENET-VISSZAVONÁS KAPUJA. A lejárat önmagában kevés volt: a /refresh
       minden érvényes tokenért frisset ad, tehát egy ellopott tokent korlátlanul
       meg lehetett újítani, és semmivel nem lehetett kirúgni. A tárolt szám
       növelése (controllers/Users/logout.js) ezt a láncot vágja el.

       MINDKÉT IRÁNYBA ZÁR, és ez a lényeg. A `typeof` vizsgálat nem formaság: a
       puszta `payload.ver !== user.tokenVersion` összehasonlítás akkor is IGAZAT
       adna, ha MINDKÉT oldal `undefined` — vagyis egy `ver` nélküli régi token
       egy `tokenVersion` nélküli felhasználóhoz átcsúszna, némán. Így viszont a
       tokenből jövő értéknek SZÁMNAK kell lennie, és egyeznie kell.

       Ez egyben azt is jelenti, hogy a bevezetés előtt kiadott tokenek (nincs
       bennük `ver`) érvénytelenek: az élesítés egyszer mindenkit kiléptet. Ez
       szándékos — egy visszavonhatatlan munkamenetet nem hagyunk életben azért,
       hogy a bevezetés kényelmesebb legyen. */
    if (typeof payload.ver !== "number" || payload.ver !== user.tokenVersion)
        return response.status(401).json("A munkamenet visszavonva.");

    request.userId = payload.id;
    /* A NÉV a /me válaszához kell (controllers/Users/me.js). Azért innen adjuk
       tovább, mert az auth már kiolvasta: külön lekérdezés nélkül megvan. A
       jelszó-hash és a piszkozat-kulcs SZÁNDÉKOSAN nem kerül a request-re — sőt,
       be sem töltjük őket (AUTH_FIELDS): amit nem kapunk kézhez, azt nem is lehet
       véletlenül kiküldeni. */
    request.userName = user.name;
    /* A megújítás (controllers/Users/refresh.js) EBBŐL tudja, milyen verziót írjon
       a friss tokenbe. Azért adjuk tovább, mert az auth már úgyis kiolvasta a
       felhasználót: külön lekérdezés nélkül megvan. */
    request.tokenVersion = user.tokenVersion;
    /* AZ E2EE-BEIRATKOZÁS a /me válaszához kell (reload utáni feloldás): a kliens a
       memóriában tartott mesterkulcsot az újratöltéskor elveszti, és a `wrappedMk`+salt+
       kdf-ből, a jelszó újbóli megadásával oldja fel. Azért innen adjuk tovább, mint a
       nevet: az auth már kiolvasta a dokumentumot. A `wrappedMk`-ról a projectEnrollment
       leszedi a borsot; nem beiratkozott (régi) fióknál `null`, és ilyenkor pepper-
       művelet sem fut (rövidre zár). A jelszó-hash TOVÁBBRA sem kerül a request-re. */
    request.userEnrollment = projectEnrollment(user);
    next();
};
