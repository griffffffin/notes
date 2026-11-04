/* EGY SIKERTELEN KÉRÉS OSZTÁLYOZÁSA - közös szabály azoknak a hitelesített kéréseinknek, amelyek
   egyetlen választ várnak, és múló hibára újrapróbálnak (saveRetry.ts): az eszköz-titok
   (deviceSecret.ts) és a piszkozat-kulcs (draftKeySession.ts) lekérésének.

   MIÉRT EGY HELYEN. Ez szabály, nem részlet: ha a hívók külön döntenék el, mi múló és mi
   végleges, előbb-utóbb elcsúsznának - ugyanarra a hibára az egyik újrapróbálna, a másik
   feladná, és semmi nem jelezné. (Megtörtént: a piszkozat-kulcs lekérése mindent múlónak vett, a
   saját hibánkat is.)

   A NÉGY OSZTÁLY, a válasz státusza szerint:

     - MÚLÓ (`transient`): nincs válasz (hálózati hiba, időtúllépés, bármi státusz nélküli
       hiba), vagy 5xx - a szerver saját hibája, amit a szerver maga naplóz (serverError.js).
       Csak erre jár újrapróbálás.
     - A MUNKAMENET VÉGE (`sessionEnded`, 401): újrapróbálni értelmetlen, a munkamenet nem éled
       fel.
     - KORLÁT (`rateLimited`, 429): a `Retry-After` fejléc perceket is mondhat - a másodperces
       újrapróbálás csak tovább fogyasztaná a keretet.
     - VÁRATLAN STÁTUSZ (`unexpectedStatus`): minden más 4xx (400, 403, 404, 413…). A MI
       hibánk (rossz kérés, elköltözött végpont), vagy egy közénk ékelődött rétegé (például egy
       jövőbeli fordított proxyé), amiről a szerver nem is tud. A hívó SZERZŐDÉS-HIBAKÉNT
       jelenti (contractFault.ts `unexpectedStatusFault`), mert a szerver a 400-at és a 404-et
       nem naplózza - és nem próbálja újra: a saját hibánk attól nem múlik el.

   Hogy egy osztályra mit lép a hívó, az már az övé: az eszköz-titok nélkül memória-mód jön, a
   piszkozat-kulcs nélkül zárt kapu. */

import {responseStatus} from "./httpError";

type RequestFailure =
    | {readonly kind: "transient"}
    | {readonly kind: "sessionEnded"}
    | {readonly kind: "rateLimited"}
    | {readonly kind: "unexpectedStatus"; readonly status: number};

const TRANSIENT: RequestFailure = {kind: "transient"};
const SESSION_ENDED: RequestFailure = {kind: "sessionEnded"};
const RATE_LIMITED: RequestFailure = {kind: "rateLimited"};

/* A státuszt valódi alak-ellenőrzéssel olvassuk (httpError.ts), nem `as`-szal: a hiba
   `unknown`, bármi lehet, amit valaki eldobott. */
export function classifyFailure(error: unknown): RequestFailure {
    const status = responseStatus(error);
    if (status === undefined || status >= 500) return TRANSIENT;
    if (status === 401) return SESSION_ENDED;
    if (status === 429) return RATE_LIMITED;
    return {kind: "unexpectedStatus", status};
}
