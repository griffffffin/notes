/* EGYIDEJŰSÉGI PLAFON — egy hívótól egyszerre legfeljebb `max` kérés lehet úton.

   MIÉRT NEM ELÉG A KÉRÉS-KORLÁT (rateLimit.js). Az azt fogja, hány kérés jön egy IDŐABLAKBAN;
   ez azt, hány FUT EGYSZERRE. A szinkron egy fiók olvasásait a felhasználónkénti zár alatt
   egymás után futtatja (userLock.js) — a zár előtti sor viszont korlát nélkül nőhetne: minden
   várakozó kérés egy nyitott kapcsolat és egy kérés-objektum a memóriában. Egy ellopott token
   ezrével sorba állíthatná őket. A plafon a sort korlátozza; a fölötte érkező 429-et kap, és el
   sem jut a zárig.

   A KÉRÉST A VÁLASZ VÉGÉIG számolja (`finish`), és a félbeszakadt kapcsolatnál is elengedi
   (`close`) — a kettő közül az elsőnél, egyszer. A térkép nem nőhet: a nullára fogyó hívó
   bejegyzése törlődik.

   A KULCS a hívó azonosítója (`keyOf`, a szinkronnál a tokenből vett userId). A megengedő
   „kulcs nélkül átengedem" ág nem létezik: a kulcsfüggvénynek mindig konkrét kulcsot kell adnia. */

/**
 * @param options.max      ennyi kérés lehet úton hívónként
 * @param options.message  a 429 válasz szövege (a felhasználónak szól)
 * @param options.keyOf    (request) => a hívó kulcsa
 */
function concurrencyLimit({max, message, keyOf}) {
    if (!Number.isSafeInteger(max) || max < 1) throw new Error("concurrencyLimit: érvénytelen max");
    const active = new Map();

    const middleware = (request, response, next) => {
        const key = keyOf(request);
        const count = active.get(key) ?? 0;
        if (count >= max) {
            response.set("Retry-After", "1");
            return response.status(429).json(message);
        }
        active.set(key, count + 1);
        let released = false;
        const release = () => {
            if (released) return;
            released = true;
            const left = (active.get(key) ?? 1) - 1;
            if (left > 0) active.set(key, left);
            else active.delete(key);
        };
        response.on("finish", release);
        response.on("close", release);
        next();
    };
    /* CSAK A TESZTNEK: hány hívónak van épp úton lévő kérése — a térkép növekedése másképp
       nem megfigyelhető (l. a userLock.js lockedUsers-ének indoklását). */
    middleware.activeCallers = () => active.size;
    return middleware;
}

module.exports = concurrencyLimit;
