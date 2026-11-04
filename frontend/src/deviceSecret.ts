/* AZ ESZKÖZ-TITOK LEKÉRÉSE (POST /devices/secret) - a helyi, titkosított tár kulcsának
   szerver-oldali fele (E2EE.md 6.5 O6, 6.6 F3b-2).

   MI AZ ESZKÖZ-TITOK. A helyi tár (a szekciók titkosított tükre az IndexedDB-ben) kulcsait két
   dologból vezetjük le: a mesterkulcsból és egy eszközönkénti titokból, amit a SZERVER őriz
   (e2ee/localKeys.ts `deriveLocalKeys`). A titok tartósan csak a szerveren él. Ha ott törlődik -
   kijelentkezés bármelyik eszközön, vagy 7 nap távollét -, a lemezen maradt tár a mesterkulccsal
   sem nyitható többé: a maradvány kriptográfiailag halott. Ez a modul csak LEKÉRI a titkot; a
   kulcsok levezetése és a tár megnyitása a hívó dolga.

   NÉGY KIMENET, mert a hívó mindegyikre MÁSHOGY lép - egy „sikerült / nem sikerült” itt kevés:

     - `secret`: a titok BÁJTJAI. A hívó a kulcs-levezetés után nullákkal felülírja őket (ami a
       memóriában sincs, azt a swap sem viheti lemezre - E2EE.md 1.). A válasz base64 SZÖVEGÉT
       viszont nem tudjuk felülírni: a JavaScript szövegei megváltoztathatatlanok, az csak a
       szemétgyűjtéssel tűnik el. Ez a böngészős környezet korlátja, nem ennek a modulnak a döntése.
     - `sessionEnded` (401): a munkamenet halott - például egy másik eszközön kijelentkeztek, és az
       minden tokent visszavont. Újrapróbálni értelmetlen; a hívó kiléptet.
     - `unavailable`: a titok most nem szerezhető meg. A hívó MEMÓRIA-MÓDBA lép: helyi tár nélkül
       dolgozik, minden indulás teljes letöltéssel. KAPU NINCS, és ez szándékos: a helyi tár
       gyorsítótár, nem a munka egyetlen példánya - nélküle lassabb az indulás, de semmi nem vész
       el. (A piszkozat-kulcsnál fordítva áll: kulcs nélkül a mentetlen szövegnek nem volna
       másolata, ezért ott kapu kell - l. draftKeySession.ts.)
     - `aborted`: a hívó lemondott (például kijelentkezés vagy zárolás a kérés közben). Nem
       jelentünk és nem naplózunk: ez nem hiba, hanem a hívó döntése.

   SOSEM DOB. Minden kimenet érték, nem kivétel: így a hívó egyiket sem felejtheti el - a
   TypeScript a `switch`-ben számon kéri -, és elkapatlan promise-hiba sem keletkezhet.

   MI MÚLÓ, ÉS MI VÉGLEGES - ezen múlik az újrapróbálás:

     - MÚLÓ: nincs válasz (hálózati hiba, időtúllépés), vagy 5xx - a szerver saját hibája, amit a
       szerver maga naplóz (serverError.js). Ezekre jár az újrapróbálás (saveRetry.ts: 1 s, majd
       3 s szünettel), és csak a harmadik bukás után `unavailable`. Ha egyetlen elejtett kérés
       azonnal memória-módba vinne, egy wifi-zökkenő miatt a teljes munkamenet helyi tár nélkül
       maradna.
     - VÉGLEGES: a 401 (a munkamenet nem éled fel) és a 429. A 429 a fiókonkénti korlát (60 kérés
       10 perc alatt, csúszó ablakkal, backend/src/routes.js); a `Retry-After` fejléce ennek a
       maradékát mondja, ami perceket is jelenthet - a másodperces újrapróbálás csak tovább
       fogyasztaná a keretet.
     - SZERZŐDÉS-HIBA (contractFault.ts): minden más 4xx (400, 403, 404, 413…) és a rossz alakú
       200-as válasz. Ezek a MI hibánk: a 400 azt jelenti, hogy a saját kódolónk
       (e2ee/localKeys.ts) rossz azonosítót adott, a 404 azt, hogy a végpont elköltözött. A
       többit ez a végpont ma nem adja; ha mégis érkezik, egy közénk ékelődött réteg adja (például
       egy jövőbeli fordított proxy), amiről a szerver nem is tud. Jelentjük, mert a szerver a
       400-at és a 404-et nem naplózza, és memória-módba lépünk: a felhasználó dolgozhat tovább.
       Újrapróbálás nincs - a saját hibánk attól nem múlik el.

   A LEMONDÁS (AbortSignal). A böngészők szabványos jele arra, hogy „erre már nincs szükség”: a
   hívó egy `AbortController`-t tart, annak `abort()`-jával mond le, és a jelét (`signal`) adja át
   nekünk. Három ponton figyeljük: a folyamatban lévő kérést az axios maga szakítja meg; a
   megérkezett, de még fel nem dolgozott választ eldobjuk; az újrapróbálás előtti szünetet pedig
   félbeszakítjuk, hogy a lánc ne várjon még másodperceket egy már érdektelen eredményre. */

import axios from "axios";
import {BACKEND_URL} from "./backendUrl";
import {parseResponse, reportContractFault, unexpectedStatusFault} from "./contractFault";
import {ENDPOINTS} from "./endpoints";
import {responseStatus} from "./httpError";
import {logRequestError} from "./log";
import {saveWithRetry} from "./saveRetry";
import {withSession} from "./sessionRequest";
import {deviceSecretSchema} from "./types/api";

export type DeviceSecretOutcome =
    | {readonly kind: "secret"; readonly secret: Uint8Array<ArrayBuffer>}
    | {readonly kind: "sessionEnded"}
    | {readonly kind: "unavailable"}
    | {readonly kind: "aborted"};

const SESSION_ENDED: DeviceSecretOutcome = {kind: "sessionEnded"};
const UNAVAILABLE: DeviceSecretOutcome = {kind: "unavailable"};
const ABORTED: DeviceSecretOutcome = {kind: "aborted"};

/* EGY PRÓBA EREDMÉNYE: vagy újrapróbálandó múló hiba (a hibával együtt, hogy a feladáskor
   naplózható legyen), vagy végleges kimenet. */
type AttemptResult =
    | {readonly retry: true; readonly error: unknown}
    | {readonly retry: false; readonly outcome: DeviceSecretOutcome};

const final = (outcome: DeviceSecretOutcome): AttemptResult => ({retry: false, outcome});

/* SZERZŐDÉS-HIBA: jelentés a Pi naplójába (oldalbetöltésenként egyszer, csak a végpont
   kulcsával), a részlet a fejlesztői naplóba, és memória-mód. */
function contractFault(fault: unknown): AttemptResult {
    reportContractFault(fault);
    logRequestError(fault);
    return final(UNAVAILABLE);
}

/* A HIBAÁG: a válasz STÁTUSZA dönt - valódi alak-ellenőrzéssel (httpError.ts), nem `as`-szal.
   Státusz nélkül (hálózati hiba, időtúllépés, bármi más) nem jutottunk el a szerverig, tehát
   múló a hiba. */
function afterFailure(error: unknown): AttemptResult {
    const status = responseStatus(error);
    if (status === undefined || status >= 500) return {retry: true, error};
    if (status === 401) return final(SESSION_ENDED);
    if (status === 429) {
        logRequestError(error);
        return final(UNAVAILABLE);
    }
    return contractFault(unexpectedStatusFault(ENDPOINTS.deviceSecret, status, error));
}

/* EGY PRÓBA. A lemondást a kérés ELŐTT és a válasz UTÁN is megnézzük: a kérés közbeni lemondást
   az axios hibaként adja vissza (CanceledError), és az ne induljon újrapróbálásnak - ez nem hiba,
   és nem is múló. */
async function tryOnce(deviceId: string, signal: AbortSignal): Promise<AttemptResult> {
    if (signal.aborted) return final(ABORTED);
    let data: unknown;
    try {
        /* A törzsben CSAK az azonosító megy: a felhasználót a szerver a sütiben utazó tokenből
           veszi (withSession), nem tőlünk. */
        const response = await axios.post<unknown>(BACKEND_URL + ENDPOINTS.deviceSecret, {deviceId},
            {...withSession, signal});
        data = response.data;
    } catch (error) {
        return signal.aborted ? final(ABORTED) : afterFailure(error);
    }
    if (signal.aborted) return final(ABORTED);
    try {
        return final({kind: "secret", secret: parseResponse(deviceSecretSchema, data, ENDPOINTS.deviceSecret)});
    } catch (fault) {
        return contractFault(fault);
    }
}

/* AZ ÚJRAPRÓBÁLÁS SZÜNETE, LEMONDHATÓAN. A saveWithRetry a várakozást kívülről kapja
   (`schedule`); ez a változat a szünet végét a lemondás is kiváltja. Ilyenkor a következő próbát
   nem kihagyjuk, hanem AZONNAL elindítjuk: a próba első dolga a lemondás ellenőrzése, tehát
   kérés nem indul, a lánc pedig `aborted`-dal véget ér. Így a lemondásról egyetlen helyen
   döntünk (a próbában), a szünet pedig nem tart ki még másodperceket.

   A figyelőt a rendes lejáratkor leszedjük, az időzítőt a lemondáskor töröljük. A jel élettartama
   a hívóé: egy ottfelejtett figyelő vagy időzítő még egy fölösleges próbát indítana egy már
   továbblépett láncban, és addig a lezárt lánc is a memóriában maradna. Ez TAKARÍTÁS, nem
   viselkedés: a fölösleges próba a lemondás-ellenőrzésen kérés nélkül megállna, tehát a kimenet,
   a kérések és a napló ugyanaz volna. Ezért nincs rá teszt (a mutáció-próba ezt a két sort
   egyenértékűnek mérte) - a hiányuk csak a figyelő élettartamában látszana. */
const abortableDelay = (signal: AbortSignal) => (next: () => void, delayMs: number): void => {
    const timer = setTimeout(finish, delayMs);
    signal.addEventListener("abort", finish, {once: true});
    function finish(): void {
        clearTimeout(timer);
        signal.removeEventListener("abort", finish);
        next();
    }
};

export async function fetchDeviceSecret(deviceId: string, signal: AbortSignal): Promise<DeviceSecretOutcome> {
    /* Alapból `unavailable`: ez a FELADÁS kimenete, amikor mindhárom próba múló hibával bukott (a
       saveWithRetry ilyenkor a fejlesztői naplót hívja). Minden végleges kimenetet a próba ír be. */
    let outcome = UNAVAILABLE;
    await saveWithRetry(
        (onSettled, onTransientFailure) => {
            void tryOnce(deviceId, signal).then((result) => {
                if (result.retry) return onTransientFailure(result.error);
                outcome = result.outcome;
                onSettled();
            });
        },
        logRequestError,
        abortableDelay(signal),
    );
    return outcome;
}
