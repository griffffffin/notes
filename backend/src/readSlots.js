/* KÖZÖS OLVASÁSI HELYEK — a szerveren egyszerre legfeljebb `max` szinkron-olvasás fut, az
   összes fiókot együtt számolva (a user döntése, 2026-10-05: a „globális plafon").

   MIÉRT. Egy fiók szinkron-olvasásai a felhasználónkénti zár alatt egymás után futnak — de sok
   fiók egyszerre (például egy visszaállítás után, amikor mindenki újraszinkronizál) a gép
   minden magját lefoglalhatná, és az írások várnának. A plafon a szinkronnak legfeljebb `max`
   párhuzamos adatbázis-olvasást ad; a többi mag az írásoké és a többi kérésé marad.

   NEM SAJÁTÍTHATJA KI EGY FIÓK: a helyet a hívó a felhasználónkénti záron BELÜL kéri
   (controllers/sync.js), tehát egy fiók egyszerre legfeljebb EGY helyet foglal — a többi fiók
   kérései akkor is sorra kerülnek, ha az egyik fiók folyamatosan szinkronizál.

   FIFO, ÁTADÁSSAL: a felszabaduló helyet a sor ELSŐ várakozója kapja meg közvetlenül — egy
   közben érkező új kérés nem előzheti meg (ha a hely előbb „szabad" lenne, és csak utána ébredne
   a várakozó, egy friss kérés becsúszhatna, és a sor végén állók kiéheznének). */

/** @param max egyszerre ennyi feladat futhat */
function createSlots(max) {
    if (!Number.isSafeInteger(max) || max < 1) throw new Error("createSlots: érvénytelen max");
    let active = 0;
    const queue = [];

    /** Lefuttatja a feladatot, amint hely van — a hibája a hívóé, a helyet akkor is elengedi. */
    async function run(task) {
        if (active < max) active++;
        else await new Promise((resolve) => queue.push(resolve));   // a hely ÁTADVA jön (active nem változik)
        try {
            return await task();
        } finally {
            const next = queue.shift();
            if (next) next();
            else active--;
        }
    }
    // CSAK A TESZTNEK: futók és várakozók száma.
    run.state = () => ({active, waiting: queue.length});
    return run;
}

module.exports = {createSlots};
