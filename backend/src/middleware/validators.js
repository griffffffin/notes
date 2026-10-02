/* A validáló middleware-ek KÖZÖS PRIMITÍVJEI — a típus-ellenőrzők és az a két
   szabály, ami minden szekcióban szó szerint ugyanaz.

   FONTOS a határvonal: ide csak az kerül, ami a szekció TARTALMÁTÓL független.
   Maguk a szabályok (mi kötelező, milyen hosszú lehet, milyen mezők vannak)
   SZÁNDÉKOSAN a szekciók saját moduljában maradnak (validateTodo.js,
   validateQuote.js), hogy egymástól függetlenül változhassanak: az idézet
   hosszkorlátja nem befolyásolhatja a to-do címét.

   Amit viszont eddig a kézi szinkron tartott össze — az azonos alakú id- és
   hely-ellenőrzés —, az most tényleg egy helyen van. (Korábban a sorszám felső
   korlátja, a MAX_ORDER is itt élt, mert a kliens SZÁMOT küldött; a ritka
   sorszámozás óta a kliens szomszédokat küld, l. validatePlacement.) */

const isText = (value) => typeof value === "string";
const isInteger = (value) => typeof value === "number" && Number.isInteger(value);

/* Az azonosító FORMÁJA: pontosan 24 hexa karakter — ennyi egy ObjectId (12 bájt).

   MIÉRT NEM `mongoose.isValidObjectId`. Mert az TÁGABB, mint amit mi elfogadni
   akarunk, és a különbség ma már számít. MÉRVE (2026-08-21, a Pi mongoose-ával):

     "507f1f77bcf86cd799439011" -> true    (valódi azonosító)
     "123456789012"             -> false
     12345                      -> TRUE    ← SZÁM, és átment volna

   Amíg az azonosító mindig a szerverről jött vissza, ez elméleti maradt. A
   létrehozás azonosítóját viszont a KLIENS adja (l. Todos/create.js), tehát ez
   már valódi bemeneti felület: ott a "bármi 12 bájtnyi" nem elég szűk. A szigorú
   alak egy helyen áll, és az összes id-s végpont ezt kapja — a lazább változat
   sehol nem marad bent.

   Enélkül a Mongoose CastError-t dobna a lekérdezésnél, amiből csúf 500 (vagy a
   régi kódban 400 "Error: CastError…") lett volna — érdemes előbb, olvasható
   üzenettel elkapni. */
const isObjectIdHex = (value) => typeof value === "string" && /^[0-9a-f]{24}$/i.test(value);

const validateObjectId = (request, response, next) => {
    if (!isObjectIdHex(request.body?.id)) return response.status(400).json("Érvénytelen azonosító.");
    next();
};

/* A KÉRT HELY: a két szomszéd azonosítója ({after, before}), mindkettő 24-hexás
   azonosító vagy null. A kliens nem SZÁMOT küld (az a szerver dolga, a felhasználónkénti
   zár alatt — l. ordering.js), hanem azt, hova akarja tenni az elemet.

   `required`: a létrehozásnak és az átsorolásnak KELL hely; a módosításnak nem — ott a
   tartalom a hely nélkül is változhat. De ha a kérés kér helyet, mindkét kulcs kell: a
   félig megadott hely nem „alapértelmezés", hanem hibás kérés, és nem találgatjuk ki.

   ELUTASÍTJUK, ami értelmetlen: ha a szomszéd maga a mozgatott elem, vagy a két
   szomszéd ugyanaz. Az összevetés kisbetűsítve megy, mert az azonosító-alak (`/i`) a
   nagybetűset is elfogadja — enélkül egy „ABC…" szomszéd átcsúszna a saját „abc…"
   azonosítója mellett. */
const isAnchor = (value) => value === null || isObjectIdHex(value);
const sameAnchor = (first, second) =>
    typeof first === "string" && typeof second === "string" && first.toLowerCase() === second.toLowerCase();

const validatePlacement = ({required}) => (request, response, next) => {
    const body = request.body ?? {};
    const hasAfter = Object.hasOwn(body, "after");
    const hasBefore = Object.hasOwn(body, "before");
    if (!required && !hasAfter && !hasBefore) return next();
    if (!hasAfter || !hasBefore || !isAnchor(body.after) || !isAnchor(body.before)
        || sameAnchor(body.after, body.id) || sameAnchor(body.before, body.id)
        || sameAnchor(body.after, body.before)) {
        return response.status(400).json("Érvénytelen hely.");
    }
    next();
};

/* A validált hely a kérés törzséből — vagy null, ha a kérés nem kér helyet. A
   validatePlacement MÖGÖTT hívandó: ott dől el, hogy a két kulcs vagy együtt van, vagy
   egyik sincs, és mindkettő azonosító vagy null. */
const placementOf = (body) => (Object.hasOwn(body ?? {}, "after") ? {after: body.after, before: body.before} : null);

module.exports = {isText, isInteger, validateObjectId, validatePlacement, placementOf};
