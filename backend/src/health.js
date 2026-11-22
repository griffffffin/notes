/* ÉLETJEL A MONITOROZÁSNAK (/health): válaszol-e az app, és eléri-e az adatbázisát.

   SZÁNDÉKOSAN hitelesítés nélküli: épp akkor kell válaszolnia, amikor baj van, és egy figyelő
   eszköznek nincs tokenje (a mienk: deploy/health-check.sh). Cserébe semmi olyat nem árul el, amit
   egy kívülálló ne tudna kikövetkeztetni abból, hogy az app válaszol-e. A hiba RÉSZLETE korábban
   benne volt a válaszban (error.message) - az már a belső működésről beszélt, ezért csak a naplóba
   megy.

   A KAPCSOLATOT PARAMÉTERKÉNT kapja (az app.js a `mongoose.connection`-t adja), hogy a teszt egy
   álkapcsolattal kiválthassa: az app.js betöltéskor kapcsolódik és portot nyit, ott a kezelő nem
   tesztelhető (health.test.js). */
const {logError} = require("./log");

/* A `status` NEM maradhat "ok", ha az adatbázis nem válaszol (az átvizsgálás találata, 2026-08-18):
   a válasz korábban egyszerre mondta a 503-at és azt, hogy minden rendben. A mi figyelőnk a
   HTTP-kódot nézi (deploy/health-check.sh, `%{http_code}`), de egy másik eszköz (vagy egy ember) a
   törzset olvasva pont az ellenkezőjét hinné a valóságnak. Az app maga válaszol, az adatbázisa
   viszont nem: ez a "degraded". */
const HEALTHY = {status: "ok", database: "ok"};
const DEGRADED = {status: "degraded", database: "unreachable"};

/** A /health kezelője a megadott Mongoose-kapcsolathoz. */
function healthHandler(connection) {
    return async (request, response) => {
        try {
            await connection.db.admin().ping();
            response.json(HEALTHY);
        } catch (error) {
            logError("Health: az adatbázis nem válaszol", error);
            response.status(503).json(DEGRADED);
        }
    };
}

module.exports = {healthHandler};
