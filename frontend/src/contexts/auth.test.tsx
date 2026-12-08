import {act, render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import type {AxiosResponse} from "axios";
import {useState} from "react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {AuthProvider} from "./auth";
import {useAuth} from "./auth-context";
import {axiosResponse} from "../test/axiosResponse";
import {ENDPOINTS} from "../endpoints";
import {sessionSchema, quoteListSchema} from "../types/api";
import {parseResponse} from "../contractFault";
import {ACTIVITY_EVENTS, IDLE_LOGOUT_MS} from "../idle";
import {registerPendingSave} from "../pendingSave";
import {hasDraftKey} from "../draftCrypto";
import {reloadToRoot} from "../reload";
import {lastBrowserActivity, noteActivity, restartActivityClock} from "../browserActivity";
import {until} from "../test/realTime";
import type {SessionSignal} from "../sessionBroadcast";

/* Az axios AUTOMOCKOLVA: a modul minden exportja kémmé válik, tehát valódi
   hálózat nincs, de az AuthProvider (és benne a handleAxios) a maga teljes
   valójában fut - épp az a vizsgálat tárgya.

   A `post`-ot NEM értékadással cseréljük ki: a típusa generikus (`post<T, R, D>`),
   vagyis olyan függvényt vár, ami BÁRMELY R-re működik - egy `vi.fn(() =>
   Promise.resolve(…))` viszont egy konkrétat ad, és a fordító ezt (helyesen)
   elutasítja. A `vi.mocked` az automock kémjét adja vissza a valódi szignatúrával,
   a válaszokat pedig a mockResolvedValue/mockRejectedValue állítja be. */
vi.mock(import("axios"));

/* A TELJES ÚJRATÖLTÉS AUTOMOCKOLVA. Nem kényelmi lépés: a jsdom nem valósítja meg
   a navigációt, tehát a valódi `location.href = "/"` itt nem csinál semmit - és
   ami rosszabb, épp az AZONOS címre mutat, amin a teszt amúgy is áll, tehát még
   egy "Not implemented" figyelmeztetést sem hagy maga után. Vagyis mockolás
   nélkül a tesztek zöldek maradnának akkor is, ha az újratöltés teljesen kimarad
   (l. reload.ts). */
vi.mock(import("../reload"));

/* A LAPOK KÖZTI KIJELENTKEZÉS csatornáját kiváltjuk: a két küldő (`broadcastLogout`, a kézi
   kilépésé, és `broadcastRejection`, a 401-é) kém, a `subscribeRemoteLogout` pedig eltárolja a
   feliratkozót, hogy a teszt egy "másik lap" jelzését a `fire()`-rel elő tudja idézni - valódi
   BroadcastChannel-időzítés nélkül. A `vi.hoisted` kell, mert a mock-gyár a fájl tetejére
   emelődik. */
const remoteLogout = vi.hoisted(() => {
    const listeners: ((signal: SessionSignal) => void)[] = [];
    return {
        broadcastLogout: vi.fn(),
        broadcastRejection: vi.fn<(sentAt: number) => void>(),
        subscribeRemoteLogout: vi.fn((listener: (signal: SessionSignal) => void) => {
            listeners.push(listener);
            return () => {
                const index = listeners.indexOf(listener);
                if (index >= 0) listeners.splice(index, 1);
            };
        }),
        fire: (signal: SessionSignal = {kind: "logout"}) => {
            listeners.slice().forEach((listener) => { listener(signal); });
        },
        reset: () => { listeners.length = 0; },
    };
});
vi.mock(import("../sessionBroadcast"), () => ({
    broadcastLogout: remoteLogout.broadcastLogout,
    broadcastRejection: remoteLogout.broadcastRejection,
    subscribeRemoteLogout: remoteLogout.subscribeRemoteLogout,
}));

/* A mesterkulcs-session valódi marad, KÉT kivétellel, mindkettő kém: a `clearMasterKey`, hogy
   ellenőrizhető legyen, eldobja-e a kijelentkezés a kulcsot, és MIKOR (biztonsági kötelesség); és
   a `stopSharingMasterKey`, hogy a lezárás az ELSŐ lépésében kilép-e a lapok közti
   kulcs-megosztásból. (A valódi kilépés ráadásul a lap életére szól: a fájl többi tesztjére is
   átragadna.) */
const {clearMasterKey, stopSharingMasterKey} = vi.hoisted(() => ({
    clearMasterKey: vi.fn(),
    stopSharingMasterKey: vi.fn(),
}));
vi.mock(import("../masterKeySession"), async (importOriginal) => ({
    ...(await importOriginal()),
    clearMasterKey,
    stopSharingMasterKey,
}));

/* A BÖNGÉSZŐ-SZINTŰ AKTIVITÁS valódi marad - a lapok közti csatornája is (a „másik lapot"
   egy második, azonos nevű csatorna játssza) -, de a két belépési pontja kém, a valódi
   működéssel: így ellenőrizhető, MELYIKET hívja a munkamenet indulása - a helyi órát
   indítót, vagy a többi lapnak szólót (l. browserActivity.ts). */
vi.mock(import("../browserActivity"), async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        noteActivity: vi.fn(actual.noteActivity),
        restartActivityClock: vi.fn(actual.restartActivityClock),
    };
});

const postSpy = () => vi.mocked(axios.post);

/* A MUNKAMENET, ahogy a szerver leírja. Token SEHOL nem szerepel a tesztekben
   sem - HttpOnly sütiben él, amit sem a kód, sem a teszt nem lát (a süti-jelzőket
   a backend session.test.js őrzi). A felület számára a munkamenet ennyi: egy név,
   ami megérkezett. */
const SESSION = {name: "anna"};

/* A PISZKOZAT-KULCS, ahogy a szerver adja (/drafts/key): 32 bájt base64-ben. A próba a
   SAJÁT ÚTJÁN kapja meg - a bejelentkezés után az AuthProvider lekéri. Kézzel beállítani
   nem lehetne: az új munkamenet kezdetén a kód SZÁNDÉKOSAN eldobja a memóriában talált
   (előző fiókhoz tartozó) kulcsot. */
const DRAFT_KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));

/* A JELENTÉS TÖRZSÉBŐL a végpont - VALÓDI vizsgálattal, nem `as`-szal.

   A kém `unknown`-t ad (azt, amit a kód a hálózatra küldött volna), és ez a
   helyes: a teszt sem tudhatja előre, mi van benne. Egy `as {endpoint: string}`
   csak ÁLLÍTANÁ az alakot - ha a jelentés mezője egyszer átnevezésre kerülne, a
   teszt `undefined`-ot hasonlítana, és a hibaüzenet a végpontról szólna, nem a
   megváltozott törzsről. (A projekt lint-szabálya is ezt tiltja.) */
function reportedEndpoint(body: unknown): unknown {
    if (typeof body !== "object" || body === null || !("endpoint" in body)) return body;
    return body.endpoint;
}

/* Próbakomponens: kiírja, amit a Contextből kap, és gombokkal hívja a
   műveleteit - így a hookot komponensfa nélkül vizsgálhatjuk. */
function AuthProbe() {
    const {session, isSessionKnown, sessionFailed, retrySession, isLoggedIn, isLoggingOut,
        showsLogoutSpinner, logoutFailed, login, logout, handleAxios} = useAuth();
    /* A séma-ellenőrzés a HÍVÓ oldalán történik (l. types/api.ts): a próba ezért
       pontosan úgy jár el, ahogy egy valódi hívó - a választ átengedi a sémán, és
       az EREDMÉNYT írja ki. Így a teszt azt látja, melyik ág futott le. */
    const [outcome, setOutcome] = useState("még semmi");
    return (
        <div>
            <span data-testid="belepett">{String(isLoggedIn)}</span>
            {/* MEGÉRKEZETT-E MÁR a /me válasza. A "még nem tudjuk" külön állapot:
                nem szabad kijelentkezettnek mutatni (l. contexts/auth.tsx). */}
            <span data-testid="tudjuk">{String(isSessionKnown)}</span>
            <span data-testid="lekeres-bukott">{String(sessionFailed)}</span>
            <span data-testid="kilepes-bukott">{String(logoutFailed)}</span>
            <span data-testid="nev">{session?.name ?? "nincs"}</span>
            {/* A KARIKA jelzője (késleltetett) és a FOLYAMAT jelzője (azonnali)
                külön: a tesztek szándéka szerint a "kilepes-alatt" mindig a
                karikáról szólt, az azonnali pedig azért kell, mert a navbar
                kurzora abból dolgozik (l. components/app.tsx). */}
            <span data-testid="kilepes-alatt">{String(showsLogoutSpinner)}</span>
            <span data-testid="kilepes-fut">{String(isLoggingOut)}</span>
            <span data-testid="eredmeny">{outcome}</span>
            <button onClick={() => handleAxios(ENDPOINTS.login, {}, 
                (response) => setOutcome("siker: " +
                    parseResponse(sessionSchema, response.data, ENDPOINTS.login).name),
                () => setOutcome("hibaág"))}>kérés-sémával</button>
            <button onClick={() => login(SESSION)}>belépés</button>
            <button onClick={retrySession}>újra</button>
            <button onClick={logout}>kilépés</button>
            <button onClick={() => handleAxios(ENDPOINTS.todos, {a: 1}, () => {}, () => {})}>kérés</button>
            {/* MÁSIK végpont, sémával. Azért kell külön, mert a szerződés-hiba
                jelentése végpontonként EGYSZER megy el (contractFault.ts): ha a
                jelentést vizsgáló teszt ugyanazt a végpontot használná, mint a
                fenti "kérés-sémával" gomb, akkor a sorrendjüktől függene, melyik
                látja a jelentést - a teszt hol zöld, hol piros lenne. */}
            <button onClick={() => handleAxios(ENDPOINTS.quotes, {},
                (response) => setOutcome("siker: " +
                    parseResponse(quoteListSchema, response.data, ENDPOINTS.quotes).length),
                () => setOutcome("hibaág"))}>idézet-kérés sémával</button>
        </div>
    );
}

/* NINCS CookiesProvider: az AuthProvider egyetlen sütit sem olvas és nem is ír -
   a munkamenet sütije a szerveré, HttpOnly (l. backend/src/tokenCookie.js). */
const renderAuth = () => render(<AuthProvider><AuthProbe/></AuthProvider>);

/* A "bizonyítottan nincs munkamenet" válasz. A 401 az EGYETLEN olyan hiba, amiből
   kijelentkezettségre következtetünk - minden más (hálózat, időtúllépés) csak
   annyit jelent, hogy most nem tudjuk (l. contexts/auth.tsx). */
const unauthorized = () => ({response: {status: 401}});

const isEndpoint = (url: unknown, endpoint: string) =>
    typeof url === "string" && url.endsWith(endpoint);

beforeEach(() => {
    postSpy().mockReset();
    remoteLogout.broadcastLogout.mockClear();
    remoteLogout.broadcastRejection.mockClear();
    remoteLogout.reset();
    clearMasterKey.mockClear();
    stopSharingMasterKey.mockClear();
    vi.mocked(noteActivity).mockClear();
    vi.mocked(restartActivityClock).mockClear();
    /* AZ ALAPÁLLAPOT: KIJELENTKEZETT, DE MÁR TUDOTT. A provider minden induláskor
       megkérdezi a szervert (POST /me) - a tesztek nagy része kijelentkezve indul,
       és a "belépés" gombbal lép be, ezért a /me alapból 401-et ad.

       A MOCK A VALÓSÁGOT TÜKRÖZZE: a többi hívás a MUNKAMENET alakját adja
       ({name}), mert ma azt adja a /login, a /me és a /refresh is. Korábban itt egy
       JWT állt - akkor az volt a valóság. Rossz alakkal a tesztek észrevétlenül
       SZERZŐDÉS-HIBÁKAT gyártanának, és az azokat vizsgáló teszt már csak a
       (végpontonként egyszeri) jelentés hiányát látná. */
    postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.me)
        ? Promise.reject(unauthorized())
        : Promise.resolve(axiosResponse(SESSION)));
});

describe("AuthProvider", () => {
    it("a /me 401-jére kijelentkezett állapotba kerül", async () => {
        renderAuth();

        await waitFor(() => {
            expect(screen.getByTestId("tudjuk")).toHaveTextContent("true");
            expect(screen.getByTestId("belepett")).toHaveTextContent("false");
        });
    });

    it("a /me válaszából bejelentkezettként indul - újratöltés után is", async () => {
        /* EZ AZ ÚJ ALAPESET. Amíg a token JS-ből olvasható sütiben élt, a
           bejelentkezettség a lap betöltésekor azonnal tudható volt. Most a
           szervertől kérdezzük meg - ha ez a lekérés kimaradna, minden
           oldalfrissítés kidobná a felhasználót, holott a munkamenete él. */
        postSpy().mockImplementation(() => Promise.resolve(axiosResponse(SESSION)));

        renderAuth();

        await waitFor(() => {
            expect(screen.getByTestId("belepett")).toHaveTextContent("true");
            expect(screen.getByTestId("nev")).toHaveTextContent(SESSION.name);
        });
    });

    it("amíg a válasz úton van, NEM állítja, hogy kijelentkezett", async () => {
        /* A HARMADIK ÁLLAPOT. A "még nem tudjuk" és a "nincs munkamenet" két
           különböző dolog: ha összemosnánk, a felület minden induláskor
           felvillantaná a belépő képernyőt annak is, aki be van jelentkezve. */
        let answer = () => {};
        postSpy().mockImplementation(() => new Promise((resolve) => {
            answer = () => resolve(axiosResponse(SESSION));
        }));

        renderAuth();

        expect(screen.getByTestId("tudjuk")).toHaveTextContent("false");
        await act(async () => { answer(); await Promise.resolve(); });
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));
    });

    it("HÁLÓZATI hiba a /me-nél nem kijelentkeztet, hanem újrapróbálhatóvá tesz", async () => {
        /* A 401 azt jelenti, hogy a szerver MEGMONDTA: nincs munkamenet. Egy
           megszakadt hálózat vagy egy alvó szerver ellenben semmit nem mond a
           munkamenetről - abból kijelentkeztetni azt, aki be van jelentkezve,
           néma hazugság volna. */
        postSpy().mockImplementation(() => Promise.reject(new Error("Network Error")));

        renderAuth();

        await waitFor(() => {
            expect(screen.getByTestId("lekeres-bukott")).toHaveTextContent("true");
            expect(screen.getByTestId("tudjuk")).toHaveTextContent("false");
        });
    });

    it("az újrapróbálás sikere bejelentkezettséget hoz", async () => {
        /* A kapunak KIÚTJA is van, nem csak jelzése: egy múló hiba után a
           felhasználó egy kattintással visszatalál. */
        postSpy().mockImplementation(() => Promise.reject(new Error("Network Error")));
        renderAuth();
        await waitFor(() => expect(screen.getByTestId("lekeres-bukott")).toHaveTextContent("true"));
        postSpy().mockImplementation(() => Promise.resolve(axiosResponse(SESSION)));

        await userEvent.click(screen.getByRole("button", {name: "újra"}));

        await waitFor(() => {
            expect(screen.getByTestId("belepett")).toHaveTextContent("true");
            expect(screen.getByTestId("lekeres-bukott")).toHaveTextContent("false");
        });
    });

    it("belépés után bejelentkezett, /me kör nélkül", async () => {
        /* A bejelentkezés válasza MAGA a munkamenet - nem kell utána megkérdezni,
           hogy be vagyunk-e lépve. */
        renderAuth();
        await waitFor(() => expect(screen.getByTestId("tudjuk")).toHaveTextContent("true"));

        await userEvent.click(screen.getByRole("button", {name: "belépés"}));

        expect(screen.getByTestId("belepett")).toHaveTextContent("true");
        expect(screen.getByTestId("nev")).toHaveTextContent(SESSION.name);
    });

    it("MINDEN kérés viszi a sütit, tokent viszont nem", async () => {
        /* A `withCredentials` nélkül a böngésző cross-origin kérésnél NEM csatolja
           a sütit - a fejlesztői felállásban (Vite 5173, API 3001) tehát minden
           kérés hitelesítetlen volna, némán. A hiánya éles buildben nem látszik,
           fejlesztésben viszont az egész appot használhatatlanná teszi.

           A MÁSIK ÁLLÍTÁS a fontosabb: NINCS Authorization fejléc. Ha egyszer
           visszakerülne, az azt jelentené, hogy a token megint megfordul a
           JavaScriptben - és a HttpOnly süti egész haszna elveszne. */
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));

        await userEvent.click(screen.getByRole("button", {name: "kérés"}));

        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining(ENDPOINTS.todos), {a: 1},
            expect.objectContaining({withCredentials: true}));
        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining(ENDPOINTS.todos), {a: 1},
            expect.not.objectContaining({headers: expect.anything()}));
    });

    it("kilépés után visszaáll kijelentkezettre", async () => {
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"));
    });

    /* A PISZKOZAT-KULCS LEKÉRÉSE a munkamenethez tartozik, ezért az AuthProvider
       indítja (useDraftKeySession). A kulcs életciklusának SZABÁLYAIT a hook saját
       tesztje vizsgálja (draftKeySession.test.tsx); ITT csak egyetlen, de néma
       módon elromló dolgot: hogy a hívás egyáltalán megtörténik-e. A hook hívását
       kivéve semmi nem hibázna - a felület ugyanúgy nézne ki, csak a mentetlen
       munka védelme szűnne meg csendben. */
    it("bejelentkezéskor lekéri a piszkozat-titkosítás kulcsát", async () => {
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));

        await waitFor(() => expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining(ENDPOINTS.draftKey), {},
            expect.objectContaining({withCredentials: true})));
    });

    it("401-es válasznál kilépteti a felhasználót (lejárt token)", async () => {
        postSpy().mockRejectedValue({response: {status: 401}});
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        expect(screen.getByTestId("belepett")).toHaveTextContent("true");

        await userEvent.click(screen.getByRole("button", {name: "kérés"}));

        await waitFor(() =>
            expect(screen.getByTestId("belepett")).toHaveTextContent("false"));
    });

    it("AuthProvider nélkül érthető hibát dob", () => {
        expect(() => render(<AuthProbe/>)).toThrow(/AuthProvider/);
    });
});

describe("A kérés beállításai", () => {
    it("MINDEN kérésre jut időkorlát (különben a betöltő örökké pörögne)", async () => {
        /* Timeout NÉLKÜL egy néma szerver vagy megszakadt hálózat esetén a kérés
           örökké függne: sem a siker-, sem a hiba-ág nem futna le. Ez nem elméleti
           - pontosan ez okozta a törlés-modal "szellemének" örök töltését. A
           tesztek eddig SZÁNDÉKOSAN figyelmen kívül hagyták a config timeout
           mezőjét (objectContaining), hogy ne legyenek törékenyek; így viszont a
           sor törlésére egyetlen teszt sem bukott volna.

           A KONKRÉT értéket nem rögzítjük (az hangolási kérdés, nem szerződés),
           csak azt, hogy VAN és VÉGES. */
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "kérés"}));

        const config = postSpy().mock.calls
            .find(([url]) => isEndpoint(url, ENDPOINTS.todos))?.[2];
        expect(config?.timeout).toEqual(expect.any(Number));
        expect(config?.timeout).toBeGreaterThan(0);
        expect(Number.isFinite(config?.timeout)).toBe(true);
    });

    it("az aktivitás-figyelők PASSZÍVAK (nem akaszthatják meg a görgetést)", async () => {
        /* A passive: true azt ígéri a böngészőnek, hogy a kezelő nem hívja meg a
           preventDefault-ot - enélkül a görgetésnek meg kell VÁRNIA a JS-t, mielőtt
           mozdulna, ami telefonon akadozó görgetésként jelentkezik. Ez a fajta
           romlás sehol nem hibaüzenet, és a jelző a felkötés után visszaolvasható
           sem: csak itt, az átadásnál látszik. */
        const listenerSpy = vi.spyOn(window, "addEventListener");
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));

        /* A szűréshez SZÉLESÍTENI kell a lista típusát: az ACTIVITY_EVENTS a hat
           konkrét eseménynév uniója, az addEventListener kémje viszont akármilyen
           nevet láthat - a szűk típusú `includes` ezért nem fogadná el. A
           szélesítés nem `as`: a `readonly string[]` igaz állítás a listáról. */
        const activityNames: readonly string[] = ACTIVITY_EVENTS;
        const activityCalls = listenerSpy.mock.calls.filter(([name]) => activityNames.includes(name));
        expect(activityCalls.length, "Az aktivitás-figyelők fel sem lettek kötve.")
            .toBe(ACTIVITY_EVENTS.length);
        for (const [name, , options] of activityCalls)
            expect(options, `A(z) "${name}" figyelő nem passzív.`).toMatchObject({passive: true});

        listenerSpy.mockRestore();
    });
});

/* A TOKEN SÜTIJÉNEK TESZTJEI INNEN ELKERÜLTEK, nem elvesztek.

   Két blokk állt itt: a süti BEÁLLÍTÁSAI (httpOnly-nak akkor még nem lehetett
   lennie, de a lejárat, a path és a sameSite igen) és a süti TARTALMA (mi számít
   érvényes tokennek, ha a felhasználó vagy egy kiegészítő átírja). Mindkettő azért
   volt itt, mert a sütit a KLIENS írta és olvasta.

   Ma a szerver írja, HttpOnly-ként - a JavaScript hozzá sem fér, tehát nincs mit
   ellenőrizni rajta ezen az oldalon. A megfelelőjük a backendben él:
   `src/tokenCookie.test.js` (a jelzők és a név pontos illesztése) és
   `src/controllers/Users/session.test.js` (a kiadás, a megújítás és a törlés
   szerződése, benne azzal, hogy a token NEM kerülhet a válasz törzsébe). */

/* A HATÁR-ELLENŐRZÉS SZERZŐDÉSE. A hívók sémával szűkítik a választ (types/api.ts),
   a séma pedig DOB, ha a válasz nem illeszkedik. Hogy ez ne egy elszabaduló
   kivétel legyen, hanem kezelt eset, arra a handleAxios felépítése ad garanciát: a
   `then` a promise-láncban fut, tehát a benne dobott kivételt UGYANAZ a `.catch`
   fogja el, mint a hálózati hibát.

   Ez a garancia egyetlen sorrenden múlik (`.then(then).catch(…)`), és egy
   átrendezés némán elvenné - a sikerág egyszerűen elmaradna, a hibaág pedig soha
   nem futna. Ezért van rá teszt, nem csak komment. */
describe("Elutasított (értelmezhetetlen) válasz", () => {
    it("a séma bukása a HIBAÁGRA fut, nem szakad el a hívás", async () => {
        // A szerver a csupasz token helyett burkolót ad - pont az az elcsúszás,
        // ami ellen a séma van.
        postSpy().mockResolvedValue(axiosResponse({token: "burkolt"}));
        renderAuth();

        await userEvent.click(screen.getByRole("button", {name: "kérés-sémával"}));

        await waitFor(() => expect(screen.getByTestId("eredmeny")).toHaveTextContent("hibaág"));
    });

    it("az ÉRVÉNYES válasz a sikerágon, ellenőrzött értékkel érkezik", async () => {
        // Kontroll a fentihez: ugyanaz az út, jó alakú válasszal - enélkül a
        // "hibaág" felirat abból is jöhetne, hogy a hívás el sem indul.
        postSpy().mockResolvedValue(axiosResponse(SESSION));
        renderAuth();

        await userEvent.click(screen.getByRole("button", {name: "kérés-sémával"}));

        await waitFor(() =>
            expect(screen.getByTestId("eredmeny")).toHaveTextContent("siker: " + SESSION.name));
    });

    it("NEM lépteti ki a felhasználót (az elutasított válasz nem 401)", async () => {
        /* A kiléptetés a hiba ALAKJÁRA néz (httpError.ts: van-e 401-es státusza),
           nem arra, ki dobta. Egy ValiErrornak nincs `response`-a, tehát a
           bejelentkezés érintetlen marad - a rossz alakú válasz nem munkamenet-hiba.
           Ha a felismerés valaha "minden hiba kiléptet"-re egyszerűsödne, ez bukik. */
        postSpy().mockResolvedValue(axiosResponse({token: "burkolt"}));
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));

        await userEvent.click(screen.getByRole("button", {name: "kérés-sémával"}));

        await waitFor(() => expect(screen.getByTestId("eredmeny")).toHaveTextContent("hibaág"));
        expect(screen.getByTestId("belepett")).toHaveTextContent("true");
    });
});

/* A SZERZŐDÉS-HIBA ÚTJA VÉGIG, a valódi handleAxios-on. A contractFault.ts saját
   tesztje a gépezetet méri (jelöl, értesít, jelent); ez azt méri, hogy a lánc
   ÖSSZE IS VAN KÖTVE - a hívási helyen dobott hiba tényleg eljut a handleAxios
   catch-ágába, és onnan a jelentésig. Ez a kötés egyetlen sor, amit egy refaktor
   némán kivehet: a tesztek attól még zöldek maradnának, csak élesben nem tudnánk
   meg soha, hogy elromlott a szerződés. */
describe("Szerződés-hiba a handleAxios hibaágán", () => {
    /* A jelentést a /client-error végpontra menő KÉRÉSEN figyeljük meg - ugyanaz
       az axios-kém, amivel a többi teszt is dolgozik. Ez azt is méri, ami a
       felhasználó felé nem látszik: hogy a hiba tényleg eljut a szerver naplójáig. */
    const reportedEndpoints = () => postSpy().mock.calls
        .filter(([url]) => String(url).endsWith(ENDPOINTS.clientError))
        .map(([, body]) => reportedEndpoint(body));

    it("a séma bukása szerződés-hibaként jelentődik, a végpont nevével", async () => {
        // A válasz nem JWT-alakú: a próba parseResponse-a el fogja utasítani.
        postSpy().mockResolvedValue(axiosResponse("nem-egy-jwt"));
        renderAuth();

        await userEvent.click(screen.getByRole("button", {name: "idézet-kérés sémával"}));

        await waitFor(() => expect(reportedEndpoints()).toEqual([ENDPOINTS.quotes]));
        // A hívási hely saját hibaága ATTÓL FÜGGETLENÜL lefut - a kettő nem váltja ki egymást.
        expect(screen.getByTestId("eredmeny")).toHaveTextContent("hibaág");
    });

    it("a HÁLÓZATI hiba NEM szerződés-hiba (kontroll)", async () => {
        /* Enélkül a fenti teszt abból is zöld lehetne, hogy MINDEN hibát
           jelentünk - és akkor minden hálózati zökkenő a szerver naplójába
           kerülne, ami pont a napló használhatóságát venné el. */
        postSpy().mockRejectedValue(new Error("Network Error"));
        renderAuth();

        await userEvent.click(screen.getByRole("button", {name: "kérés-sémával"}));

        await waitFor(() => expect(screen.getByTestId("eredmeny")).toHaveTextContent("hibaág"));
        expect(reportedEndpoints()).toEqual([]);
    });
});

describe("Tétlenségi kijelentkezés", () => {
    /* A negyed óra kivárása helyett az órát tekerjük előre: az időzítőket a
       vitest hamis órája adja, így a teszt ezredmásodpercek alatt lefut. */
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const signIn = async () => {
        renderAuth();
        await act(async () => {
            screen.getByText("belépés").click();
        });
        expect(screen.getByTestId("belepett")).toHaveTextContent("true");
    };

    it("negyed óra tétlenség után kijelentkeztet", async () => {
        await signIn();

        await act(async () => vi.advanceTimersByTime(15 * 60 * 1000 + 1000));

        expect(screen.getByTestId("belepett")).toHaveTextContent("false");
    });

    it("negyed óra ELŐTT nem jelentkeztet ki", async () => {
        await signIn();

        await act(async () => vi.advanceTimersByTime(14 * 60 * 1000));

        expect(screen.getByTestId("belepett")).toHaveTextContent("true");
    });

    it("aktivitás újraindítja a negyed órát", async () => {
        await signIn();

        // 14 perc tétlenség, egy egérmozdulat, majd újabb 14 perc.
        await act(async () => vi.advanceTimersByTime(14 * 60 * 1000));
        await act(async () => {
            window.dispatchEvent(new MouseEvent("mousemove"));
        });
        await act(async () => vi.advanceTimersByTime(14 * 60 * 1000));

        // Összesen 28 perc telt el, de tétlenül csak 14 - bent maradunk.
        expect(screen.getByTestId("belepett")).toHaveTextContent("true");
    });

    it("aktivitáskor megújítja a munkamenetet, de legfeljebb 5 percenként", async () => {
        await signIn();
        /* A megújítás válasza a MUNKAMENET alakja. A token nincs benne: azt a
           szerver a sütiben frissíti (backend/src/controllers/Users/refresh.js).
           A mock a valóságot tükrözze - rossz alakkal a teszt észrevétlenül
           szerződés-hibát gyártana, jelentéssel együtt. */
        postSpy().mockResolvedValue(axiosResponse(SESSION));
        postSpy().mockClear();

        // Sűrű egérmozgás: ettől még nem szabad kérést indítania.
        await act(async () => {
            for (let i = 0; i < 20; i++) window.dispatchEvent(new MouseEvent("mousemove"));
        });
        expect(axios.post).not.toHaveBeenCalled();

        // Öt perc múlva az első mozdulat viszont megújítja.
        await act(async () => vi.advanceTimersByTime(5 * 60 * 1000));
        await act(async () => {
            window.dispatchEvent(new MouseEvent("mousemove"));
        });
        expect(axios.post).toHaveBeenCalledWith(
            expect.stringContaining("/refresh"), {}, expect.anything());
    });

    /* A MEGÚJÍTÁS A HÁTTÉRBEN FUT, a felhasználó tudta nélkül - ez a legkönnyebben
       elnémuló út az egész appban. A tokent ma a szerver frissíti a sütiben, tehát
       az nem figyelhető meg innen; ami IGEN, az a válasz alakja és a belőle vett
       munkamenet. A két teszt együtt bizonyít: a második mutatja, hogy a megújítás
       egyáltalán ELFOGADJA a választ (enélkül az első attól is „zöld" lenne, hogy
       semmi nem történik). */
    const refreshOnActivity = async () => {
        await act(async () => vi.advanceTimersByTime(5 * 60 * 1000));
        await act(async () => {
            window.dispatchEvent(new MouseEvent("mousemove"));
        });
    };

    it("HIBÁS alakú megújítás után a RÉGI token marad, és a hiba JELENTŐDIK", async () => {
        /* A két állítás SZÁNDÉKOSAN egy tesztben van. Külön írva a második attól
           függne, melyikük fut előbb: a szerződés-hibát végpontonként EGYSZER
           jelentjük (contractFault.ts), tehát a másodikként futó teszt már nem
           látná a jelentést. Egy teszt, egy megújítás, két következmény.

           Miért fontos a jelentés épp itt: a megújítás a HÁTTÉRBEN fut, a
           felhasználó tudta nélkül - ez a legkönnyebben elnémuló út. A jelentést a
           handleAxios hibaága adja; ha a megújítás egyszer kikerülne alóla, ez a
           teszt bukik. */
        await signIn();
        postSpy().mockResolvedValue(axiosResponse({user: "burkolt"}));

        await refreshOnActivity();

        expect(screen.getByTestId("nev"),
            "a hibás alakú válasz kiszorította a működő munkamenetet").toHaveTextContent(SESSION.name);
        const reported = postSpy().mock.calls
            .filter(([url]) => String(url).endsWith(ENDPOINTS.clientError))
            .map(([, body]) => reportedEndpoint(body));
        expect(reported).toEqual([ENDPOINTS.refresh]);
    });

    it("ÉRVÉNYES megújítás a friss munkamenetet veszi át", async () => {
        await signIn();
        postSpy().mockResolvedValue(axiosResponse({name: "atnevezett"}));

        await refreshOnActivity();

        expect(screen.getByTestId("nev")).toHaveTextContent("atnevezett");
    });
});

/* TÉTLENSÉG TÖBB LAPPAL - a tétlen lap nem léptethet ki MINDENHONNAN (F3b-0, 2026-10-21).

   A HIBA, amit ez a blokk első tesztje reprodukált (a javítás előtti kódon BUKOTT): a
   tétlenség-figyelés LAPONKÉNT élt (a lap saját eseményeiből), a munkamenet viszont a
   böngésző KÖZÖS sütije. Ha egy MÁSIK lap használat közben megújította a sütit, a tétlen lap
   15 perc után egy ÉRVÉNYES tokennel hívta a /logout-ot - az pedig a FIÓK minden
   munkamenetét visszavonja (backend controllers/Users/logout.js), a telefonét is. Egyetlen
   lapnál ez azért nem jött elő, mert a token addigra lejárt, és a szerver 401-et adott (l. a
   kontrollt) - rejtett egybeesés volt.

   A JAVÍTÁS KÉT FÉLE, és mindkettőnek külön teszt jár: a tétlenség a BÖNGÉSZŐÉ (a lapok
   megosztják az aktivitást, browserActivity.ts), és a tétlenségi kijelentkezés csak HELYI
   (nem hív /logout-ot - contexts/auth.tsx, signOutLocally).

   A PÓTLÉK ITT ÁLLAPOTOT TART, nem csak válaszol: a hiba épp abból állt, hogy a token
   érvényessége és a lap tétlenség-órája elvált egymástól. Ezt csak olyan szerver mutatja
   meg, amelyik a lejáratot és a visszavonást a backend szabályai szerint vezeti. */
function sessionServer() {
    /* A token élettartama a backendé (src/token.js: 15m). A kliens tétlenségi határával
       EGYEZIK, és ezt a backend/src/frontendContract.test.js őrzi - ezért vehetjük innen. */
    const tokenLifetime = IDLE_LOGOUT_MS;
    // A fiók munkamenet-verziója (models/users.js, tokenVersion): a /logout ezt növeli.
    let accountVersion = 0;
    type Token = {version: number; expiresAt: number};
    const issue = (): Token => ({version: accountVersion, expiresAt: Date.now() + tokenLifetime});
    /* A middleware/auth.js szabálya: a verzió stimmel, és a token nem járt le. (A
       jsonwebtoken a `most >= lejárat` pillanattól utasít el - innen a szigorú `<`.) */
    const accepts = (token: Token | null): boolean =>
        token !== null && token.version === accountVersion && Date.now() < token.expiresAt;
    // A BÖNGÉSZŐ SÜTIJE: egy van, és minden lap ezt küldi - a tétlenség-óra viszont laponkénti.
    let browserCookie: Token | null = null;

    /* A böngésző kérése, bármelyik lapjáé. A munkamenet-végpontok a backend szerint
       válaszolnak, a többi végpont a fájl alapértelmezését követi (l. a beforeEach-et). */
    const answer = (url: unknown): Promise<AxiosResponse<unknown>> => {
        if (isEndpoint(url, ENDPOINTS.logout)) {
            if (!accepts(browserCookie)) return Promise.reject(unauthorized());
            accountVersion += 1;
            browserCookie = null;
            return Promise.resolve(axiosResponse("Kijelentkezve."));
        }
        if (isEndpoint(url, ENDPOINTS.refresh)) {
            if (!accepts(browserCookie)) return Promise.reject(unauthorized());
            browserCookie = issue();
            return Promise.resolve(axiosResponse(SESSION));
        }
        if (isEndpoint(url, ENDPOINTS.me))
            return accepts(browserCookie)
                ? Promise.resolve(axiosResponse(SESSION))
                : Promise.reject(unauthorized());
        if (isEndpoint(url, ENDPOINTS.draftKey))
            return accepts(browserCookie)
                ? Promise.resolve(axiosResponse(DRAFT_KEY))
                : Promise.reject(unauthorized());
        return Promise.resolve(axiosResponse(SESSION));
    };

    return {
        answer,
        // A POST /login hatása: a szerver a friss tokent a böngésző sütijébe teszi.
        signIn: () => { browserCookie = issue(); },
        // Egy MÁSIK eszköz (pl. a telefon) belépése: a fiók ugyanaz, a token a sajátja.
        signInElsewhere: issue,
        accepts,
        browserCookie: () => browserCookie,
    };
}

describe("Tétlenség több lappal: a tétlen lap nem léptethet ki mindenhonnan (F3b-0)", () => {
    beforeEach(() => vi.useFakeTimers());
    afterEach(() => vi.useRealTimers());

    const MINUTE = 60 * 1000;

    /* A LAP BELÉP: a szerver sütit ad (ezt a valódi belépő űrlap POST /login-ja tenné), a
       felület pedig tudomást vesz róla. Az idővonal innen indul. */
    async function signIn(server: ReturnType<typeof sessionServer>) {
        postSpy().mockImplementation((url) => server.answer(url));
        renderAuth();
        server.signIn();
        await act(async () => {
            screen.getByText("belépés").click();
        });
        expect(screen.getByTestId("belepett")).toHaveTextContent("true");
    }

    /* AZ IDŐVONAL PERCBEN, a belépéstől mérve - így a lépések a teszt szövegében
       olvashatók („a 13. percben a másik lap megújít"). Az aszinkron tekerés a percek
       közti promise-láncokat is lefuttatja (a kijelentkezés több lépcsőben megy). */
    function timeline() {
        let elapsed = 0;
        return async (minute: number) => {
            await act(async () => { await vi.advanceTimersByTimeAsync(minute * MINUTE - elapsed); });
            elapsed = minute * MINUTE;
        };
    }

    it("egy MÁSIK lap használat közben frissen tartja a sütit - a tétlen lap ettől NEM vonhatja vissza a fiók munkameneteit", async () => {
        const server = sessionServer();
        await signIn(server);
        const at = timeline();
        /* A MÁSIK LAP használat közben 5 percenként megújít (REFRESH_EVERY_MS): ugyanazt a
           kérést küldi, ugyanazzal a sütivel. A lapok közti csatornán itt SZÁNDÉKOSAN nem
           szól - mint a javítás előtt, vagy ahol nincs BroadcastChannel. Ez a teszt tehát azt
           őrzi, hogy a tétlenségi ág akkor se vonjon vissza semmit, ha a lap a másik lapról
           nem tud; hogy a jelzését HALLJA, azt a „másik lap aktivitása" teszt őrzi. */
        const otherTabRefreshes = () => server.answer(ENDPOINTS.refresh);

        await at(3);
        await otherTabRefreshes();
        await at(8);
        await otherTabRefreshes();
        await at(10);
        const phone = server.signInElsewhere();
        await at(13);
        await otherTabRefreshes();
        // Ez a lap a 15. percben éri el a tétlenségi határt; a 16. percre minden lefutott.
        await at(16);

        expect(screen.getByTestId("belepett"), "a tétlenségi ág le sem futott - a teszt vak volna")
            .toHaveTextContent("false");
        expect(server.accepts(phone),
            "a tétlen lap a másik lap által frissen tartott, ÉRVÉNYES sütivel visszavonta a fiók " +
            "MINDEN munkamenetét - a telefonét is").toBe(true);
        expect(server.accepts(server.browserCookie()),
            "a másik, használatban lévő lap munkamenete is elveszett").toBe(true);
    });

    it("egyetlen tétlen lap sem vonja vissza a fiók munkameneteit (kontroll)", async () => {
        /* A KONTROLL azt mutatja, hogy a pótlék-szerver nem „gyártja" a hibát: ugyanez a
           szerver egyetlen lappal NEM von vissza semmit. A javítás előtt azért, mert a token a
           tétlenségi határon már lejárt, és a /logout 401-et kapott - egy egybeesésen múlt;
           azóta azért, mert a tétlenség nem hív /logout-ot. */
        const server = sessionServer();
        await signIn(server);
        const at = timeline();

        await at(10);
        const phone = server.signInElsewhere();
        await at(16);

        expect(screen.getByTestId("belepett"), "a tétlenségi ág le sem futott - a teszt vak volna")
            .toHaveTextContent("false");
        expect(server.accepts(phone), "a telefon munkamenete elveszett").toBe(true);
    });

    it("egy MÁSIK lap aktivitása itt is számít: a lap a böngésző UTOLSÓ aktivitásától számított negyed óráig bent marad", async () => {
        const server = sessionServer();
        await signIn(server);
        const at = timeline();
        // A másik lap csatornája - azonos nevű, mint a browserActivity.ts-é.
        const otherTab = new BroadcastChannel("notes-activity");
        try {
            await at(10);
            /* A MÁSIK LAPON DOLGOZNAK: szól a lapok közti csatornán, és megújítja a közös
               sütit. Az üzenet a valódi eseményhurkon jön, ezért valódi idővel várjuk meg. */
            const otherTabActiveAt = Date.now();
            otherTab.postMessage({type: "activity", at: otherTabActiveAt});
            await until(() => lastBrowserActivity() === otherTabActiveAt);
            await server.answer(ENDPOINTS.refresh);

            // 14 perccel a másik lap aktivitása után - ez a lap 24 perce tétlen, mégis bent van.
            await at(24);
            expect(screen.getByTestId("belepett"),
                "a lap a SAJÁT tétlenségét mérte, a böngészőét nem").toHaveTextContent("true");
            // 16 perccel utána a böngésző is tétlen: kilép.
            await at(26);
            expect(screen.getByTestId("belepett")).toHaveTextContent("false");
        } finally {
            otherTab.close();
        }
    });

    /* A TÉTLENSÉGI ÁG MINDEN KÖTELESSÉGE egy idővonalon - a kézi kijelentkezés tesztjeinek
       (lent) párja, a különbségekkel együtt. A függő mentés szándékosan túléli a 3
       másodperces határidőt: így látszik, hogy a kulcsok és az újratöltés a mentés VÉGÉT
       várják, nem a határidőt. */
    const logoutCalls = () => postSpy().mock.calls.filter(([url]) => isEndpoint(url, ENDPOINTS.logout));
    const cleanups: (() => void)[] = [];
    afterEach(() => { cleanups.splice(0).forEach((unregister) => { unregister(); }); });

    it("a tétlenségi kijelentkezés csak HELYI: nincs /logout és „kiléptem\" jelzés - a kulcsok a függő mentés UTÁN mennek el, és utána újratölt", async () => {
        let release = () => {};
        cleanups.push(registerPendingSave(() => new Promise<void>((resolve) => { release = resolve; })));
        vi.mocked(reloadToRoot).mockReset();
        const server = sessionServer();
        await signIn(server);
        await until(() => hasDraftKey());
        expect(hasDraftKey(), "a piszkozat-kulcs meg sem érkezett - a teszt vak volna").toBe(true);
        const at = timeline();

        await at(16);

        // A határidő letelt: a FELÜLET kijelentkezett - a mentés viszont még fut.
        expect(screen.getByTestId("belepett")).toHaveTextContent("false");
        expect(hasDraftKey(), "a futó mentés alól tűnt el a piszkozat-kulcs").toBe(true);
        expect(clearMasterKey, "a futó mentés alól tűnt el a mesterkulcs").not.toHaveBeenCalled();
        expect(vi.mocked(reloadToRoot), "az újratöltés eldobta volna a futó mentést").not.toHaveBeenCalled();

        await act(async () => { release(); });
        await until(() => vi.mocked(reloadToRoot).mock.calls.length > 0);

        expect(hasDraftKey()).toBe(false);
        expect(clearMasterKey).toHaveBeenCalledTimes(1);
        expect(vi.mocked(reloadToRoot)).toHaveBeenCalledTimes(1);
        expect(logoutCalls(), "a tétlenség a fiók MINDEN munkamenetét visszavonná").toHaveLength(0);
        expect(remoteLogout.broadcastLogout,
            "a többi lap a közös órából maga dönt, és a saját mentését maga várja meg").not.toHaveBeenCalled();
        expect(remoteLogout.broadcastRejection, "a tétlenség nem 401: nincs miről szólni").not.toHaveBeenCalled();
    });

    it("a megújítás VÁLASZA nem aktivitás: egy késve érkező válasz nem tolja ki a tétlenségi határt", async () => {
        /* A tétlenség órája a felhasználó BEMENETÉT méri. A megújítás válasza új `session`
           objektumot hoz; ha az óra ettől újraindulna, egy lassú szerver a bemenet nélküli
           időt is „aktivitásnak" számolná. */
        const server = sessionServer();
        let answerRefresh = () => {};
        await signIn(server);
        postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.refresh)
            ? new Promise((resolve) => { answerRefresh = () => resolve(axiosResponse(SESSION)); })
            : server.answer(url));
        const at = timeline();

        // Az 5. percben bemenet: ez indít megújítást - a válasz viszont csak a 14. percben jön.
        await at(5);
        await act(async () => { window.dispatchEvent(new MouseEvent("mousemove")); });
        await at(14);
        await act(async () => { answerRefresh(); });

        // A bemenet óta 16 perc telt el: kilép, a késve jött válasz ellenére.
        await at(21);
        expect(screen.getByTestId("belepett"),
            "a megújítás válasza újraindította a tétlenség óráját").toHaveTextContent("false");
    });

    it("a munkamenet indulása helyben indítja a tétlenség óráját, de a többi lapnak NEM szól", async () => {
        await signIn(sessionServer());

        expect(vi.mocked(restartActivityClock)).toHaveBeenCalled();
        expect(vi.mocked(noteActivity),
            "egy belépés vagy betöltés nem bizonyítja, hogy valaki ott ül - a tétlenség utáni " +
            "újratöltésünk így a többi lap óráját is visszaállítaná").not.toHaveBeenCalled();

        // Kontroll: a VALÓDI bemenet viszont szól.
        await act(async () => { window.dispatchEvent(new MouseEvent("mousemove")); });
        expect(vi.mocked(noteActivity)).toHaveBeenCalledTimes(1);
    });
});

/* A KIJELENTKEZÉS MEGVÁRJA A FÜGGŐ MENTÉST (2026-08-19).

   A szerkesztőből NAVIGÁLNI csak mentés után lehet (blocker); a kijelentkezés
   viszont nem navigáció, tehát eddig azonnal eldobta a munkamenetet, és a mentés
   a leválás pillanatában, a háttérben indult. Most ugyanaz a szabály él rá.

   A SORRENDET mérjük, nem csak azt, hogy "lefutott": a mentésnek AKKOR kell
   lefutnia, amikor a munkamenet még él. A süti óta ez konkrétan azt jelenti, hogy
   a VISSZAVONÁS (POST /logout) még nem ment el - az növeli a munkamenet-verziót,
   amitől a még úton lévő mentés 401-et kapna, és pontosan az a munka veszne el,
   amiért az egész várakozás van. */
describe("Kijelentkezés és a függő mentés", () => {
    it("a mentés a VISSZAVONÁS előtt fut le", async () => {
        let tokenAtSave: string | null = null;
        const unregister = registerPendingSave(async () => {
            await new Promise((resolve) => setTimeout(resolve, 5));
            const revoked = postSpy().mock.calls
                .some(([url]) => typeof url === "string" && url.endsWith(ENDPOINTS.logout));
            tokenAtSave = revoked ? "törölve" : "megvan";
        });
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"));
        expect(tokenAtSave).toBe("megvan");
        unregister();
    });
});

/* A PISZKOZAT-KULCS ÉS A KIJELENTKEZÉS (2026-08-22).

   A kulcs a memóriában él (draftCrypto.ts), és a kijelentkezés eldobja - DE CSAK
   AKKOR, amikor a függő mentések tényleg véget értek. A két időpont
   SZÁNDÉKOSAN nem ugyanaz: a felhasználót legfeljebb 3 másodpercig várakoztatjuk
   (pendingSave.ts), az újrapróbálás viszont tovább tart, és a végén épp az a
   PISZKOZAT születik meg, ami a mentetlen munkát őrzi. Kulcs nélkül azt nem
   lehetne kiírni - vagyis a korai eldobás ADATVESZTÉS volna.

   A késleltetés mégsem "örökké": amint a láncok lefutottak, a kulcsnak nincs
   több dolga a memóriában (egy nyitva felejtett lapon a devtools kiolvashatná). */
describe("Kijelentkezés és a piszkozat-kulcs", () => {
    /* A regisztrált mentéseket akkor is le kell szedni, ha a teszt közben elhasal
       - különben a bent maradt, sosem teljesülő mentés a KÖVETKEZŐ tesztek
       kijelentkezését akasztja meg. (Mérve: pontosan ez történt, három
       egyébként ép teszt bukott el tőle.) */
    const cleanups: (() => void)[] = [];
    const registerSave = (save: () => Promise<void>) => { cleanups.push(registerPendingSave(save)); };

    beforeEach(() => {
        postSpy().mockImplementation((url) => Promise.resolve(
            typeof url === "string" && url.includes(ENDPOINTS.draftKey)
                ? axiosResponse(DRAFT_KEY)
                : axiosResponse(SESSION)));
    });

    afterEach(() => {
        cleanups.splice(0).forEach((unregister) => { unregister(); });
    });

    it("a HATÁRIDŐ letelte után is megtartja, amíg a mentés fut - és utána dobja el", async () => {
        /* VALÓDI ÓRÁVAL fut (a 3 másodperces határidőt kivárjuk), mert épp a két
           időpont KÜLÖNBSÉGE a tárgy. Hamis órával írtam meg először: a
           `userEvent` és a `waitFor` együtt nem működött vele, a teszt 15
           másodperces időtúllépésbe futott, és a bent felejtett hamis óra még
           három másik tesztet is megakasztott. */
        let release = () => {};
        registerSave(() => new Promise<void>((resolve) => { release = resolve; }));
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(hasDraftKey()).toBe(true));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));
        // A határidő letelt: a FELÜLET kijelentkezett - a mentés viszont még fut.
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"),
            {timeout: 5000});
        expect(hasDraftKey(), "A kulcs a futó mentés alól tűnt el: a piszkozatot már nem lehetne kiírni.")
            .toBe(true);

        await act(async () => { release(); await Promise.resolve(); });

        await waitFor(() => expect(hasDraftKey()).toBe(false));
    });

    it("mentenivaló nélkül AZONNAL eldobja", async () => {
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(hasDraftKey()).toBe(true));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        await waitFor(() => expect(hasDraftKey()).toBe(false));
    });
});

/* A KIJELENTKEZÉS JELZŐJE - késleltetve (2026-08-19).

   A kijelentkezés megvárja a szerkesztő mentését. Egészséges esetben ez
   századmásodperc, tehát egy azonnal megjelenő karika csak VILLANNA - ezért a
   jelző 300 ms után gyullad ki. A tesztek az órát tekerik, nem várnak. */
describe("A kijelentkezés jelzője", () => {
    /* A REGISZTRÁLT MENTÉST AKKOR IS LE KELL SZEDNI, HA A TESZT ELHASAL. A záró
       `unregister()` egy elbukó állítás után már nem fut le, a bent maradt,
       sosem teljesülő mentés pedig a KÖVETKEZŐ tesztek kijelentkezését akasztja
       meg - ilyenkor egyetlen valódi hiba fél tucat ép tesztet dönt magával, és
       a hibaüzenetek arról szólnak, aminek semmi köze a bajhoz. (Ugyanez a minta
       a piszkozat-kulcs blokkjában, ott is mérésből.) */
    const cleanups: (() => void)[] = [];
    const registerSave = (save: () => Promise<void>) => { cleanups.push(registerPendingSave(save)); };
    afterEach(() => { cleanups.splice(0).forEach((unregister) => { unregister(); }); });

    it("GYORS mentésnél NEM gyullad ki (nem villan a karika)", async () => {
        registerSave(async () => {});
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"));
        expect(screen.getByTestId("kilepes-alatt")).toHaveTextContent("false");
    });

    it("a FOLYAMAT jelzője azonnal igaz, miközben a karika még nem gyulladt ki", async () => {
        /* Ez a kettő KÜLÖNBSÉGE, és a különbség hordoz jelentést: a karika
           villanása zavaró volna, a kurzoré nem - ezért nem várhatnak ugyanannyit.
           Ebben a résben (a kattintás után, a 300 ms letelte előtt) a navbar még
           teljes egészében látszik, és a linkjeinek MÁR nem szabad kézzel
           hívogatniuk (l. components/app.test.tsx). */
        let release = () => {};
        registerSave(() => new Promise<void>((resolve) => { release = resolve; }));
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        /* EGY pillanatot kérdezünk, két állítással: a külön szinkron negatív
           állítás terhelés alatt elcsúszhatna (a 300 ms közben letelik). */
        await waitFor(() => {
            expect(screen.getByTestId("kilepes-fut")).toHaveTextContent("true");
            expect(screen.getByTestId("kilepes-alatt")).toHaveTextContent("false");
        });

        await act(async () => { release(); await Promise.resolve(); });
    });

    it("LASSÚ mentésnél kigyullad, és a végén elalszik", async () => {
        let release = () => {};
        registerSave(() => new Promise<void>((resolve) => { release = resolve; }));
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));
        await waitFor(() => expect(screen.getByTestId("kilepes-alatt")).toHaveTextContent("true"));

        await act(async () => { release(); await Promise.resolve(); });

        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"));
        expect(screen.getByTestId("kilepes-alatt")).toHaveTextContent("false");
    });
});

/* A KIJELENTKEZÉS SZERVEROLDALI FELE ÉS A TELJES ÚJRATÖLTÉS (2026-08-24).

   Eddig a kijelentkezés a süti eldobásából állt. A token ettől még élt a
   lejáratáig, a /refresh pedig minden érvényes tokenért frisset adott - egy
   lemásolt munkamenetet tehát semmi nem zavart meg. A /logout ezt vonja vissza a
   szerveren, az újratöltés pedig a GÉPEN maradó nyomot takarítja el (a jegyzetek
   szövege a JS heapben).

   A SORREND ITT MAGA A MŰKÖDÉS, és három dolgot köt össze: előbb a mentések,
   aztán a visszavonás, végül az újratöltés. Középre kerülve a visszavonás 401-gyel
   ölné meg a még úton lévő mentést; előrehozva az újratöltés dobná el a futó
   újrapróbálást és a végén születő piszkozatot. Mindkét hiba NÉMA - a felület
   ugyanúgy kijelentkezik, csak a munka nincs sehol. */
describe("Kijelentkezés: visszavonás a szerveren, majd teljes újratöltés", () => {
    const logoutCalls = () => postSpy().mock.calls.filter(
        ([url]) => typeof url === "string" && url.endsWith(ENDPOINTS.logout));

    const cleanups: (() => void)[] = [];
    const registerSave = (save: () => Promise<void>) => { cleanups.push(registerPendingSave(save)); };
    afterEach(() => { cleanups.splice(0).forEach((unregister) => { unregister(); }); });

    beforeEach(() => { vi.mocked(reloadToRoot).mockReset(); });

    async function loginThenLogout() {
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));
        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));
    }

    it("visszavonja a munkameneteket, és UTÁNA tölti újra a lapot", async () => {
        await loginThenLogout();

        await waitFor(() => { expect(logoutCalls()).toHaveLength(1); });
        await waitFor(() => { expect(vi.mocked(reloadToRoot)).toHaveBeenCalled(); });
    });

    it("a visszavonás VISZI A SÜTIT, és nem ad át tokent", async () => {
        /* A `withCredentials` nélkül a kérés hitelesítetlenül menne el, 401-et
           kapna, és a visszavonás CSENDBEN elmaradna: a felület kijelentkezne, a
           szerveren viszont minden munkamenet életben maradna. Tokent viszont nem
           adunk át - nem is tudnánk, a JavaScript nem látja. */
        await loginThenLogout();

        await waitFor(() => { expect(logoutCalls()).toHaveLength(1); });
        const call = logoutCalls()[0];
        expect(call?.[2]).toMatchObject({withCredentials: true});
        expect(call?.[2]?.headers).toBeUndefined();
    });

    it("a MENTÉS UTÁN vonja vissza, nem a határidő leteltekor", async () => {
        /* A mentés fut, a felület (a 3 másodperces határidő után) már
           kijelentkezett - a visszavonásnak és az újratöltésnek MÉG NEM szabad
           megtörténnie: az egyik 401-et adna a mentésnek, a másik eldobná a lapot
           a piszkozat kiírása előtt. */
        let release = () => {};
        registerSave(() => new Promise<void>((resolve) => { release = resolve; }));

        await loginThenLogout();
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"),
            {timeout: 5000});

        expect(logoutCalls(), "a visszavonás megelőzte a mentést: az 401-et kapna").toHaveLength(0);
        expect(vi.mocked(reloadToRoot), "az újratöltés eldobta volna a futó mentést")
            .not.toHaveBeenCalled();

        await act(async () => { release(); await Promise.resolve(); });

        await waitFor(() => { expect(logoutCalls()).toHaveLength(1); });
        await waitFor(() => { expect(vi.mocked(reloadToRoot)).toHaveBeenCalled(); });
    });

    it("az újratöltés CSAK a visszavonás SIKERE után történik meg", async () => {
        /* A sütit a szerver törli (backend/src/controllers/Users/logout.js) - a
           JavaScript nem tudja, és nem is látja. Ha a visszavonás előtt töltenénk
           újra, a frissen betöltött lap BEJELENTKEZVE jönne vissza: a kijelentkezés
           pontosan az ellenkezőjét érné el annak, amiért van. */
        let answerLogout = () => {};
        postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.logout)
            ? new Promise((resolve) => { answerLogout = () => resolve(axiosResponse("ok")); })
            : Promise.resolve(axiosResponse(SESSION)));

        await loginThenLogout();
        await waitFor(() => { expect(logoutCalls()).toHaveLength(1); });

        expect(vi.mocked(reloadToRoot),
            "a válasz még meg sem jött: az újratöltött lap bejelentkezve térne vissza")
            .not.toHaveBeenCalled();

        await act(async () => { answerLogout(); await Promise.resolve(); });

        await waitFor(() => { expect(vi.mocked(reloadToRoot)).toHaveBeenCalled(); });
    });

    it("ha a visszavonás ELBUKIK, NEM tölt újra, és jelzi a hibát", async () => {
        /* EZ A VISELKEDÉS A SÜTIVEL EGYÜTT VÁLTOZOTT MEG, és fontos.

           Korábban a kliens maga dobta el a tokent, tehát a kilépés helyben akkor
           is megtörtént, ha a szerver nem válaszolt - a hiányzó visszavonás csak
           egy extra réteg volt, amiről csendben le lehetett mondani.

           A HttpOnly sütit viszont nem tudjuk eldobni. Ha a kérés nem ér célba, a
           munkamenet ÉL TOVÁBB - újratöltve a felhasználó bejelentkezve találná
           magát, miután azt hitte, kilépett. Ez a "hiba, ami normálisnak látszik"
           legrosszabb fajtája, ezért itt a szabály másik ága érvényes: a hiányzó
           védelem magát a MŰVELETET veszélyezteti, tehát nem állítjuk, hogy
           megtörtént. */
        postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.logout)
            ? Promise.reject(new Error("a hálózat nem elérhető"))
            : Promise.resolve(axiosResponse(SESSION)));

        await loginThenLogout();

        await waitFor(() => {
            expect(screen.getByTestId("kilepes-bukott")).toHaveTextContent("true");
        });
        expect(vi.mocked(reloadToRoot),
            "újratöltve a felhasználó bejelentkezve térne vissza, miután azt hitte, kilépett")
            .not.toHaveBeenCalled();
        /* A FELÜLET kijelentkezik - a felhasználó ezt kérte, és a helyi állapotot
           el is dobtuk. Amit NEM állítunk: hogy a munkamenet megszűnt. Az a
           szerveren élhet tovább, és épp ezért kell a jelzés: enélkül egy F5
           visszahozná a bejelentkezett appot, magyarázat nélkül. */
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("false"));
    });

    it("a visszavonás bukása után a kijelentkezés ÚJRAPRÓBÁLHATÓ - a lezárás nem ragad be", async () => {
        /* Egy lapon egyszerre egy lezárás futhat (contexts/auth.tsx, `closing`). A bukás után a
           munkamenet a szerveren élhet, és a felület az „Újra" gombot kínálja: ha a lezárás
           lezárva maradna, a gomb semmit nem csinálna, és a felhasználó nem tudna kilépni. */
        let attempts = 0;
        postSpy().mockImplementation((url) => {
            if (!isEndpoint(url, ENDPOINTS.logout)) return Promise.resolve(axiosResponse(SESSION));
            attempts += 1;
            return attempts === 1
                ? Promise.reject(new Error("a hálózat nem elérhető"))
                : Promise.resolve(axiosResponse("ok"));
        });
        await loginThenLogout();
        await waitFor(() => expect(screen.getByTestId("kilepes-bukott")).toHaveTextContent("true"));

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        await waitFor(() => { expect(logoutCalls(), "az újrapróbálás el sem indult").toHaveLength(2); });
        await waitFor(() => { expect(vi.mocked(reloadToRoot)).toHaveBeenCalledTimes(1); });
    });

    it("a /logout 401-je SIKER: nem jelez hibát, hanem újratölt", async () => {
        /* EZ A HIBAÁG MÁSIK FELE, és pont a fordítottja az előző tesztnek. A
           /logout az `auth` MÖGÖTT van (backend/src/routes.js): 401-et akkor ad,
           ha a token MÁR érvénytelen - lejárt (a tétlenségi kilépés a token
           élettartamának határán fut), vagy egy másik lapon/kérésen már
           visszavonták a munkamenetet (tokenVersion-eltérés, middleware/auth.js).
           Ilyenkor NINCS mit visszavonni: a munkamenet elmúlt, a kijelentkezés
           eredménye megvan. Hibaként mutatni - és az „Újra" gombbal ismételtetni,
           ami MEGINT 401-et adna - beragadó, hazug állapot volna. Ezért a 401-et a
           sikerággal AZONOSAN kezeljük: újratöltünk, és nem gyújtjuk ki a jelzést.
           (Ugyanaz a szabály, amit az app mindenütt követ: 401 = a munkamenet
           elmúlt - l. a fenti /me- és handleAxios-teszteket.) */
        postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.logout)
            ? Promise.reject(unauthorized())
            : Promise.resolve(axiosResponse(SESSION)));

        await loginThenLogout();

        await waitFor(() => { expect(logoutCalls()).toHaveLength(1); });
        await waitFor(() => { expect(vi.mocked(reloadToRoot)).toHaveBeenCalled(); });
        expect(screen.getByTestId("kilepes-bukott"),
            "a 401 a munkamenet megszűnése, nem bukás - nem szabad beragadó hibát mutatni")
            .toHaveTextContent("false");
    });
});

/* LAPOK KÖZTI KIJELENTKEZÉS. A kilépés a fiók MINDEN munkamenetét visszavonja a szerveren
   (account-szintű tokenVersion), tehát a nyitva maradt lapok is halottak - csak a következő
   kérésükig nem tudják. A kilépő lap ezért szól nekik (broadcastLogout); hogy a fogadó lap mit
   tesz, azt a következő blokk vizsgálja. */
describe("Lapok közti kijelentkezés", () => {
    const logoutCalls = () => postSpy().mock.calls.filter(
        ([url]) => typeof url === "string" && url.endsWith(ENDPOINTS.logout));

    beforeEach(() => { vi.mocked(reloadToRoot).mockReset(); });

    async function loginThenLogout() {
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));
        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));
    }

    it("a SIKERES visszavonás után szól a többi lapnak - feltétel nélkül", async () => {
        await loginThenLogout();

        await waitFor(() => { expect(logoutCalls()).toHaveLength(1); });
        await waitFor(() => { expect(remoteLogout.broadcastLogout).toHaveBeenCalledTimes(1); });
        expect(remoteLogout.broadcastRejection, "a visszavonás mindenkire vonatkozik, nem csak a régebbi belépésekre")
            .not.toHaveBeenCalled();
    });

    it("ha a /logout 401-et kap, a 401-jelzéssel szól, a /logout indulásának idejével", async () => {
        /* Ez a 401 nem vont vissza semmit, csak kiderítette, hogy a munkamenet már nem él - egy
           azóta belépett lapot nem érint (contexts/auth.tsx, endRejectedSession). */
        postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.logout)
            ? Promise.reject(unauthorized())
            : Promise.resolve(axiosResponse(SESSION)));
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));
        const beforeLogout = Date.now();

        await userEvent.click(screen.getByRole("button", {name: "kilépés"}));

        await waitFor(() => { expect(remoteLogout.broadcastRejection).toHaveBeenCalledTimes(1); });
        const sentAt = remoteLogout.broadcastRejection.mock.lastCall?.[0];
        expect(sentAt).toBeGreaterThanOrEqual(beforeLogout);
        expect(sentAt).toBeLessThanOrEqual(Date.now());
        expect(remoteLogout.broadcastLogout).not.toHaveBeenCalled();
    });

    it("ha a visszavonás ELBUKIK, NEM szól a többi lapnak (kontroll)", async () => {
        /* A munkamenet a szerveren ÉLHET (a kérés nem ért célba) - a többi lapot kiléptetni
           hamis állítás volna. A broadcast csak a bizonyítottan megszűnt munkamenethez jár. */
        postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.logout)
            ? Promise.reject(new Error("a hálózat nem elérhető"))
            : Promise.resolve(axiosResponse(SESSION)));

        await loginThenLogout();

        await waitFor(() => expect(screen.getByTestId("kilepes-bukott")).toHaveTextContent("true"));
        expect(remoteLogout.broadcastLogout).not.toHaveBeenCalled();
        expect(remoteLogout.broadcastRejection).not.toHaveBeenCalled();
    });
});

/* AZ AUTOMATIKUS KIJELENTKEZÉS UGYANAZ A HELYI LEZÁRÁS, mint a tétlenségi (2026-12-04).

   A HIBA, amit ez a blokk a javítás előtti kódon reprodukált (az első három teszt BUKOTT
   rajta): ha a munkamenet MÁSHOL ért véget - egy másik lap kilépett, vagy a szerver 401-et adott
   -, a lap nem várta meg a függő mentést. A másik lap jelzésére a mesterkulcs AZONNAL ment, így a
   nyitott idézet-szerkesztő leváláskori mentése már a titkosításnál elhasalt, és piszkozat sem
   született; a 401-re pedig csak a felület váltott át. A piszkozat-kulcs egyik úton sem ment el,
   és újratöltés sem volt: a kulcsok és a dekódolt tartalom a lapon maradtak.

   A javítás: mindkét kiváltó a közös helyi lezáráson megy át (contexts/auth.tsx, signOutLocally).
   A sorrendet mérjük, nem csak azt, hogy „lefutott": a mentés alatt a kulcsoknak még meg kell
   lenniük, utána már nem szabad. A kulcs-megosztásból viszont a lap AZONNAL kilép. */
describe("Automatikus kijelentkezés: a másik lap jelzése és a 401 - előbb a mentés, aztán a kulcsok", () => {
    const logoutCalls = () => postSpy().mock.calls.filter(([url]) => isEndpoint(url, ENDPOINTS.logout));
    const cleanups: (() => void)[] = [];
    afterEach(() => { cleanups.splice(0).forEach((unregister) => { unregister(); }); });

    beforeEach(() => {
        vi.mocked(reloadToRoot).mockReset();
        postSpy().mockImplementation((url) => Promise.resolve(
            isEndpoint(url, ENDPOINTS.draftKey) ? axiosResponse(DRAFT_KEY) : axiosResponse(SESSION)));
    });

    /* Egy nyitott szerkesztő függő mentése, ahogy a szerkesztők viselkednek (Quotes/save.tsx
       `saveOnLeaveRef`): az ELSŐ hívás elindítja a mentést, ami a teszt `release`-éig fut; minden
       további hívás azonnal teljesül, mert a távozást már elintézte. Egy második lezárás tehát
       semmire nem várna. */
    function pendingEditorSave() {
        let calls = 0;
        let release = () => {};
        cleanups.push(registerPendingSave(() => {
            calls += 1;
            if (calls > 1) return Promise.resolve();
            return new Promise<void>((resolve) => { release = resolve; });
        }));
        /* Egy elbukott teszt se hagyja félbe a lezárását: a be nem fejezett lánc a piszkozat-kulcsot
           sem dobja el, és a következő teszt egy ottmaradt kulccsal indulna. */
        cleanups.push(() => { release(); });
        return {calls: () => calls, release: () => { release(); }};
    }

    async function signIn() {
        renderAuth();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(hasDraftKey()).toBe(true));
    }

    const answerTodosWith401 = () => postSpy().mockImplementation((url) => isEndpoint(url, ENDPOINTS.todos)
        ? Promise.reject(unauthorized())
        : Promise.resolve(axiosResponse(SESSION)));

    // Egy makrotaszk: addigra minden függő promise-lánc (egy második lezárás is) lefut.
    const settle = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

    /* A MENTÉS ALATT: a lap már nem ad kulcsot, de mindkét kulcs megvan, és újratöltés sincs. A
       MENTÉS UTÁN: mindkét kulcs elment, a lap újratölt - a szerver hívása nélkül. */
    async function expectKeysOutlastTheSave(save: ReturnType<typeof pendingEditorSave>) {
        await waitFor(() => expect(save.calls(), "a lezárás nem várta meg a függő mentést").toBe(1));
        expect(stopSharingMasterKey, "a lezárás első lépése: a kulcsot már nem adja tovább").toHaveBeenCalledTimes(1);
        expect(hasDraftKey(), "a futó mentés alól tűnt el a piszkozat-kulcs").toBe(true);
        expect(clearMasterKey, "a futó mentés alól tűnt el a mesterkulcs").not.toHaveBeenCalled();
        expect(vi.mocked(reloadToRoot), "az újratöltés eldobta volna a futó mentést").not.toHaveBeenCalled();

        await act(async () => { save.release(); });
        await waitFor(() => expect(vi.mocked(reloadToRoot)).toHaveBeenCalledTimes(1));

        expect(hasDraftKey(), "a piszkozat-kulcs a lezárás után is a lapon maradt").toBe(false);
        expect(clearMasterKey).toHaveBeenCalledTimes(1);
        expect(screen.getByTestId("belepett")).toHaveTextContent("false");
        expect(logoutCalls(), "a munkamenet már véget ért: nincs mit visszavonni").toHaveLength(0);
    }

    it("egy MÁSIK LAP kilépése: előbb a függő mentés, aztán a két kulcs, végül az újratöltés", async () => {
        const save = pendingEditorSave();
        await signIn();

        act(() => { remoteLogout.fire(); });

        await expectKeysOutlastTheSave(save);
        expect(remoteLogout.broadcastLogout, "a jelzés onnan jött: nincs kinek visszaszólni").not.toHaveBeenCalled();
        expect(remoteLogout.broadcastRejection, "a jelzés onnan jött: nincs kinek visszaszólni").not.toHaveBeenCalled();
    });

    it("a SZERVER 401-e: ugyanaz a helyi lezárás", async () => {
        const save = pendingEditorSave();
        await signIn();
        answerTodosWith401();

        await userEvent.click(screen.getByRole("button", {name: "kérés"}));

        await expectKeysOutlastTheSave(save);
        expect(remoteLogout.broadcastRejection, "a többi lap is halott: szólni kell nekik").toHaveBeenCalledTimes(1);
    });

    it("egy lapon EGY lezárás: a további 401-ek és jelzések nem dobják el a kulcsokat a futó mentés alól", async () => {
        /* Egy halott munkamenetben ez a gyakori eset: a mentés, a párhuzamos lekérések és a másik
           lap jelzése mind ugyanazt mondja. Egy második lezárás semmire nem várna (a mentés
           másodszor azonnal teljesül), és a futó mentés alól dobná el a kulcsokat. */
        const save = pendingEditorSave();
        await signIn();
        answerTodosWith401();
        await userEvent.click(screen.getByRole("button", {name: "kérés"}));
        await waitFor(() => expect(save.calls()).toBe(1));

        await userEvent.click(screen.getByRole("button", {name: "kérés"}));
        act(() => { remoteLogout.fire(); });
        await settle();

        expect(remoteLogout.broadcastRejection, "egy már záró lap további 401-ei megismételték a jelzést")
            .toHaveBeenCalledTimes(1);
        expect(clearMasterKey, "egy második lezárás a futó mentés alól dobta el a mesterkulcsot").not.toHaveBeenCalled();
        expect(hasDraftKey(), "egy második lezárás a futó mentés alól dobta el a piszkozat-kulcsot").toBe(true);
        expect(vi.mocked(reloadToRoot), "egy második lezárás a futó mentés alatt újratöltött").not.toHaveBeenCalled();

        await act(async () => { save.release(); });
        await waitFor(() => expect(vi.mocked(reloadToRoot)).toHaveBeenCalledTimes(1));
        expect(clearMasterKey).toHaveBeenCalledTimes(1);
    });

    it("egy KIJELENTKEZETT lapon a másik lap jelzése és egy 401 semmit nem tesz - a lap utána belép, és le is tud zárni", async () => {
        /* A belépő képernyőn nincs mit lezárni. Ha a lezárás itt is lefutna, a lap újratöltene (a
           félig beírt jelszó elveszne), kilépne a kulcs-megosztásból, és élesítené az egy-lezárás
           őrt: egy későbbi belépés után a lap már nem tudna lezárni. */
        postSpy().mockImplementation((url) => {
            if (isEndpoint(url, ENDPOINTS.me) || isEndpoint(url, ENDPOINTS.todos)) return Promise.reject(unauthorized());
            return Promise.resolve(isEndpoint(url, ENDPOINTS.draftKey) ? axiosResponse(DRAFT_KEY) : axiosResponse(SESSION));
        });
        renderAuth();
        await waitFor(() => expect(screen.getByTestId("tudjuk")).toHaveTextContent("true"));
        expect(screen.getByTestId("belepett")).toHaveTextContent("false");

        act(() => { remoteLogout.fire(); });
        await userEvent.click(screen.getByRole("button", {name: "kérés"}));
        await settle();

        expect(vi.mocked(reloadToRoot), "a belépő képernyő újratöltött").not.toHaveBeenCalled();
        expect(stopSharingMasterKey, "a kijelentkezett lap kilépett a kulcs-megosztásból").not.toHaveBeenCalled();
        expect(remoteLogout.broadcastRejection, "egy kijelentkezett lap 401-e lezárta volna a többit").not.toHaveBeenCalled();

        // A lap ezután belép, és egy másik lap kilépésére rendben lezár: az őr nem ragadt be.
        const save = pendingEditorSave();
        await userEvent.click(screen.getByRole("button", {name: "belépés"}));
        await waitFor(() => expect(hasDraftKey()).toBe(true));
        act(() => { remoteLogout.fire(); });
        await expectKeysOutlastTheSave(save);
    });

    /* A 401 A TÖBBI LAPNAK IS SZÓL (a user döntése, 2026-12-04; sessionBroadcast.ts). A jelzés a
       kérés INDULÁSÁNAK idejét viszi, és az a lap, amelyik ennél később lépett be, nem zár le: a
       kérés még a régi sütivel ment, az elutasítása a régi munkamenetről szól. */
    describe("a 401-jelzés és az őre", () => {
        it("a saját 401-e után a kérés INDULÁSÁNAK idejével szól, nem a feltétel nélküli jelzéssel", async () => {
            const save = pendingEditorSave();
            await signIn();
            answerTodosWith401();
            const beforeRequest = Date.now();

            await userEvent.click(screen.getByRole("button", {name: "kérés"}));

            await waitFor(() => expect(remoteLogout.broadcastRejection).toHaveBeenCalledTimes(1));
            const sentAt = remoteLogout.broadcastRejection.mock.lastCall?.[0];
            expect(sentAt).toBeGreaterThanOrEqual(beforeRequest);
            expect(sentAt).toBeLessThanOrEqual(Date.now());
            expect(remoteLogout.broadcastLogout, "a 401 nem vont vissza semmit").not.toHaveBeenCalled();
            await expectKeysOutlastTheSave(save);
        });

        it("egy másik lap 401-jelzése NEM zárja le azt a lapot, amelyik a kérés indulása UTÁN lépett be", async () => {
            const save = pendingEditorSave();
            const beforeLogin = Date.now();
            await signIn();

            act(() => { remoteLogout.fire({kind: "rejected", sentAt: beforeLogin - 1}); });
            await settle();

            expect(save.calls(), "a régi munkamenet végének jelzése lezárást indított").toBe(0);
            expect(stopSharingMasterKey).not.toHaveBeenCalled();
            expect(screen.getByTestId("belepett")).toHaveTextContent("true");

            // Kontroll: a belépés UTÁN indult kérés elutasítása már erről a munkamenetről szól.
            act(() => { remoteLogout.fire({kind: "rejected", sentAt: Date.now()}); });
            await expectKeysOutlastTheSave(save);
            expect(remoteLogout.broadcastRejection, "a jelzés onnan jött: nincs kinek visszaszólni").not.toHaveBeenCalled();
        });

        it("a lap, amelyik NEM MAGA lépett be (a /me-ből tudja a munkamenetet), minden 401-jelzésre lezár", async () => {
            /* Egy ilyen lap a munkamenetet örökölte - hogy az a jelzett kérésnél régebbi-e, nem
               tudhatja. A biztonságos irány a lezárás; az újratöltés után egy feloldott lap jelszó
               nélkül visszaadja neki a kulcsot. */
            const save = pendingEditorSave();
            renderAuth();
            await waitFor(() => expect(screen.getByTestId("belepett")).toHaveTextContent("true"));
            await waitFor(() => expect(hasDraftKey()).toBe(true));

            act(() => { remoteLogout.fire({kind: "rejected", sentAt: 1}); });

            await expectKeysOutlastTheSave(save);
        });

        it("egy BELÉPÉS ELŐTT indult saját kérés 401-e nem zárja le a friss belépést, és nem is szól", async () => {
            let rejectPending: (reason: unknown) => void = () => {};
            postSpy().mockImplementation((url) => {
                if (isEndpoint(url, ENDPOINTS.me)) return Promise.reject(unauthorized());
                if (isEndpoint(url, ENDPOINTS.todos)) return new Promise<never>((_, reject) => { rejectPending = reject; });
                return Promise.resolve(isEndpoint(url, ENDPOINTS.draftKey) ? axiosResponse(DRAFT_KEY) : axiosResponse(SESSION));
            });
            renderAuth();
            await waitFor(() => expect(screen.getByTestId("tudjuk")).toHaveTextContent("true"));
            await userEvent.click(screen.getByRole("button", {name: "kérés"}));
            // A kettő közé idő kell: az őr ezredmásodperces időpontokat hasonlít.
            await act(() => new Promise<void>((resolve) => { setTimeout(resolve, 5); }));
            await userEvent.click(screen.getByRole("button", {name: "belépés"}));
            await waitFor(() => expect(hasDraftKey()).toBe(true));

            await act(async () => { rejectPending(unauthorized()); });
            await settle();

            expect(screen.getByTestId("belepett"), "a régi kérés 401-e kiléptette a friss belépést").toHaveTextContent("true");
            expect(stopSharingMasterKey).not.toHaveBeenCalled();
            expect(vi.mocked(reloadToRoot)).not.toHaveBeenCalled();
            expect(remoteLogout.broadcastRejection, "a régi munkamenet végéről szólt a többi lapnak").not.toHaveBeenCalled();
        });
    });

    /* A HÁTTÉRBELI MEGÚJÍTÁS 401-E is a munkamenet vége (a user döntése, 2026-12-08): ugyanaz a
       lezárás és ugyanaz a jelzés, mint bármely kérés 401-énél. Néma 401-gyel egy halott
       munkamenetű lap a kulcsaival együtt nyitva maradt, amíg egy valódi kérése 401-et nem kapott.

       A megújítás aktivitásra indul, legfeljebb ötpercenként (contexts/auth.tsx): az öt percet nem
       várjuk ki, csak a `Date`-et állítjuk előre. Minden más időzítő valódi marad, így a belépés és
       a lezárás ugyanúgy fut, mint a blokk többi tesztjében. */
    describe("a háttérbeli megújítás 401-e", () => {
        beforeEach(() => { vi.useFakeTimers({toFake: ["Date"]}); });
        afterEach(() => { vi.useRealTimers(); });

        const refreshCalls = () => postSpy().mock.calls.filter(([url]) => isEndpoint(url, ENDPOINTS.refresh));
        const answerRefreshWith = (failure: unknown) => postSpy().mockImplementation((url) =>
            isEndpoint(url, ENDPOINTS.refresh) ? Promise.reject(failure) : Promise.resolve(axiosResponse(SESSION)));

        // Öt perccel a belépés után egy egérmozdulat: ez indítja a megújítást. Az indulás idejét adja.
        async function refreshOnActivity(): Promise<number> {
            vi.setSystemTime(Date.now() + 5 * 60 * 1000);
            const startedAt = Date.now();
            await act(async () => { window.dispatchEvent(new MouseEvent("mousemove")); });
            expect(refreshCalls(), "a megújítás el sem indult - a teszt vak volna").toHaveLength(1);
            return startedAt;
        }

        it("ugyanaz a helyi lezárás, és a többi lapnak is szól, a megújítás indulásának idejével", async () => {
            const save = pendingEditorSave();
            await signIn();
            answerRefreshWith(unauthorized());

            const refreshedAt = await refreshOnActivity();

            await expectKeysOutlastTheSave(save);
            expect(remoteLogout.broadcastRejection).toHaveBeenCalledTimes(1);
            expect(remoteLogout.broadcastRejection).toHaveBeenCalledWith(refreshedAt);
            expect(remoteLogout.broadcastLogout, "a 401 nem vont vissza semmit").not.toHaveBeenCalled();
        });

        it("más bukás NEM zár le (kontroll): egy 503 csak annyit mond, hogy most nem tudjuk", async () => {
            const save = pendingEditorSave();
            await signIn();
            answerRefreshWith({response: {status: 503}});

            await refreshOnActivity();
            await settle();

            expect(save.calls(), "egy ideiglenes szerverhiba lezárást indított").toBe(0);
            expect(stopSharingMasterKey).not.toHaveBeenCalled();
            expect(screen.getByTestId("belepett")).toHaveTextContent("true");
            expect(remoteLogout.broadcastRejection).not.toHaveBeenCalled();
        });
    });
});
