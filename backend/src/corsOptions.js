/* A CORS BEÁLLÍTÁSA — csak a fejlesztői felálláshoz (a Vite dev szerver külön porton fut; élesben
   azonos origin, CORS nélkül). A névszerinti lista és a süti indoklása az app.js-ben.

   A `Sync-Next` fejlécet KI KELL TENNI: egy kereszt-originű válasz egyedi fejlécét a böngésző a
   JavaScriptnek csak akkor mutatja meg, ha a szerver az `Access-Control-Expose-Headers`-ben
   felsorolja (a CORS „biztonságos" fejléc-listáján kívül minden rejtve marad). Nélküle a
   szinkron lap-átfedése fejlesztésben NÉMÁN nem működne — a kliens nem látná a következő kurzort. */
const {SYNC_NEXT_HEADER} = require("./syncCursor");

const corsOptions = (origins) => ({origin: origins, credentials: true, exposedHeaders: [SYNC_NEXT_HEADER]});

module.exports = {corsOptions};
