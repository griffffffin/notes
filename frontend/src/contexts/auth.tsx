import axios from "axios";
import type {AxiosResponse} from "axios";
import {useCallback, useEffect, useMemo, useRef, useState} from "react";
import type {ReactNode} from "react";
import {AuthContext} from "./auth-context";
import type {Auth} from "./auth-context";
import {sessionSchema} from "../types/api";
import type {Session} from "../types/api";
import {ENDPOINTS} from "../endpoints";
import type {Endpoint} from "../endpoints";
import {ACTIVITY_EVENTS, IDLE_LOGOUT_MS} from "../idle";
import {lastBrowserActivity, noteActivity, restartActivityClock} from "../browserActivity";
import {responseStatus} from "../httpError";
import {BACKEND_URL} from "../backendUrl";
import {logRequestError} from "../log";
import {dropDraftKey, useDraftKeySession} from "../draftKeySession";
import {clearMasterKey, stopSharingMasterKey} from "../masterKeySession";
import {broadcastLogout, broadcastRejection, subscribeRemoteLogout} from "../sessionBroadcast";
import {parseResponse, reportContractFault} from "../contractFault";
import {flushPendingSaves} from "../pendingSave";
import {reloadToRoot} from "../reload";
// Időkorlát + süti minden kéréshez - a miértje a modulban.
import {withSession} from "../sessionRequest";

/* Bejelentkezés és szerverhívás egy helyen.

   A MUNKAMENET A SZERVERÉ. A token HttpOnly sütiben él, amit ez a kód NEM LÁT és
   nem is tud beállítani (backend/src/tokenCookie.js) - a böngésző küldi minden
   kéréssel, a `withCredentials` hatására. Ennek két következménye van, és
   mindkettő végigfut ezen a fájlon:

     - a bejelentkezettséget MEGKÉRDEZNI kell (POST /me), nem kiolvasni;
     - a kijelentkezés SZERVER-MŰVELET: ha nem ér célba, a munkamenet él tovább,
       és nincs mit eldobnunk helyben.

   A 401 továbbra is kijelentkezésnek számít: ilyenkor a szerver mondta ki, hogy
   nincs érvényes munkamenet. */

/* A tétlenségi kijelentkezés határa (IDLE_LOGOUT_MS) az idle.ts-ben van, a
   szerkesztők autosave-órájával EGY helyen: a kettő viszonya (az autosave
   hamarabb sül el) az, ami a mentetlen munkát megvédi. Az érték emellett
   SZÁNDÉKOSAN egyezik a token szerveroldali élettartamával (backend/src/token.js:
   15m) - így a felület és a munkamenet egyszerre jár le. A két csomag közti
   kötést a backend/src/frontendContract.test.js őrzi.

   A TÉTLENSÉG A BÖNGÉSZŐÉ, nem a lapé: tétlen az, aki EGYIK lapon sem csinál
   semmit (browserActivity.ts). A token megújítása is bemenethez kötött (lent), tehát
   mire a böngésző negyed órája tétlen, a közös sütiben ülő token is lejárt -
   legfeljebb egy kérés-késésnyi ideig él még. Ezért a tétlenségi kijelentkezés
   csak HELYBEN zárja le a munkamenetet (signOutLocally), a szervert nem hívja:
   más lap vagy eszköz munkamenetéhez így nem nyúlhat. */

/* A megújítást AKTIVITÁS váltja ki, nem az óra - így a lejárat mindig a legutóbbi
   tevékenységhez igazodik, és tétlen munkamenetet soha nem hosszabbít meg. Az
   egérmozgás másodpercenként sokszor tüzel, ezért fékezzük. */
const REFRESH_EVERY_MS = 5 * 60 * 1000;

// Ilyen sűrűn nézzük, tétlen vagy-e. Egy perc pontosság bőven elég egy negyed
// órás határhoz, és észrevehetetlen terhelés.
const IDLE_CHECK_MS = 60 * 1000;

export function AuthProvider({children}: {children: ReactNode}) {
    /* A MUNKAMENET HÁROM ÁLLAPOTA. `undefined` = még nem tudjuk (úton a válasz),
       `null` = bizonyítottan nincs, objektum = van. A harmadik állapot azért kell,
       mert a bejelentkezettség többé nem olvasható ki azonnal: ha a "még nem
       tudjuk" összemosódna a "nincs"-csel, a felület minden indulásnál
       felvillantaná a belépő képernyőt. */
    const [session, setSession] = useState<Session | null | undefined>(undefined);
    /* NEM TUDTUK MEGKÉRDEZNI (hálózat, időtúllépés, alvó szerver). Külön a
       `null`-tól: ez NEM kijelentkezettség, és nem is szabad annak mutatni. */
    const [sessionFailed, setSessionFailed] = useState(false);
    /* A KIJELENTKEZÉS ELBUKOTT. A süti a szerveré: ha a /logout nem ér célba, a
       munkamenet ÉL, és nincs mit eldobnunk helyben - azt állítani, hogy
       kiléptünk, hazugság volna. */
    const [logoutFailed, setLogoutFailed] = useState(false);
    /* Épp a kijelentkezés mentésére várunk-e. KÉSLELTETVE gyullad ki (300 ms):
       egy egészséges mentés századmásodpercek alatt lefut, és egy azonnal
       megjelenő karika csak villanna egyet. */
    const [showsLogoutSpinner, setShowsLogoutSpinner] = useState(false);
    /* FUT-E A KIJELENTKEZÉS - a karikával ellentétben AZONNAL igaz. A navbar
       ebből tudja, hogy a linkjei már nem kattinthatók (a lap mindjárt elmegy);
       a karika villanása zavaró volna, a linkek letiltása nem, tehát a kettő nem
       várhat ugyanannyit. */
    const [isLoggingOut, setIsLoggingOut] = useState(false);
    /* Ref és nem state: minden egérmozdulat olvassa, és senki nem jeleníti meg -
       state-ként minden egérmozdulat újrarajzolná az appot. (A tétlenség órája nem
       itt él, hanem böngésző-szinten: browserActivity.ts.) */
    const lastRefresh = useRef(Date.now());
    /* EGY LAPON EGY LEZÁRÁS. A lezárást több esemény is kiválthatja, akár egyszerre: egy halott
       munkamenetben a függő mentés, a párhuzamos lekérések és a másik lap jelzése mind 401-et kap vagy
       kilépést jelez. Egy második lezárás nem várna semmit (a szerkesztő a mentését másodszor nem
       indítja el), tehát AZONNAL eldobná a kulcsokat és újratöltene - a még futó mentés alól, a
       piszkozat megszületése előtt. Ezért amíg egy lezárás tart, a többi kiváltó nem indít újat. Csak
       a kézi kijelentkezés BUKÁSA nyitja újra (l. `logout`): ott a munkamenet a szerveren élhet, és a
       felhasználó újrapróbálhatja. Ref, nem state: két, ugyanabban a pillanatban érkező kiváltónak is
       látnia kell, a state pedig csak a következő renderben frissülne. */
    const closing = useRef(false);
    /* VAN-E MIT HELYBEN LEZÁRNI: csak egy élő munkamenetet (bejelentkezett vagy zárolt lap). A
       belépő képernyőn, vagy amíg a /me válasza úton van, a másik lap jelzése és egy 401 semmit nem
       tesz. Különben a belépő képernyő újratöltene (a félig beírt jelszó elveszne), a lap kilépne a
       kulcs-megosztásból, és élesítené a lezárás-őrt: egy későbbi belépés után már nem tudna
       lezárni. Ref, mert a kiváltók a renderen kívül érkeznek: a stabil `signOutLocally` a friss
       állapotot innen látja. */
    const hasSession = useRef(false);
    useEffect(() => { hasSession.current = Boolean(session); }, [session]);
    /* MIKOR LÉPETT BE EZ A LAP (a saját belépése vagy regisztrációja, `login`). A 401-jelzés őre
       (endRejectedSession, és a többi lap jelzésére lent): egy kérés, amely ennél KORÁBBAN indult,
       még a régi sütivel ment, tehát az elutasítása a régi munkamenetről szól, nem erről. 0, ha a
       lap a munkamenetét nem maga indította (a /me-ből tudja): akkor minden ilyen jelzés rá is
       vonatkozik. Az idő a `login` hívásáé, nem a süti megérkezéséé: a belépő űrlap közben még
       feloldja a mesterkulcsot (components/User/entry.tsx; Argon2id, nagyjából egy másodperc). Ez az
       időablak csak akkor számít, ha az új munkamenet is ennyi időn belül véget ér, és akkor is csak
       annyiban, hogy a lap a saját következő kérésénél tudja meg. */
    const loggedInHereAt = useRef(0);

    /* KI VAN BEJELENTKEZVE - a lapbetöltés első kérdése.

       A HIBAÁGAK KÜLÖNBÖZNEK, és ez a lényeg. A 401 azt jelenti, hogy a SZERVER
       mondta ki: nincs munkamenet - ilyenkor `null`, mehet a belépő képernyő.
       Minden más (hálózati hiba, időtúllépés, 503 a zárt kötet miatt) csak annyit
       jelent, hogy MOST NEM TUDJUK. Abból kijelentkeztetni azt a felhasználót,
       aki be van jelentkezve, néma hazugság volna - ezért marad az "ismeretlen"
       állapot, és a felület újrapróbálást kínál. */
    const loadSession = useCallback(() => {
        setSessionFailed(false);
        axios.post<unknown>(BACKEND_URL + ENDPOINTS.me, {}, withSession)
            .then((response) => {
                const answer = parseResponse(sessionSchema, response.data, ENDPOINTS.me);
                setSession((current) => current === undefined ? answer : current);
            })
            .catch((error: unknown) => {
                reportContractFault(error);
                if (responseStatus(error) === 401)
                    return setSession((current) => current === undefined ? null : current);
                logRequestError(error);
                setSessionFailed(true);
            });
    }, []);

    /* MIÉRT CSAK AZ "ISMERETLEN" ÁLLAPOTOT TÖLTI KI a fenti válasz - és miért nem
       egyszerűen `setSession(answer)`.

       Ez a lekérés a lapbetöltéskor indul, és a válasza KÉSHET. Közben a
       felhasználó már be is jelentkezhet (a belépő űrlap nem várja meg), ki is
       léphet, vagy egy 401 kiléptetheti. Ha a késve érkező /me-válasz felülírná az
       azóta megtörtént eseményt, az visszaforgatná az időt: egy 401-es /me
       kidobná a frissen bejelentkezett felhasználót, egy sikeres pedig
       visszahozná a kijelentkezettet.

       MÉRVE: a tétlenségi tesztek pontosan ezt fogták meg - ott a bejelentkezés a
       /me válasza ELŐTT történt, és a késve érkező 401 kiléptetett.

       A szabály tehát: a /me a KEZDETI állapotot deríti fel, és semmi mást nem ír
       felül. Minden későbbi tényt (belépés, kilépés, 401) a saját eseménye ír. */



    useEffect(loadSession, [loadSession]);

    /* A BELÉPÉS UTÁN nincs mit eltenni: a tokent a szerver már sütibe tette. Ez a
       hívás csak TUDATJA a felülettel, hogy megvan a munkamenet - így nem kell
       fölösleges /me kört futni közvetlenül a bejelentkezés után. */
    const login = useCallback((newSession: Session) => {
        loggedInHereAt.current = Date.now();
        setSessionFailed(false);
        setSession(newSession);
    }, []);

    /* A MUNKAMENETEK VISSZAVONÁSA A SZERVEREN. Nem elég a sütit eldobni (nem is
       tudnánk: HttpOnly): a token a lejáratáig élne, és a /refresh minden érvényes
       tokenért frisset ad. Ez a hívás növeli a fiók munkamenet-verzióját, amitől
       MINDEN eddig kiadott token azonnal érvénytelen lesz - és a szerver a sütit
       is törli (backend/src/controllers/Users/logout.js).

       NEM a handleAxios-on megy: az visszahívásokkal dolgozik, nekünk viszont
       PROMISE kell - a válasz megérkezése az, amihez a továbblépést kötjük. */
    const revokeSessions = useCallback(() =>
        axios.post<unknown>(BACKEND_URL + ENDPOINTS.logout, {}, withSession), []);

    /* A MUNKAMENET HELYI LEZÁRÁSA - minden kijelentkezés KÖZÖS része: a kézié
       (logout) és a helyié (signOutLocally: tétlenség, másik lap, 401). Csak abban
       különböznek, mi jön a mentések lefutása UTÁN (`finish`): a kézi a szerveren is
       visszavon, a helyi nem.

       MEGVÁRJA a szerkesztő függő mentését - ugyanaz a szabály, ami a navigációra
       már érvényes. A `void` KIMONDVA: a mentésekre nem itt várunk, a lánc a háttérben
       fut tovább. Igazat ad, ha EZ a hívás indította a lezárást; hamisat, ha már egy
       másik tart (`closing`). */
    const endSession = useCallback((finish: () => void): boolean => {
        if (closing.current) return false;
        closing.current = true;
        /* A KULCS-MEGOSZTÁSBÓL AZONNAL kilépünk: a mesterkulcs a mentések végéig még itt
           marad, de ebben a résben egy másik lapnak már nem adhatjuk tovább, és mástól sem
           fogadunk el kulcsot (masterKeySession.ts). */
        stopSharingMasterKey();
        setLogoutFailed(false);
        setIsLoggingOut(true);
        const showSpinner = setTimeout(() => setShowsLogoutSpinner(true), 300);
        void flushPendingSaves(() => {
            /* A PISZKOZAT-KULCS ELDOBÁSA a mentés-láncok TELJES lefutásához van
               kötve, nem a 3 másodperces határidőhöz: a lánc végén épp az a
               piszkozat születik meg, ami a mentetlen munkát őrzi, és kulcs
               nélkül azt már nem lehetne kiírni. */
            dropDraftKey();
            /* A MESTERKULCS ELDOBÁSA is IDE, a mentés-láncok lefutása UTÁN - nem a
               kattintáshoz kötve. A függő mentések a tartalmat MÉG a mesterkulccsal
               titkosítják (e2ee/content.ts); ha a kulcsot előbb dobnánk el, épp a
               kijelentkezéskori mentés hasalna el (a titkosítás zároltan dob). Ugyanaz az elv,
               mint a piszkozat-kulcsnál. */
            clearMasterKey();
            /* A VISSZAVONÁS ÉS AZ ÚJRATÖLTÉS IS IDE VAN KÖTVE (a `finish`-ben), nem a
               határidőhöz. A visszavonás azért, mert a megnövelt verzió minden korábbi
               tokent megöl: a mentés ELŐTT lefutva 401-gyel ölné meg a még úton lévő
               mentést. Az újratöltés azért, mert ELDOBJA a lapot - vele a háttérben
               futó újrapróbálást és a végén születő piszkozatot is. */
            finish();
        }).finally(() => {
            clearTimeout(showSpinner);
            setShowsLogoutSpinner(false);
            setIsLoggingOut(false);
            /* A FELÜLET ITT JELENTKEZIK KI - legkésőbb a 3 másodperces határidőnél
               (pendingSave.ts), akkor is, ha a mentés-lánc még fut. A felhasználó
               kilépni akart; nem várakoztathatjuk a végtelenségig.

               Ez CSAK a felület állapota. A kézi úton a munkamenetet a szerver vonja
               vissza, a láncok tényleges végén - a köztes időben a még futó mentés a
               sütivel ugyanúgy célba ér, épp ezért nem itt szakítjuk el. (A helyi úton
               a munkamenet már véget ért, vagy a token lejárata zárja le; ott egy még
               futó mentés 401-et kap, és a munkát a piszkozat őrzi meg.) Ha a
               visszavonás elbukik, arról a `logoutFailed` szól: a felület
               kijelentkezett, de a munkamenet a szerveren ÉLHET, és ezt ki kell mondani. */
            setSession(null);
        });
        return true;
    }, []);

    /* A KÉZI KIJELENTKEZÉS - MINDENHONNAN: a mentések után a fiók minden
       munkamenetét visszavonja a szerveren (a telefonét is), és szól a többi lapnak. */
    const logout = useCallback(() => endSession(() => {
        // A visszavonás indulása: ha 401-et kap, a többi lapnak ezzel az idővel szólunk (lent).
        const sentAt = Date.now();
        void revokeSessions()
            .then(() => {
                /* A MUNKAMENET ELDOBÁSA a sikerhez van kötve, nem a
                   kattintáshoz: innentől bizonyítottan nincs mit őrizni (a
                   szerver a sütit is törölte). Az újratöltés úgyis eldobja az
                   egész lapot, de a kettő közti pillanatban sem szabad
                   bejelentkezettnek látszania. */
                /* SZÓLUNK A TÖBBI LAPNAK - a visszavonás a fiók MINDEN munkamenetét
                   megölte (account-szintű tokenVersion), tehát a nyitva maradt lapok is
                   ki vannak léptetve; enélkül csak a következő kérésüknél tudnák meg, és
                   addig kint maradna a dekódolt tartalom. Az újratöltés ELŐTT hívjuk,
                   hogy a jelzés biztosan elmenjen (l. sessionBroadcast.ts). */
                broadcastLogout();
                setSession(null);
                reloadToRoot();
            })
            /* HA A VISSZAVONÁS ELBUKIK, NEM TÖLTÜNK ÚJRA, és nem is állítjuk,
               hogy kiléptünk. Ez változás a süti-alapú munkamenettel: korábban
               a kliens maga dobta el a tokent, tehát a kilépés helyben akkor is
               megtörtént, ha a szerver nem válaszolt. A HttpOnly sütit viszont
               nem tudjuk eldobni - ha a kérés nem ért célba, a munkamenet ÉL
               TOVÁBB. Újratöltve a felhasználó bejelentkezve találná magát,
               miután azt hitte, kilépett; ez a "hiba, ami normálisnak látszik"
               legrosszabb fajtája. Ezért inkább kimondjuk, és marad a
               munkamenet - a felület jelzi, és újra lehet próbálni. */
            .catch((error: unknown) => {
                /* A 401 ITT SIKER, NEM HIBA - és ez a különbségtétel a lényeg.
                   A /logout az `auth` MÖGÖTT áll (backend/src/routes.js): 401-et
                   akkor kapunk, ha a token MÁR érvénytelen - lejárt (egy sokáig
                   tétlenül álló lapon a gomb megelőzheti a percenkénti tétlenségi
                   ellenőrzést), vagy egy másik lapon/kérésen már visszavonták a
                   munkamenetet (tokenVersion-eltérés, middleware/auth.js). Ilyenkor
                   NINCS mit visszavonni: a munkamenet már nincs, a kijelentkezés
                   eredménye pontosan megvan. Ugyanaz a szabály, amit az app mindenhol
                   követ (handleAxios, loadSession fentebb): 401 = a munkamenet elmúlt.
                   Hibaként mutatni - és a gombbal újrapróbáltatni, ami megint
                   401-et adna - beragadó, hazug állapot volna. Tehát ugyanazt
                   tesszük, mint a sikerág: eldobjuk a helyi munkamenetet és
                   újratöltünk a belépő képernyőre. */
                if (responseStatus(error) === 401) {
                    /* A 401 is a munkamenet vége (lejárt vagy máshol visszavonták) - a
                       többi lap ugyanúgy halott, ezért itt is szólunk nekik. Ugyanazzal a
                       jelzéssel, mint bármely kérés 401-énél (endRejectedSession): ez a
                       kérés nem vont vissza semmit, csak kiderítette, hogy a munkamenet,
                       amellyel indult, már nem él - egy azóta belépett lapot ez nem érint. */
                    broadcastRejection(sentAt);
                    setSession(null);
                    return reloadToRoot();
                }
                /* MINDEN MÁS valódi bukás (hálózati hiba, időtúllépés, 503 a zárt
                   DB miatt, 500): a munkamenet a szerveren ÉLHET, ezért nem
                   állítjuk, hogy kiléptünk - kimondjuk (logoutFailed), és
                   újrapróbálhatóvá tesszük. */
                logRequestError(error);
                /* A LEZÁRÁS ÚJRA INDÍTHATÓ: a munkamenet a szerveren élhet, és a felület
                   újrapróbálást kínál (components/app.tsx). A kulcsok ettől nem jönnek
                   vissza - a mentések után már eldobtuk őket -, és a lap a kulcs-
                   megosztásba sem tér vissza. */
                closing.current = false;
                setLogoutFailed(true);
            });
    }), [endSession, revokeSessions]);

    /* A HELYI KIJELENTKEZÉS - a szerver hívása nélkül. Akkor fut, amikor a munkamenet nem
       a gombra ér véget, hanem MAGÁTÓL vagy MÁSHOL:
         - TÉTLENSÉG (lent, az óra): a böngésző negyed órája tétlen (EGYIK lapon sincs
           bemenet, browserActivity.ts), tehát a token is lejárt, vagy egy kérés-késésnyi
           időn belül lejár;
         - EGY MÁSIK LAP SZÓLT (sessionBroadcast.ts): kilépett (a fiók minden munkamenetét
           visszavonta), vagy egy kérésére 401-et kapott;
         - A SZERVER 401-ET ADOTT egy kérésünkre, a háttérbeli megújításra is (handleAxios →
           endRejectedSession): a munkamenet lejárt, vagy máshol (egy másik eszközön) visszavonták.
       Csak élő munkamenetnél fut (`hasSession`, fent): egy kijelentkezett lapon nincs mit lezárni.
       A /logout-ot egyik sem hívja. A másik kettőnél nincs mit visszavonni; a tétlenségnél
       pedig az a fiók MINDEN munkamenetét visszavonná, a telefonét is (mérve: auth.test.tsx,
       „Tétlenség több lappal") - azt csak a felhasználó kérheti, a gombbal.

       A LEZÁRÁS UGYANAZ, mint a kézinél (endSession): előbb a függő mentések, aztán a két
       kulcs, végül az újratöltés. Egy halott munkamenetben a mentés 401-et kap, de a munka nem
       vész el: a tartalmat MÉG a mesterkulcs titkosítja, a bukás után pedig a piszkozat a
       piszkozat-kulccsal megszületik. Ha a kulcsok előbb mennének el, a mentés már a
       titkosításnál elhasalna, piszkozat nélkül.

       A felület a BELÉPŐ képernyőre kerül, nem a lock-képernyőre: a lejárt tokennel a
       feloldás utáni első kérés 401-et kapna, és a jelszót kétszer kérnénk; a be nem
       iratkozott fióknak pedig lock-képernyője sincs. Az újratöltés ugyanazért kell, mint a
       kézi kijelentkezésnél (reload.ts): a dokumentummal együtt a memóriában maradt
       tartalom is elmegy. Igazat ad, ha EZ a hívás indította a lezárást. */
    const signOutLocally = useCallback((): boolean => {
        if (!hasSession.current) return false;
        return endSession(() => {
            setSession(null);
            reloadToRoot();
        });
    }, [endSession]);

    /* A SZERVER ELUTASÍTOTTA EGY KÉRÉSÜNKET (401): a munkamenet, amellyel a kérés ELINDULT,
       véget ért - lejárt, vagy máshol visszavonták. Helyben lezárunk, és a többi lapnak is szólunk
       (sessionBroadcast.ts; a user döntése, 2026-12-04): a süti közös, tehát az ő munkamenetük is
       halott, és jelzés nélkül csak a saját következő kérésüknél tudnák meg - addig a kulcs a
       memóriájukban maradna.
         - Egy a BELÉPÉSÜNK ELŐTT indult kérés még a régi sütivel ment: az elutasítása a régi
           munkamenetről szól, a mostanit nem érinti (`loggedInHereAt`). A többi lap ugyanezt az
           őrt alkalmazza a jelzésünkre (lent).
         - Csak az a hívás szól, amelyik a lezárást el is indította: egy már záró lap további
           401-ei (a függő mentése, a párhuzamos kérései) nem ismétlik a jelzést, és egy
           kijelentkezett lap nem szól. */
    const endRejectedSession = useCallback((sentAt: number) => {
        if (sentAt < loggedInHereAt.current) return;
        if (signOutLocally()) broadcastRejection(sentAt);
    }, [signOutLocally]);

    /* AZ EGYETLEN SZERVERHÍVÓ. A hitelesítés a sütiből megy (withSession), tehát
       tokent sem átadni, sem zárványolni nem kell - a korábbi `authToken`
       felülíró paraméter ezzel megszűnt. A szerkesztők leváláskori mentése is
       ugyanezen az úton megy: a süti akkor is ott van, amikor a React-fa már
       lebomlott. */
    const handleAxios = useCallback((
        // Csak létező végpont adható át (l. endpoints.ts).
        url: Endpoint,
        data: unknown,
        then: (response: AxiosResponse<unknown>) => void,
        catchError: (error: unknown) => void,
    ): void => {
        /* A `<unknown>` KIMONDVA: az axios alapértelmezése `any` volna, ami
           csendben mindent átengedne - épp azt a védelmet kapcsolná ki, amiért a
           válasz típusa `unknown` lett (l. auth-context.ts).

           A láncot elindítjuk, de NEM adjuk ki (nincs `return`): a hívó a
           visszahívásokból dolgozik, és a lánc végén álló `.catch` miatt ez a
           promise sosem utasítódik el. */
        // A kérés indulása: egy 401-nél ez mondja meg, melyik munkamenet ért véget.
        const sentAt = Date.now();
        axios.post<unknown>(BACKEND_URL + url, data, withSession)
            .then(then)
            /* A hibaág típusa `unknown`, mert bármi ideérhet: hálózati hiba,
               időtúllépés, VAGY a fenti `then`-ben dobott kivétel. A 401
               felismerése az ALAKRA néz, nem arra, ki dobta (httpError.ts). */
            .catch((error: unknown) => {
                /* A 401 A MUNKAMENET VÉGE (lejárt, vagy máshol visszavonták): helyi
                   kijelentkezés a függő mentések után, és jelzés a többi lapnak
                   (endRejectedSession). */
                if (responseStatus(error) === 401) endRejectedSession(sentAt);
                /* A SZERZŐDÉS-HIBA KÖZPONTI KEZELÉSE: ez az egyetlen hely, ahol
                   egyszer kell kimondani, hogy a séma által elutasított választ a
                   felhasználónak ÉS a szerver naplójának is jelenteni kell
                   (contractFault.ts). A hívási helyek hibaága ettől függetlenül
                   fut tovább. */
                reportContractFault(error);
                catchError(error);
            });
    }, [endRejectedSession]);

    /* A PISZKOZAT-TITKOSÍTÁS KULCSA a munkamenethez tartozik, ezért itt, a
       munkamenet gazdájánál kérjük le - a mikorját és a miértjeit a hook mondja
       ki (draftKeySession.ts). */
    useDraftKeySession(session?.name ?? null);

    /* EGY MÁSIK LAP SZÓLT, hogy a munkamenet véget ért → itt is kilépünk, HELYBEN
       (signOutLocally). Két jelzés jöhet (sessionBroadcast.ts): a másik lap KILÉPETT - a fiók
       minden munkamenetét visszavonta, ez mindenkire vonatkozik -, vagy egy kérésére 401-et
       KAPOTT. Az utóbbi csak akkor vonatkozik ránk, ha a kérés a mi belépésünk után indult
       (`loggedInHereAt`); különben a régi munkamenetről szól. A mesterkulcs NEM megy el
       azonnal: egy nyitott szerkesztő előbb még titkosítva elmenti a munkáját - a mentés
       401-et kap, és a piszkozat őrzi meg -, és csak utána. Más lapnak közben már nem adjuk
       tovább (a lezárás első lépése), és ez a lezárás nem is szól tovább: a jelzés onnan
       jött. A `signOutLocally` stabil, ezért a feliratkozás egyszer fut. */
    useEffect(() => subscribeRemoteLogout((signal) => {
        if (signal.kind === "rejected" && signal.sentAt < loggedInHereAt.current) return;
        signOutLocally();
    }), [signOutLocally]);

    /* A BEJELENTKEZETTSÉG TÉNYE. A tétlenség-figyelés ettől függ, nem a `session`
       objektumtól: az minden megújításkor (5 percenként) új, és vele a tétlenség órája
       is újraindulna. */
    const isLoggedIn = Boolean(session);

    useEffect(() => {
        // Kijelentkezve (vagy amíg nem tudjuk) nincs mit lejáratni és figyelni.
        if (!isLoggedIn) return;
        /* A TÉTLENSÉG ÓRÁJA a munkamenettel indul ezen a lapon - a többi lapnak viszont
           NEM szól: egy betöltés nem bizonyítja, hogy valaki ott ül (browserActivity.ts). */
        restartActivityClock();
        lastRefresh.current = Date.now();

        const markActivity = () => {
            noteActivity();
            if (Date.now() - lastRefresh.current < REFRESH_EVERY_MS) return;
            lastRefresh.current = Date.now();
            /* A MEGÚJÍTÁS a sütit írja felül a szerveren, tehát itt nincs mit eltenni - a válasz
               sémáját mégis ellenőrizzük: ha a szerződés elcsúszik, arról tudni akarunk (a
               handleAxios jelenti, éles buildben is).

               A 401-E A MUNKAMENET VÉGE, mint bármely kérésé, ezért megy ez is a handleAxios-on:
               helyi lezárás a függő mentések után, és jelzés a többi lapnak (endRejectedSession).
               A háttérben érkező 401 sem visz el munkát: a lezárás megvárja a mentéseket, és ami
               nem ér célba, azt a piszkozat őrzi (endSession). Ha viszont néma volna, egy halott
               munkamenetű lap a kulcsaival együtt nyitva maradna, amíg egy valódi kérése 401-et
               nem kap. A megújítás aktivitás mellett ötpercenként fut, így a halott munkamenet
               legkésőbb ennyi idő alatt kiderül.

               MINDEN MÁS bukás a felhasználó felé néma (hálózat, időtúllépés, 503): ez háttérmunka,
               és öt perc múlva a következő aktivitás újra megpróbálja. */
            handleAxios(ENDPOINTS.refresh, {},
                (response) =>
                    setSession(parseResponse(sessionSchema, response.data, ENDPOINTS.refresh)),
                logRequestError);
        };

        ACTIVITY_EVENTS.forEach((name) => window.addEventListener(name, markActivity, {passive: true}));
        /* A HATÁRT a böngésző UTOLSÓ aktivitásától mérjük, bármelyik lapon történt is:
           amíg egy másik lapon dolgoznak, ez a lap sem tétlen.

           A TÖBBI LAPNAK NEM SZÓLUNK: mindegyik ugyanabból a közös órából maga dönt, legfeljebb
           egy ellenőrzésnyi (IDLE_CHECK_MS) eltéréssel. Egy „kiléptem" jelzés egy olyan lapot
           is kiléptetne, amelynek friss aktivitás-jelzése épp úton van. */
        const idleCheck = setInterval(() => {
            if (Date.now() - lastBrowserActivity() >= IDLE_LOGOUT_MS) signOutLocally();
        }, IDLE_CHECK_MS);

        return () => {
            ACTIVITY_EVENTS.forEach((name) => window.removeEventListener(name, markActivity));
            clearInterval(idleCheck);
        };
    }, [isLoggedIn, signOutLocally, handleAxios]);

    /* A típus KIMONDVA (`: Auth`), nem csak következtetve: így ha a context
       szerződése bővül vagy változik, a hiba ITT jelentkezik - nem valamelyik
       távoli fogyasztónál, ahol a hiányzó mező már csak `undefined`-ként látszana. */
    const value: Auth = useMemo(() => ({
        session,
        isSessionKnown: session !== undefined,
        sessionFailed,
        retrySession: loadSession,
        isLoggedIn,
        login,
        logout,
        logoutFailed,
        isLoggingOut,
        showsLogoutSpinner,
        handleAxios,
    }), [session, isLoggedIn, sessionFailed, loadSession, login, logout, logoutFailed,
        isLoggingOut, showsLogoutSpinner, handleAxios]);

    return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
