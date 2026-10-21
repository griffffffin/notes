/* A FELHASZNÁLÓ VÁLTOZÁS-SZÁMLÁLÓJÁNAK pótléka a tesztekhez — a valódi Users modell
   helyett, PONTOSAN azzal a hívással, amit a changes.js használ: `findOneAndUpdate` egy
   `$inc`-kel a `changes.<szekció>` útvonalon, `{new: true, lean: true}`-val, és a felhasználó
   új állapota a válasz (`{_id, changes}`).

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

    async function findOneAndUpdate(filter, update, options) {
        const user = String(filter?._id);
        const entries = Object.entries(update?.$inc ?? {});
        const unknownOperators = Object.keys(update ?? {}).filter((operator) => operator !== "$inc");
        if (entries.length !== 1 || unknownOperators.length > 0 || !entries[0][0].startsWith("changes.")) {
            throw new Error(`userCounterStub: váratlan hívás-alak: ${JSON.stringify(update)}`);
        }
        if (options?.new !== true || options?.lean !== true) {
            throw new Error(`userCounterStub: a changes.js {new: true, lean: true}-val hív — kaptam: ${JSON.stringify(options)}`);
        }
        if (knownUsers !== null && !knownUsers.includes(user)) return null;

        const [path, amount] = entries[0];
        const section = path.slice("changes.".length);
        const current = counters.get(user) ?? {};
        const value = (current[section] ?? 0) + amount;
        counters.set(user, {...current, [section]: value});
        onBump({user, key: path, amount, value});
        return {_id: user, changes: {...counters.get(user)}};
    }

    return {counters, findOneAndUpdate};
}

module.exports = {userCounterStub};
