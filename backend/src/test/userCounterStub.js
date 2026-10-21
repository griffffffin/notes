/* A FELHASZNÁLÓ VÁLTOZÁS-SZÁMLÁLÓJÁNAK pótléka a tesztekhez — a valódi Users modell
   helyett, PONTOSAN azzal a hívással, amit a changes.js használ: `findOneAndUpdate` egy
   `$inc`-kel a `changes.<szekció>` útvonalon (és a szándék-napló `$set`/`$unset`-jével a
   `pendingDeletes`-en), `{new: true, lean: true}`-val, és a felhasználó új állapota a válasz
   (`{_id, changes, pendingDeletes}`); valamint a sírkő-padló `$max`-a (`updateOne`, deletions.js).

   MIÉRT KÖZÖS ÉS VÉGREHAJTÓ. Korábban minden tesztfájl a saját kézi `updateOne`-pótlékát
   írta, és mind `{matchedCount: 1}`-et adott vissza — egy számot, amit a valódi kód sosem
   kapott volna meg más alakban. Mióta a számláló ÉRTÉKE is számít (ez lesz a dokumentum
   `seq`-je, l. changes.js), a pótléknak tényleg számolnia kell, felhasználónként és
   szekciónként: így a tesztben kapott seq-ek valódiak — egyediek és növekvők —, és a teszt
   ellenőrizheti őket.

   A VALÓSÁGOT TÜKRÖZI, nem talál ki saját alakot: ismeretlen operátorra vagy más útvonalra
   HIBÁT dob (l. a mock-must-mirror-reality elvet) — egy jövőbeli, más alakú hívás így nem
   csúszik át észrevétlenül egy túl engedékeny pótlékon.

   NEM tesztfájl (nincs `.test.` a nevében), így a `node --test` nem futtatja önmagában; a
   tesztek importálják, mint a test/memoryModel.js-t. */

/**
 * @param options.knownUsers  ha megadva, csak ezekre az azonosítókra talál felhasználót (a
 *                            többire null — mint a valódi parancs egy nem létező fiókra)
 * @param options.onBump      minden léptetésnél meghívódik: ({user, key, amount, value})
 * @returns a Users modell számláló-része; a `counters` az élő állapot
 */
function userCounterStub({knownUsers = null, onBump = () => undefined} = {}) {
    const counters = new Map();   // felhasználó → {szekció: érték}
    const pending = new Map();    // felhasználó → {"<szekció>:<azonosító>": true} (szándék-napló)
    const floors = new Map();     // felhasználó → {szekció: padló}
    const generations = new Map(); // felhasználó → {szekció: generáció}
    const known = (user) => knownUsers === null || knownUsers.includes(user);

    // Egy `<előtag>.<kulcs>` útvonal kulcsa — más előtagú útvonal HIBA (a valóság tükre).
    const keyOf = (path, prefix) => {
        if (!path.startsWith(prefix + ".")) throw new Error(`userCounterStub: váratlan útvonal: ${path}`);
        return path.slice(prefix.length + 1);
    };

    async function findOneAndUpdate(filter, update, options) {
        const user = String(filter?._id);
        const unknownOperators = Object.keys(update ?? {}).filter((operator) => !["$inc", "$set", "$unset"].includes(operator));
        const increments = Object.entries(update?.$inc ?? {});
        if (increments.length !== 1 || unknownOperators.length > 0) {
            throw new Error(`userCounterStub: váratlan hívás-alak: ${JSON.stringify(update)}`);
        }
        if (options?.new !== true || options?.lean !== true) {
            throw new Error(`userCounterStub: a changes.js {new: true, lean: true}-val hív — kaptam: ${JSON.stringify(options)}`);
        }
        const [path, amount] = increments[0];
        const section = keyOf(path, "changes");
        const sets = Object.keys(update.$set ?? {}).map((entry) => keyOf(entry, "pendingDeletes"));
        const unsets = Object.keys(update.$unset ?? {}).map((entry) => keyOf(entry, "pendingDeletes"));
        if (!known(user)) return null;

        const current = counters.get(user) ?? {};
        const value = (current[section] ?? 0) + amount;
        counters.set(user, {...current, [section]: value});
        const marks = {...pending.get(user)};
        for (const entry of sets) marks[entry] = true;
        for (const entry of unsets) delete marks[entry];
        pending.set(user, marks);
        onBump({user, key: path, amount, value, set: sets, unset: unsets});
        return {_id: user, changes: {...counters.get(user)}, pendingDeletes: {...marks}};
    }

    /* A sírkő-padló emelése (deletions.js): `$max` a `syncFloors.<szekció>` útvonalon; és a
       szinkron-generáció forgatása (syncGeneration.js): `$set` a `syncGenerations.<szekció>`-n. */
    async function updateOne(filter, update) {
        const user = String(filter?._id);
        const unknownOperators = Object.keys(update ?? {}).filter((operator) => !["$max", "$set"].includes(operator));
        if (unknownOperators.length > 0) throw new Error(`userCounterStub: váratlan hívás-alak: ${JSON.stringify(update)}`);
        const raises = Object.entries(update.$max ?? {}).map(([path, value]) => [keyOf(path, "syncFloors"), value]);
        const sets = Object.entries(update.$set ?? {}).map(([path, value]) => [keyOf(path, "syncGenerations"), value]);
        if (!known(user)) return {matchedCount: 0};
        const currentFloors = {...floors.get(user)};
        for (const [section, value] of raises) currentFloors[section] = Math.max(currentFloors[section] ?? 0, value);
        floors.set(user, currentFloors);
        generations.set(user, {...generations.get(user), ...Object.fromEntries(sets)});
        return {matchedCount: 1};
    }

    /* A felhasználó olvasása — ahogy az auth (`await Users.findById(id)`) és a szinkron
       (`Users.findById(id, projection).lean()`) kéri: egy ígéret, aminek `lean()`-je is van. Az
       auth a `tokenVersion`-t nézi (0, mint a mező nélkül született fiókon), a szinkron a
       számlálót, a padlót, a szándék-naplót és a generációt. */
    function findById(id) {
        const user = String(id);
        const document = known(user) ? {
            _id: user, name: "teszt", tokenVersion: 0,
            changes: {...counters.get(user)}, pendingDeletes: {...pending.get(user)},
            syncFloors: {...floors.get(user)}, syncGenerations: {...generations.get(user)},
        } : null;
        const result = Promise.resolve(document);
        result.lean = () => Promise.resolve(document);
        return result;
    }

    return {counters, pending, floors, generations, findOneAndUpdate, updateOne, findById};
}

module.exports = {userCounterStub};
