import {configDefaults, defineConfig, mergeConfig} from 'vitest/config'
import {playwright} from '@vitest/browser-playwright'
import viteConfig from './vite.config.js'

/* A TESZTEK BEÁLLÍTÁSA - külön fájlban, nem a vite.config.js-ben.

   Az ok mérhető: a böngésző-projekt meghajtója (@vitest/browser-playwright) betöltéskor
   magával húzza a Vitest Node-oldali részét. Ha a vite.config.js importálná, MINDEN
   `vite build` és dev-szerver-indítás ezt is betöltené: a Pi-n 1,4-2,5 s a `vitest/config`
   0,8 s-ával szemben (mérve, 2026-10-23). A Vite csak a vite.config.js-t olvassa, a Vitest
   ezt a fájlt; a mergeConfig a kettőt összefésüli, így a pluginok és a `define` a
   tesztekben is ugyanazok, mint a buildben. */

/* A VALÓDI BÖNGÉSZŐT IGÉNYLŐ tesztek névjele. A jsdom-projekt ezeket kihagyja, és CSAK a
   böngészős projekt futtatja őket: egy tesztfájl vagy jsdom-ban fut, vagy valódi böngészőkben. */
const BROWSER_TESTS = 'src/**/*.browser.test.ts'

export default mergeConfig(viteConfig, defineConfig({
  test: {
    globals: true,
    /* A TESZTEK KÖRNYEZETE ITT DŐL EL, nem a fejlesztő gépén álló .env-ben. Az
       env-fájlok gépspecifikusak és gitignore-oltak, tehát a CI-ban nincs .env:
       a VITE_BACKEND ott `undefined` volna, itthon meg a Pi címe - a tesztek
       futásának pedig nem szabad ezen múlnia. Az üres string ugyanaz az érték,
       amivel az éles build fut (relatív URL-ek), és a backendUrl.ts induláskori
       ellenőrzésének is megfelel. */
    env: {VITE_BACKEND: ''},
    /* A vitest alapértelmezett 5 másodperces ESET-határa ezen a gépen kevés.
       A tesztfájlok a Pi négy magján PÁRHUZAMOSAN futnak, és a legnehezebb
       eseteink (teljes szerkesztő-render + karakterenként szimulált gépelés)
       magukban is 2-3 másodpercesek - terhelés alatt ez átcsúszik 5 fölé, és a
       futás időtúllépéssel bukik, holott a kód hibátlan. Ez a fajta bukás a
       legrosszabb helyen jön elő: a CI-ben, egy tőle független változtatás
       ürügyén, és a hibaüzenete semmit nem árul el arról, mi a valódi baj.

       15 s bőven a leglassabb valós esetünk fölött van, de VÉGES: egy tényleg
       beragadt teszt (elmaradt await, sosem teljesülő promise) továbbra is
       elhasal - csak nem fagyasztja be a futást. */
    testTimeout: 15000,
    /* KÉT PROJEKT, két környezet. Az `extends: true` a fenti közös beállításokat (és a
       vite.config.js pluginjait) mindkettőnek átadja. */
    projects: [
      {
        extends: true,
        test: {
          /* A tesztek többsége böngésző nélkül fut: a jsdom egy JavaScriptben megírt,
             "papírmasé" DOM - van benne document, elemek, események, de nincs
             tényleges megjelenítés. Gyors, és a felület logikájához elég. Amit NEM
             tud (mérve, 2026-10-22): IndexedDB, Web Locks, biztonságos kontextus,
             natív base64 - a WebCrypto pedig a Node-é, nem a böngészőé. */
          name: 'jsdom',
          environment: 'jsdom',
          // A kiterjesztés itt BE VAN DRÓTOZVA (a Vitest nem oldja fel magától): ha a
          // setup fájl kiterjesztést vált, ezt a sort is át kell írni. Szerencsére
          // hangosan bukik - "cannot find module" -, nem némán hagyja ki a setupot.
          setupFiles: './src/test/setup.tsx',
          // Az `exclude` a Vitest alaplistáját CSERÉLI, nem bővíti - ezért kell elé.
          exclude: [...configDefaults.exclude, BROWSER_TESTS],
        },
      },
      {
        extends: true,
        test: {
          /* VALÓDI BÖNGÉSZŐK. Annak a kódnak a tesztjei kerülnek ide, amelynél maga a
             környezet a kérdés: natív base64, WebCrypto, IndexedDB. Minden fájl MINDEGYIK
             motorban lefut (`instances`): a Chromiumban (a Chrome, az Edge és az Androidos Chrome
             motorja - a fő célkészülék), a Firefoxban és a WebKitben (a Safari motorja; iPhone-on
             minden böngésző ezt használja), mert az app nem csak egy böngészőre készül, és a motorok
             ugyanazt a szabványt sem mindig egyformán valósítják meg (MÉRVE 2026-11-26: a Firefox
             157-ben nincs `writingSuggestions`, l. indexHtml.browser.test.ts). Ami csak egy motorban
             mérhető (a Chrome fejlesztői protokollja, CDP), az a többiben kimondott indokkal kimarad.

             A WebKit itt a Playwright Linuxra fordított kiadása: a Safari motorja, de nem maga a
             Safari - ami az Apple saját rétege a motor fölött, az ebben nem mérhető.

             A Playwright (böngésző-vezérlő könyvtár) indítja őket fej nélkül; a Vitest a
             tesztlapot `localhost`-ról szolgálja ki, ami biztonságos kontextus, tehát a WebCrypto
             él. A böngészőket a `playwright` csomag verziójához illő kiadásban külön kell
             letölteni (`npx playwright install --only-shell chromium firefox webkit`, l. ci.yml); a
             WebKit Linuxon rendszer-könyvtárakat is kér (a CI-ban a `--with-deps` teszi fel). Ára:
             a böngészők indulása futásonként néhány másodperc. */
          name: 'browser',
          include: [BROWSER_TESTS],
          /* A FÁJLOK EGYMÁS UTÁN FUTNAK. A böngészős tesztfájlok egy originen (a Vitest
             `localhost`-os címén) osztoznak, tehát közös az IndexedDB-névterük, a kvótájuk és a
             Web Locks zárjaik. A tesztek saját, egyedi nevű adatbázist és zárat használnak, de
             van, ami az EGÉSZ originre szól: a kvóta szűkítése és az oldal adatainak törlése
             (sync/idb.browser.test.ts). Párhuzamosan ez egy másik fájl írását is elbuktatná -
             véletlenszerűen, a futás időzítésétől függően. */
          fileParallelism: false,
          /* AZ EGYSZERI LAP-ÚJRATÖLTÉS. A Vite a függőségeket (npm-csomagokat) egyszer összecsomagolja, és
             gyorsítótárban tartja. Ha egy új böngészős teszt olyan csomagot hoz be, ami a meglévő
             gyorsítótárból hiányzik, az első futás közben veszi észre, és a lapot egyszer újratölti
             ("Vite unexpectedly reloaded a test"); a következő futás már a bővített gyorsítótárral megy.
             Üres gyorsítótárral (a CI így indul) a Vite induláskor végignézi a tesztfájlokat, és nem tölt
             újra (MÉRVE 2026-12-01). Ezért nincs kézi `optimizeDeps.include` lista: az csak elavulna. */
          /* A közös egyenlőség-vizsgáló (a privát állapotú osztályok csapdája ellen) itt is kell; a
             jsdom-projekt setup.tsx-e importálja, ez a projekt csak ezt az egyet tölti be. */
          setupFiles: './src/test/equality.ts',
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            /* A böngésző-mód alapból képernyőképet ment a bukott tesztről, a tesztfájl
               mellé (`__screenshots__`). A mi böngészős tesztjeinknek nincs felülete, a
               kép csak a munkafát szemetelné. */
            screenshotFailures: false,
            instances: [{browser: 'chromium'}, {browser: 'firefox'}, {browser: 'webkit'}],
          },
        },
      },
    ],
  },
}))
