/* A FUTÓ SZERVER VÍZJELE — egyetlen példány, a környezetből beállítva (l. counterWatermark.js).

   A `STATE_DIR` az állapot-könyvtár (élesben a systemd egység StateDirectory-ja). Nélküle — a
   fejlesztés, a tesztek és a kézi szkriptek alatt — a vízjel CSENDBEN kimarad: extra réteg, a
   szinkron saját regresszió-észlelése és a kézi szkript attól még véd. A szkriptek (pl. az
   átállító) a notes.service LEÁLLÍTÁSA után futnak: amit ők léptetnek, azt a következő indulás
   nagyobbnak látja — az nem visszaesés. */
const {createWatermark} = require("./counterWatermark");
const {rotateGeneration} = require("./syncGeneration");
const {logInfo, logProblem} = require("./log");

module.exports = createWatermark({
    stateDir: process.env.STATE_DIR || null,
    rotate: rotateGeneration,
    log: {info: logInfo, problem: logProblem},
});
