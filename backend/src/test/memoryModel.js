/* MEMÓRIABELI MODELL a sorszám-tesztekhez — a Mongo-lekérdezéseknek AZT a részhalmazát
   hajtja végre, amit az ordering.js és az írás-segédek használnak.

   MIÉRT VÉGREHAJTÓ, és nem csak jegyzetelő pótlék. A hely-számítás (ordering.js)
   lekérdezések SOROZATA: horgony-olvasás, ablak, „van-e túl?", újraosztás. Ha a teszt
   csak azt nézné, MILYEN lekérdezés megy ki, a kód szerkezetét rögzítené, nem a
   helyességét. Itt a lekérdezések TÉNYLEG lefutnak egy listán, és a teszt az
   EREDMÉNYT kéri számon: a lista sorrendjét.

   A pótlék az én művem, tehát tévedhet: ugyanez a próba valódi FerretDB-n is lefut
   (eldobható adatbázisban, a repón kívüli ellenőrző szkripttel — l. E2EE.md 6.6 F3-0).

   NEM tesztfájl (nincs `.test.` a nevében), így a `node --test` nem futtatja
   önmagában; a tesztek importálják, mint a test/authStub.js-t. */

const ops = {
    $gte: (value, bound) => value >= bound,
    $gt: (value, bound) => value > bound,
    $lte: (value, bound) => value <= bound,
    $lt: (value, bound) => value < bound,
    $ne: (value, bound) => String(value) !== String(bound),
};

/* Egy dokumentum illeszkedik-e a szűrőre. A szűrő mezői: egyenlőség (a `user`), vagy
   operátoros objektum ({$gte, $lte…}, {$ne}). Ismeretlen operátor: HIBA, nem csendes
   „illeszkedik" — különben egy új lekérdezés-alak észrevétlenül mindent visszaadna. */
function matches(document, filter) {
    return Object.entries(filter).every(([field, condition]) => {
        const value = document[field];
        if (condition !== null && typeof condition === "object" && !Array.isArray(condition)) {
            return Object.entries(condition).every(([operator, bound]) => {
                if (!ops[operator]) throw new Error(`A memóriamodell nem ismeri: ${operator}`);
                if (value === undefined) return operator === "$ne";
                return ops[operator](value, bound);
            });
        }
        return String(value) === String(condition);
    });
}

/* A vetítés (projection) — a Mongo szabálya szerint: a felsorolt mezők, és az `_id`
   ALAPBÓL MINDIG, hacsak a vetítés kimondottan ki nem zárja (`_id: 0`). Egy `{user: 1,
   order: 1}` vetítés tehát azonosítót is ad — a pótlék korábban nem adott, és egy így
   olvasó kód (scripts/spread-ordering.js) azonosító nélkül írt volna, csak a teszten. */
function project(document, projection) {
    const fields = Object.keys(projection).filter((field) => projection[field]);
    const withId = projection._id === undefined || Boolean(projection._id);
    const keys = withId && !fields.includes("_id") ? ["_id", ...fields] : fields;
    return Object.fromEntries(keys.map((field) => [field, document[field]]));
}

const compareBy = (spec) => (first, second) => {
    for (const [field, direction] of Object.entries(spec)) {
        const a = field === "_id" ? String(first[field]) : first[field];
        const b = field === "_id" ? String(second[field]) : second[field];
        if (a < b) return -direction;
        if (a > b) return direction;
    }
    return 0;
};

/**
 * @param documents  kezdő dokumentumok ({_id, user, order, …})
 * @returns a modell — `documents` a ÉLŐ állapot, `queries` a lekérdezések naplója
 */
/* `schemaPaths` (opcionális): a séma mezői. Ha megadjuk, a bulkWrite a Mongoose `strict`
   viselkedését utánozza — a sémán kívüli mező `$set`-jét és `$unset`-jét CSENDBEN eldobja,
   hacsak a hívó `{strict: false}`-t nem ad (MÉRVE 2026-10-05, mongoose 8.24, valódi FerretDB-n:
   a sémából kikerült `updatedAt` `$unset`-je alapból hatástalan volt). Megadás nélkül a pótlék
   mindent végrehajt, mint eddig. */
function memoryModel(documents = [], {exportName = "quotes", modelName = "Memory", itemQuota = 500000, schemaPaths = null} = {}) {
    const state = documents.map((document) => ({...document}));
    const queries = [];

    function find(filter = {}, projection = null) {
        let sortSpec = null, limitCount = null;
        const query = {
            sort(spec) { sortSpec = spec; return query; },
            limit(count) { limitCount = count; return query; },
            select() { return query; },
            async lean() {
                queries.push({filter, sort: sortSpec, limit: limitCount});
                let rows = state.filter((document) => matches(document, filter));
                if (sortSpec) rows = [...rows].sort(compareBy(sortSpec));
                if (limitCount !== null) rows = rows.slice(0, limitCount);
                return rows.map((document) => (projection ? project(document, projection) : {...document}));
            },
        };
        return query;
    }

    function Model(data) { Object.assign(this, data); }
    Object.assign(Model, {
        /* A nyilatkozatok, amiket a valódi modellek tesznek magukról: a mentés neve (a
           változás-számláló kulcsa is), a modell neve (naplóhoz), az elem-kvóta. */
        exportName,
        modelName,
        itemQuota,
        state,
        queries,
        find,
        findById: async (id) => state.find((document) => String(document._id) === String(id)) ?? null,
        countDocuments: async (filter) => state.filter((document) => matches(document, filter)).length,
        exists: async (filter) => {
            queries.push({filter, exists: true});
            const hit = state.find((document) => matches(document, filter));
            return hit ? {_id: hit._id} : null;
        },
        findByIdAndUpdate: async (id, update) => {
            const document = state.find((item) => String(item._id) === String(id));
            if (document) Object.assign(document, update);
            return document ?? null;
        },
        findByIdAndDelete: async (id) => {
            const index = state.findIndex((document) => String(document._id) === String(id));
            return index === -1 ? null : state.splice(index, 1)[0];
        },
        /* Rendezett bulkWrite: a műveletek SORBAN futnak. A `failAfter` horoggal egy
           félbeszakadás utánozható: ennyi művelet után a többit eldobja és hibát dob. A `$set`
           és az `$unset` fut le; más operátor HIBA, nem csendes kihagyás (l. matches). */
        failAfter: null,
        bulkWrite: async (operations, options) => {
            const strict = schemaPaths !== null && options?.strict !== false;
            const allowed = (field) => !strict || schemaPaths.includes(field);
            for (const [index, {updateOne}] of operations.entries()) {
                if (Model.failAfter !== null && index >= Model.failAfter) throw new Error("félbeszakadt");
                const unknown = Object.keys(updateOne.update).filter((operator) => !["$set", "$unset"].includes(operator));
                if (unknown.length > 0) throw new Error(`A memóriamodell nem ismeri: ${unknown.join(", ")}`);
                const document = state.find((item) => matches(item, updateOne.filter));
                if (!document) continue;
                for (const [field, value] of Object.entries(updateOne.update.$set ?? {})) if (allowed(field)) document[field] = value;
                for (const field of Object.keys(updateOne.update.$unset ?? {})) if (allowed(field)) delete document[field];
            }
        },
    });
    Model.prototype.save = async function () {
        if (state.some((document) => String(document._id) === String(this._id))) {
            throw Object.assign(new Error("E11000 duplicate key"), {code: 11000});
        }
        state.push({...this});
        return this;
    };
    return Model;
}

/* A lista a tárolt kulcs szerint, (order, _id) — a teszt ebből olvassa ki a sorrendet. */
const listOf = (Model, user) => [...Model.state]
    .filter((document) => !user || document.user === user)
    .sort(compareBy({order: 1, _id: 1}))
    .map((document) => String(document._id));

module.exports = {memoryModel, listOf};
