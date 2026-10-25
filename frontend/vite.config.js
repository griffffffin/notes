import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  /* A react-tooltip a CORE stílusát futásidőben egy <style>-ba injektálná; a CSP
     style-src-elem 'self'-je ezt (redundáns, mert a CSS a bundle-ölt <link>-ben
     is ott van) blokkolná, néma jogsértést hagyva. A kikapcsoló feltétele:
     `typeof process !== "undefined" && process.env.REACT_TOOLTIP_DISABLE_CORE_STYLES`.
     A KETTŐ KÜLÖN eszközt igényel, és EGYÜTT kell mindkettő (mérve):
       - a `define` a flag-tokent fordításkor igazra cseréli (a Vite különben
         falsyra cserélné),
       - a src/reactTooltipEnv.ts runtime-shim a `typeof process`-t teszi
         definiálttá (a define ezt nem tudja).
     Külön-külön egyik sem elég. */
  define: {
    'process.env.REACT_TOOLTIP_DISABLE_CORE_STYLES': '"true"',
    'process.env.REACT_TOOLTIP_DISABLE_BASE_STYLES': '"true"',
  },
  server: {
    // a dev szerver a helyi hálózaton is elérhető legyen (a Pi-n fut,
    // a böngésző egy másik gépen), ne csak localhost-on
    host: true,
  },
  build: {
    /* Az alap 4 kB-os küszöb fölötti assetek külön fájlba kerülnének, amit a
       böngésző csak a komponens kirajzolásakor tölt le - az ikonok későn,
       "bevillanva" jelennének meg. A mi legnagyobb ikonunk az optimalizált
       szem-SVG (6,4 kB), ezért a küszöb 8 kB: így minden ikon a bundle része
       lesz (data URI), nincs értük külön kérés, és nem kell <link rel="preload">
       kerülőút sem. A bundle ~9 kB-tal nő - elhanyagolható. */
    assetsInlineLimit: 8192,
    // Source map az éles buildhez: enélkül a böngészőkonzol hibái a minifikált
    // kódra mutatnak (index-B7v.js:1:48211), ami használhatatlan. Ezzel a
    // valódi forrásfájlra és sorszámra vezet vissza.
    // Ára: a forráskód böngészőből visszafejthető - nálunk ez nem gond, a repo
    // publikus lesz. (Zárt forrású projektnél ez tudatos döntést igényelne.)
    sourcemap: true,
  },
  // A tesztek beállítása külön fájlban él (vitest.config.js) - az okát ott írtuk le.
})
