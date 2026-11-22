/* ÉLETJEL A MONITOROZÁSNAK (/health): válaszol-e az app, és eléri-e az adatbázisát.

   SZÁNDÉKOSAN hitelesítés nélküli: épp akkor kell válaszolnia, amikor baj van, és egy figyelő
   eszköznek nincs tokenje (a mienk: deploy/health-check.sh). Cserébe semmi olyat nem árul el, amit
   egy kívülálló ne tudna kikövetkeztetni abból, hogy az app válaszol-e. A hiba RÉSZLETE korábban
   benne volt a válaszban (error.message) - az már a belső működésről beszélt, ezért csak a naplóba
   megy. Ugyanezért a kapcsolat állapotának neve (connecting, disconnected) is csak a naplóba kerül.

   A KAPCSOLAT ÁLLAPOTA A PING ELŐTT. Az app a portját a kapcsolat ELŐTT nyitja meg (a kettő
   párhuzamosan indul, l. app.js), és amíg a kapcsolat fel nem állt, a `connection.db` nem létezik.
   Korábban a kezelő ilyenkor is pingelt: a `db.admin()` TypeError-t dobott, a catch a helyes 503-at
   adta, a naplóba viszont egy programhibának látszó TypeError került, veremmel, a valódi ok (nincs
   kapcsolat) helyett. MÉRVE: élesben, közvetlenül egy újraindítás után. Ha a
   kapcsolat el sem készül (pl. nem indul a FerretDB), a percenkénti életjel
   percenként ezt írta volna, épp akkor, amikor a pontos ok kell. Ezért kapcsolat nélkül azonnal 503
   megy, és egy sor, ami az állapotot nevezi meg - verem nélkül, mert nincs hiba, amit le kellene írni.
   Pingelni csak élő kapcsolaton pingelünk; ha az nem felel, az továbbra is a hibájával kerül a naplóba.

   ⚠ NEM `db?.admin()`. Egysoros javításnak látszik, de kapcsolat nélkül a kifejezés értéke
   `undefined`, amire az `await` nem dob: a válasz 200 „ok" lenne adatbázis nélkül, és az életjel soha
   nem indítaná újra az elromlott appot.

   A KAPCSOLATOT PARAMÉTERKÉNT kapja (az app.js a `mongoose.connection`-t adja), hogy a teszt egy
   álkapcsolattal kiválthassa: az app.js betöltéskor kapcsolódik és portot nyit, ott a kezelő nem
   tesztelhető (health.test.js). */
const {ConnectionStates} = require("mongoose");
const {logError, logProblem} = require("./log");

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
        const state = connection.readyState;
        if (state !== ConnectionStates.connected) {
            logProblem(`Health: nincs adatbázis-kapcsolat (${ConnectionStates[state] ?? state})`);
            return response.status(503).json(DEGRADED);
        }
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
