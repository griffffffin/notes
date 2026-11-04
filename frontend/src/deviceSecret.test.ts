import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import type {AxiosRequestConfig} from "axios";
import type {MockInstance} from "vitest";
import {BACKEND_URL} from "./backendUrl";
import type {DeviceSecretOutcome} from "./deviceSecret";
import {ENDPOINTS} from "./endpoints";
import {withSession} from "./sessionRequest";
import {axiosResponse} from "./test/axiosResponse";

/* AZ ESZKÖZ-TITOK LEKÉRÉSE - a kimenetek, az újrapróbálás szabályai és a lemondás.

   Miért kell külön tesztelni: a hibái mind NÉMÁK. Ha egy múló hibát véglegesnek veszünk, a
   munkamenet csendben memória-módba kerül (minden indulás teljes letöltés); ha egy véglegeset
   múlónak, fölöslegesen fogyasztjuk a korlátot; ha a saját hibánkat nem jelentjük, soha nem
   tudunk róla. Kívülről mindhárom ugyanúgy néz ki: „működik, csak lassabb”.

   Az axios AUTOMOCKOLVA (mint a draftKeySession.test.tsx-ben): hálózat nincs, de a modul a maga
   valójában fut - a jelentéssel (contractFault.ts) és az újrapróbálással (saveRetry.ts) együtt.

   FRISS MODULPÉLDÁNY minden tesztben (`vi.resetModules()` + dinamikus import, mint a
   contractFault.test.ts-ben): a szerződés-hiba jelentése végpontonként EGYSZER megy el, és ezt
   az állapotot a modul tartja. Enélkül a második jelentést váró teszt egy „erről már
   jelentettünk” állapotot örökölne, és a hiányzó jelentést nem venné észre. */

vi.mock(import("axios"));

/* A VALÓDI axios-hibaosztályok. Az automock ezeket is üres pótlékra cserélné (a példány mezői nem
   állnának be), a modul viszont épp a hiba alakját vizsgálja: van-e válasz, és milyen
   státusszal. Egy pótlék akkor ér valamit, ha a valóság helyett áll be. */
const {AxiosError, CanceledError} = await vi.importActual<typeof import("axios")>("axios");

/* Egy kanonikus eszköz-azonosító: 16 bájt, kitöltés nélküli base64url (a szerver
   deviceSecrets.js DEVICE_ID mintája). A modul nem vizsgálja, csak továbbadja. */
const DEVICE_ID = "q1w2e3r4t5y6u7i8o9p0aQ";

/* 32 bájt, ahogy a szerver adja. Az első hat bájt szándékosan olyan, hogy a base64-ben `+` és `/`
   is legyen (0xFB 0xEF 0xBE → "++++", 0xFF 0xFF 0xFF → "////"): így a base64url-változata
   tényleg más ábécét használ, nem csak más nevet visel. */
const SECRET = Uint8Array.from([0xFB, 0xEF, 0xBE, 0xFF, 0xFF, 0xFF, ...Array.from({length: 26}, (_, index) => index)]);
const toBase64 = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes));
const SECRET_BASE64 = toBase64(SECRET);

/* A szerver nem-2xx válasza, pontosan úgy, ahogy az axios elutasít (a saját `settle` lépése szerint:
   4xx → ERR_BAD_REQUEST, 5xx → ERR_BAD_RESPONSE, a teljes válasszal). */
const httpError = (status: number) => new AxiosError(`Request failed with status code ${status}`,
    status < 500 ? AxiosError.ERR_BAD_REQUEST : AxiosError.ERR_BAD_RESPONSE, undefined, undefined,
    axiosResponse("A szerver szűkszavú hibaszövege.", status));
const networkError = () => new AxiosError("Network Error", AxiosError.ERR_NETWORK);
const timeoutError = () => new AxiosError("timeout of 15000ms exceeded", AxiosError.ECONNABORTED);

/* A TITOK-KÉRÉS VÁLASZA - a teszt adja meg: a kérés beállítását (benne a lemondó jellel) és azt
   kapja, hányadik próbáról van szó. */
type Answer = (config: AxiosRequestConfig | undefined, call: number) => Promise<unknown>;
const respond = (data: unknown): Answer => () => Promise.resolve(axiosResponse(data));
const fail = (makeError: () => unknown): Answer => () => Promise.reject(makeError());

/* A FÜGGŐ KÉRÉS: addig nem felel, amíg le nem mondják - lemondáskor pedig úgy utasít el, ahogy a
   valódi axios, CanceledError-ral. */
const pendingUntilAborted: Answer = (config) => new Promise((_resolve, reject) => {
    config?.signal?.addEventListener?.("abort", () => reject(new CanceledError()));
});

async function loadModule(answer: Answer) {
    vi.resetModules();
    const {fetchDeviceSecret} = await import("./deviceSecret");
    /* Az axiost a friss modul UTÁN kérjük el: a `vi.resetModules()` után a fájl tetején
       statikusan importált példány már nem ugyanaz volna (l. contractFault.test.ts). */
    const {default: axios} = await import("axios");
    const post = vi.mocked(axios.post);
    /* A kém hívás-listája a `vi.resetModules()`-t TÚLÉLI (mérve: a tesztek egymás kéréseit is
       számolták) - a nullázás nélkül minden darabszám-állítás az előző tesztek maradékát is
       látná. */
    post.mockReset();
    let calls = 0;
    /* A /client-error jelentésre 204 jön, mint élesben (a jelentés `.catch`-et fűz a válaszra,
       tehát a pótléknak is promise-t kell adnia); minden más a titok-kérés. */
    post.mockImplementation((url, _body, config) =>
        url === BACKEND_URL + ENDPOINTS.clientError
            ? Promise.resolve(axiosResponse("", 204))
            : answer(config, calls++));
    const requestsTo = (endpoint: string) => post.mock.calls.filter(([url]) => url === BACKEND_URL + endpoint);
    return {
        fetchDeviceSecret,
        post,
        secretRequests: () => requestsTo(ENDPOINTS.deviceSecret),
        reports: () => requestsTo(ENDPOINTS.clientError).map(([, body]) => body),
    };
}

/* A LEKÉRÉS VÉGIGFUTTATÁSA a próbák közti szünetekkel (1 s + 3 s) együtt, hamis órán. Az órát a
   hívás ELŐTT vesszük át (beforeEach): a `vi.useFakeTimers()` csak az utána ütemezett
   időzítőket látja (mérve, l. draftKeySession.test.tsx). */
async function runToEnd(fetchDeviceSecret: (deviceId: string, signal: AbortSignal) => Promise<DeviceSecretOutcome>,
                        signal = new AbortController().signal): Promise<DeviceSecretOutcome> {
    const pending = fetchDeviceSecret(DEVICE_ID, signal);
    await vi.advanceTimersByTimeAsync(5000);
    return pending;
}

/* A titok bájtjai, realm-függetlenül: a jsdom alatt a dekódolt tömb más „világ” Uint8Array-e is
   lehet, mint a tesztfájlé, ezért nem a típusát, hanem a tartalmát vetjük össze. */
function bytesOf(outcome: DeviceSecretOutcome): number[] {
    if (outcome.kind !== "secret") throw new Error(`Titkot vártunk, ez jött: ${outcome.kind}`);
    return Array.from(outcome.secret);
}

/* A FEJLESZTŐI NAPLÓ (log.ts) a `console.log`-ra ír - fejlesztői módban, amiben a tesztek is
   futnak. A kém elnémítja, és megmutatja, írtunk-e bele. */
let developerLog: MockInstance<typeof console.log>;

beforeEach(() => {
    vi.useFakeTimers();
    developerLog = vi.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(() => {
    developerLog.mockRestore();
    vi.useRealTimers();
});

describe("a titok megszerzése", () => {
    it("200-as válasznál a titok BÁJTJAIT adja - pontosan azokat, amiket a szerver küldött", async () => {
        const {fetchDeviceSecret} = await loadModule(respond(SECRET_BASE64));

        expect(bytesOf(await runToEnd(fetchDeviceSecret))).toEqual(Array.from(SECRET));
    });

    it("a kérés: POST a /devices/secret-re, a törzsben CSAK az azonosító, sütivel, időkorláttal és a lemondó jellel", async () => {
        const {fetchDeviceSecret, post} = await loadModule(respond(SECRET_BASE64));
        const {signal} = new AbortController();

        await runToEnd(fetchDeviceSecret, signal);

        /* A beállítás PONTOSAN a közös `withSession` (süti + véges időkorlát) és a lemondó jel:
           a jel nélkül a lemondás a folyamatban lévő kérést nem szakítaná meg. A törzsben a
           felhasználó nem szerepel - a szerver a tokenből veszi. */
        expect(post).toHaveBeenCalledWith(BACKEND_URL + ENDPOINTS.deviceSecret, {deviceId: DEVICE_ID},
            {...withSession, signal});
    });

    it("már lemondott jellel kérés sem indul: azonnal `aborted`", async () => {
        const {fetchDeviceSecret, secretRequests} = await loadModule(respond(SECRET_BASE64));
        const controller = new AbortController();
        controller.abort();

        expect(await runToEnd(fetchDeviceSecret, controller.signal)).toEqual({kind: "aborted"});
        expect(secretRequests()).toHaveLength(0);
    });
});

describe("a munkamenet vége", () => {
    it("401 → `sessionEnded`: egyetlen próba, jelentés nélkül", async () => {
        const {fetchDeviceSecret, secretRequests, reports} = await loadModule(fail(() => httpError(401)));

        expect(await runToEnd(fetchDeviceSecret)).toEqual({kind: "sessionEnded"});
        /* A visszavont munkamenet nem éled fel: az újrapróbálás csak a kiléptetést késleltetné. */
        expect(secretRequests()).toHaveLength(1);
        expect(reports()).toEqual([]);
    });
});

describe("nem elérhető → memória-mód, kapu nélkül", () => {
    it("429 → `unavailable`: NEM próbálja újra, és nem jelenti", async () => {
        const {fetchDeviceSecret, secretRequests, reports} = await loadModule(fail(() => httpError(429)));

        expect(await runToEnd(fetchDeviceSecret)).toEqual({kind: "unavailable"});
        /* A fiókonkénti korlát (60 kérés / 10 perc, csúszó ablak) nem múlik el másodpercek alatt:
           az újrapróbálás csak tovább fogyasztaná. És nem a mi hibánk - nincs mit jelenteni. */
        expect(secretRequests()).toHaveLength(1);
        expect(reports()).toEqual([]);
        /* A fejlesztői naplóba viszont bekerül. Ez egyben a napló-kém KONTROLLJA: a lenti „nem
           naplóz” állítások csak akkor érnek valamit, ha a kém a naplózást észrevenné. */
        expect(developerLog).toHaveBeenCalledTimes(1);
    });

    it.each([
        ["hálózati hiba", networkError],
        ["időtúllépés", timeoutError],
        ["500", () => httpError(500)],
        ["503", () => httpError(503)],
        ["nem axios-alakú hiba", () => "valami más"],
    ])("%s MÚLÓ: három próba (1 s, majd 3 s szünettel), csak utána `unavailable`, jelentés nélkül",
        async (_name, makeError) => {
            const {fetchDeviceSecret, secretRequests, reports} = await loadModule(fail(makeError));

            expect(await runToEnd(fetchDeviceSecret)).toEqual({kind: "unavailable"});
            expect(secretRequests()).toHaveLength(3);
            /* Az 5xx-et a szerver maga naplózza (serverError.js), a hálózati hiba pedig a világ
               hibája, nem a szerződésé. */
            expect(reports()).toEqual([]);
            // A fejlesztői napló a FELADÁSKOR szól, egyszer - nem próbánként.
            expect(developerLog).toHaveBeenCalledTimes(1);
        });

    it("ha egy későbbi próba sikerül, a TITKOT adja: egy wifi-zökkenő nem visz memória-módba", async () => {
        const {fetchDeviceSecret, secretRequests} = await loadModule((_config, call) =>
            call === 0 ? Promise.reject(networkError()) : Promise.resolve(axiosResponse(SECRET_BASE64)));

        expect(bytesOf(await runToEnd(fetchDeviceSecret))).toEqual(Array.from(SECRET));
        expect(secretRequests()).toHaveLength(2);
        // A kiheverték hiba nem hiba: nincs mit naplózni.
        expect(developerLog).not.toHaveBeenCalled();
    });
});

describe("szerződés-hiba → jelentés + memória-mód", () => {
    it.each([400, 403, 404, 413])("%i → jelenti (CSAK a végpont kulcsával), `unavailable`, újrapróba nélkül",
        async (status) => {
            const {fetchDeviceSecret, secretRequests, reports} = await loadModule(fail(() => httpError(status)));

            expect(await runToEnd(fetchDeviceSecret)).toEqual({kind: "unavailable"});
            /* A saját hibánk nem múlik el újrapróbálásra; a felhasználó viszont dolgozhat tovább. */
            expect(secretRequests()).toHaveLength(1);
            expect(reports()).toEqual([{endpoint: ENDPOINTS.deviceSecret}]);
            /* A jelentés csak a végpont kulcsát viszi; a RÉSZLET (melyik státusz) a fejlesztői
               naplóba kerül - enélkül helyben sem látszana, mi romlott el. */
            expect(developerLog).toHaveBeenCalledTimes(1);
        });

    it.each([
        ["31 bájt", toBase64(SECRET.subarray(0, 31))],
        ["33 bájt", toBase64(Uint8Array.from([...SECRET, 7]))],
        ["base64url-ábécé", SECRET_BASE64.replaceAll("+", "-").replaceAll("/", "_")],
        ["kitöltés nélkül", SECRET_BASE64.replace(/=+$/, "")],
        ["hexa szöveg (base64-ként olvasva 48 bájt)", Array.from(SECRET, (byte) => byte.toString(16).padStart(2, "0")).join("")],
        ["burkolóban", {secret: SECRET_BASE64}],
        ["üres szöveg", ""],
        ["szám", 42],
    ])("rossz alakú 200-as válasz (%s) → jelenti, `unavailable`, újrapróba nélkül", async (_name, body) => {
        const {fetchDeviceSecret, secretRequests, reports} = await loadModule(respond(body));

        expect(await runToEnd(fetchDeviceSecret)).toEqual({kind: "unavailable"});
        expect(secretRequests()).toHaveLength(1);
        expect(reports()).toEqual([{endpoint: ENDPOINTS.deviceSecret}]);
        expect(developerLog).toHaveBeenCalledTimes(1);
    });
});

describe("lemondás", () => {
    it("kérés közben lemondva → `aborted`: nincs jelentés, nincs napló, nincs újrapróba", async () => {
        const {fetchDeviceSecret, secretRequests, reports} = await loadModule(pendingUntilAborted);
        const controller = new AbortController();

        const pending = fetchDeviceSecret(DEVICE_ID, controller.signal);
        controller.abort();

        expect(await pending).toEqual({kind: "aborted"});
        await vi.advanceTimersByTimeAsync(5000);
        expect(secretRequests()).toHaveLength(1);
        expect(reports()).toEqual([]);
        expect(developerLog).not.toHaveBeenCalled();
    });

    it("a HARMADIK próba közben lemondva is `aborted`, nem a feladás `unavailable`-je, és nem naplóz", async () => {
        /* Az utolsó próba után már nincs újrapróbálás: ha a lemondott kérést múló hibának vennénk,
           a lánc itt FELADNÁ - naplózna, és `unavailable`-t mondana egy le sem futott kérésre. */
        const {fetchDeviceSecret, secretRequests} = await loadModule((config, call) =>
            call < 2 ? Promise.reject(networkError()) : pendingUntilAborted(config, call));
        const controller = new AbortController();

        const pending = fetchDeviceSecret(DEVICE_ID, controller.signal);
        await vi.advanceTimersByTimeAsync(5000);
        expect(secretRequests()).toHaveLength(3);
        controller.abort();

        expect(await pending).toEqual({kind: "aborted"});
        expect(developerLog).not.toHaveBeenCalled();
    });

    it("a megérkezett, de még fel nem dolgozott válasz sem kerül ki a lemondás után", async () => {
        const {fetchDeviceSecret} = await loadModule(respond(SECRET_BASE64));
        const controller = new AbortController();

        /* A válasz már megvan (a pótlék azonnal teljesít), a feldolgozása viszont csak a következő
           mikrofeladatban fut - a lemondás épp e kettő közé esik. */
        const pending = fetchDeviceSecret(DEVICE_ID, controller.signal);
        controller.abort();

        expect(await pending).toEqual({kind: "aborted"});
    });

    it("az újrapróba előtti SZÜNETBEN lemondva AZONNAL véget ér: nem várja ki a szünetet, és új kérést sem indít", async () => {
        const {fetchDeviceSecret, secretRequests} = await loadModule(fail(networkError));
        const controller = new AbortController();
        let settled = false;

        const pending = fetchDeviceSecret(DEVICE_ID, controller.signal);
        void pending.then(() => { settled = true; });
        // Az első próba elbukik; a lánc az 1 másodperces szünetben áll.
        await vi.advanceTimersByTimeAsync(0);
        controller.abort();
        // Az óra NEM halad - csak a függő mikrofeladatok futnak le.
        await vi.advanceTimersByTimeAsync(0);

        expect(settled).toBe(true);
        expect(await pending).toEqual({kind: "aborted"});
        expect(secretRequests()).toHaveLength(1);
    });
});
