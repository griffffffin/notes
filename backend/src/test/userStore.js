/* VÉGREHAJTÓ FELHASZNÁLÓ-TÁR a tesztekhez — a valódi Users modell helyett, PONTOSAN azokkal a
   műveletekkel, amiket az eszköz-titok (deviceSecrets.js) és az auth middleware (a vetítésével együtt)
   használ.

   A VALÓSÁGOT TÜKRÖZI, nem a kódunk elvárásait. A lekérdezés- és írás-operátoroknak csak azt a
   részhalmazát ismeri, amit a kód használ — és úgy, ahogy a FerretDB (MÉRVE, 2026-10-22, a Mongoose-on
   át, eldobható adatbázisban):
     - a hiányzó mező NEM egyenlő 0-val (a mező nélküli régi fiók tokenVersion-je);
     - a `$not: {$type: "string"}` a hiányzó, a fél- és a nem szöveges titokra is illeszkedik;
     - a beágyazott útvonal `$set`-je MEGTEREMTI a hiányzó szülőt (innen a fél-bejegyzés csapdája);
     - ugyanarra az útvonalra (vagy egy szülőjére) `$set` és `$unset` egy írásban hiba (40-es kód).
   Ismeretlen operátorra HIBÁT dob: egy új lekérdezés-alak ne csússzon át egy túl engedékeny pótlékon.

   PÁRHUZAMOSSÁG, mint a draftKey.test.js-ben: minden művelet előtt enged futni másokat (`setImmediate`),
   utána oszthatatlanul fut — így a párhuzamos kérések tényleg egymásba lapolnak, ahogy a hálózaton.
   A `hooks` a „valaki más épp most írt" helyzetet állítja elő determinisztikusan: a függvény KÖZVETLENÜL
   a következő olvasás vagy írás előtt fut.

   NEM tesztfájl (nincs `.test.` a nevében), így a `node --test` nem futtatja önmagában; a tesztek
   importálják, mint a test/userCounterStub.js-t. */
const {isDeepStrictEqual} = require("node:util");

const isPlainObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const clone = (value) => (value === undefined ? undefined : structuredClone(value));
const yieldToOthers = () => new Promise((resolve) => setImmediate(resolve));

// Egy pontozott útvonal értéke — ahol a lánc megszakad (hiányzik, vagy nem objektum), ott `undefined`.
const valueAt = (document, path) =>
    path.split(".").reduce((current, segment) => (isPlainObject(current) ? current[segment] : undefined), document);

const OPERATORS = {
    $exists: (value, expected) => (value !== undefined) === expected,
    $eq: (value, expected) => value !== undefined && isDeepStrictEqual(value, expected),
    $lt: (value, bound) => typeof value === "number" && typeof bound === "number" && value < bound,
    $type: (value, type) => {
        if (type !== "string") throw new Error(`userStore: nem ismert $type: ${type}`);
        return typeof value === "string";
    },
    $not: (value, condition) => !satisfies(value, condition),
};

function satisfies(value, condition) {
    if (isPlainObject(condition) && Object.keys(condition).length > 0 && Object.keys(condition).every((key) => key.startsWith("$"))) {
        return Object.entries(condition).every(([operator, argument]) => {
            if (!OPERATORS[operator]) throw new Error(`userStore: nem ismert operátor: ${operator}`);
            return OPERATORS[operator](value, argument);
        });
    }
    // Sima érték: egyenlőség — a hiányzó mező semmivel nem egyenlő (a `null`-szűrőt a kód nem használja).
    return value !== undefined && isDeepStrictEqual(value, condition);
}

function matches(document, filter) {
    return Object.entries(filter).every(([key, condition]) => {
        if (key === "$or") return condition.some((branch) => matches(document, branch));
        if (key.startsWith("$")) throw new Error(`userStore: nem ismert szűrő-operátor: ${key}`);
        if (key === "_id") return String(document._id) === String(condition);
        return satisfies(valueAt(document, key), condition);
    });
}

const conflicting = (first, second) => first === second || first.startsWith(second + ".") || second.startsWith(first + ".");

function setAt(document, path, value) {
    const segments = path.split(".");
    let current = document;
    for (const segment of segments.slice(0, -1)) {
        if (current[segment] === undefined) current[segment] = {};   // a hiányzó szülő megszületik (MÉRVE)
        if (!isPlainObject(current[segment])) throw new Error(`userStore: nem objektumba írna: ${path}`);
        current = current[segment];
    }
    current[segments.at(-1)] = value;
}

function unsetAt(document, path) {
    const segments = path.split(".");
    const parent = segments.length === 1 ? document : valueAt(document, segments.slice(0, -1).join("."));
    if (isPlainObject(parent)) delete parent[segments.at(-1)];
}

function applyUpdate(document, update) {
    const unknown = Object.keys(update).filter((operator) => !["$set", "$unset", "$inc"].includes(operator));
    if (unknown.length > 0) throw new Error(`userStore: nem ismert írás-operátor: ${unknown.join(", ")}`);
    const paths = Object.values(update).flatMap((fields) => Object.keys(fields));
    for (const [index, path] of paths.entries()) {
        if (paths.slice(index + 1).some((other) => conflicting(path, other)))
            throw Object.assign(new Error(`Updating the path '${path}' would create a conflict`), {code: 40});
    }
    for (const [path, value] of Object.entries(update.$set ?? {})) setAt(document, path, clone(value));
    for (const path of Object.keys(update.$unset ?? {})) unsetAt(document, path);
    for (const [path, amount] of Object.entries(update.$inc ?? {})) setAt(document, path, (valueAt(document, path) ?? 0) + amount);
}

/* A vetítés a Mongo szabálya szerint: BEENGEDŐ (minden érték 1) — a felsorolt mezők, és az `_id` mindig;
   KIZÁRÓ (minden érték 0) — minden, kivéve a felsoroltakat. A kettő keverése a Mongóban hiba, itt is. */
function inclusive(projection) {
    const values = Object.values(projection);
    if (values.every((value) => value === 1)) return true;
    if (values.every((value) => value === 0)) return false;
    throw new Error(`userStore: vegyes vetítés: ${JSON.stringify(projection)}`);
}

// Kiválasztja-e a vetítés a mezőt (vetítés nélkül minden mező kiválasztott).
const isSelected = (projection, field) => (Object.keys(projection ?? {}).length === 0 ? true
    : inclusive(projection) ? field === "_id" || Object.hasOwn(projection, field) : !Object.hasOwn(projection, field));

const project = (document, projection) => Object.fromEntries(Object.entries(document)
    .filter(([field]) => isSelected(projection, field))
    .map(([field, value]) => [field, clone(value)]));

/**
 * @returns a Users modell pótléka és a tár kezelői: `documents` az élő állapot (azonosító → dokumentum),
 *          `writes` minden írás-kísérlet ({filter, update, matched}), `hooks` a közbeszólások helye.
 */
function userStore() {
    const documents = new Map();
    const writes = [];
    const counts = {findOne: 0, updateOne: 0};
    const hooks = {beforeFindOne: null, beforeUpdate: null};

    const Users = {
        /* Az auth így olvas: `await Users.findById(id, AUTH_FIELDS)` — a HIDRATÁLT dokumentum, VETÍTVE. A
           Mongoose a KIVÁLASZTOTT mezőkre alkalmazza a séma alapértékét, tehát a mező nélküli régi fiók
           tokenVersion-je is 0; a nem kiválasztott mező hiányzik (MÉRVE, l. middleware/auth.js). */
        findById: async (id, projection) => {
            await yieldToOthers();
            const document = documents.get(String(id));
            if (!document) return null;
            const hydrated = project(document, projection);
            if (hydrated.tokenVersion === undefined && isSelected(projection, "tokenVersion")) hydrated.tokenVersion = 0;
            return hydrated;
        },
        findOne: (filter, projection) => ({
            lean: async () => {
                await yieldToOthers();
                counts.findOne++;
                hooks.beforeFindOne?.();
                const document = [...documents.values()].find((candidate) => matches(candidate, filter));
                return document ? project(document, projection) : null;
            },
        }),
        updateOne: async (filter, update) => {
            await yieldToOthers();
            counts.updateOne++;
            hooks.beforeUpdate?.();
            const document = [...documents.values()].find((candidate) => matches(candidate, filter));
            writes.push({filter: clone(filter), update: clone(update), matched: Boolean(document)});
            if (!document) return {matchedCount: 0, modifiedCount: 0};
            const before = JSON.stringify(document);
            applyUpdate(document, update);
            return {matchedCount: 1, modifiedCount: JSON.stringify(document) === before ? 0 : 1};
        },
        /* A söprés így olvas: `for await (… of Users.find(filter, projection).lean())` — a valódi
           lekérdezés kurzoron át, dokumentumonként ad. */
        find: (filter, projection) => ({
            lean: () => ({
                async* [Symbol.asyncIterator]() {
                    for (const document of documents.values()) {
                        await yieldToOthers();
                        if (matches(document, filter)) yield project(document, projection);
                    }
                },
            }),
        }),
    };

    function reset() {
        documents.clear();
        writes.length = 0;
        counts.findOne = 0;
        counts.updateOne = 0;
        hooks.beforeFindOne = null;
        hooks.beforeUpdate = null;
    }

    return {Users, documents, writes, counts, hooks, reset};
}

module.exports = {userStore};
