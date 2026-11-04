import {describe, expect, it} from "vitest";
import {classifyFailure} from "./requestFailure";
import {axiosResponse} from "./test/axiosResponse";

/* A SIKERTELEN KÉRÉS OSZTÁLYOZÁSA - maga a szabály, a határaival.

   A hívók (deviceSecret.ts, draftKeySession.ts) a saját tesztjeikben a KÖVETKEZMÉNYT mérik
   (hány próba, van-e jelentés); ez a fájl a szabályt rögzíti: hol ér véget a váratlan 4xx és
   hol kezdődik a múló 5xx, és hogy a státusz nélküli hiba - bármi, amit eldobtak - múlónak
   számít. */

// A státuszt a hiba `response` mezőjéből olvassuk (httpError.ts) - ennyi alak elég hozzá.
const withStatus = (status: number) => ({response: axiosResponse("A szerver hibaszövege.", status)});

describe("classifyFailure", () => {
    it.each([
        {label: "hálózati hiba, válasz nélkül", error: new Error("Network Error")},
        {label: "nem is hiba-objektum", error: "valami szöveg"},
        {label: "null", error: null},
        {label: "500", error: withStatus(500)},
        {label: "503", error: withStatus(503)},
    ])("MÚLÓ: $label", ({error}) => {
        expect(classifyFailure(error)).toEqual({kind: "transient"});
    });

    it("401: a munkamenet vége", () => {
        expect(classifyFailure(withStatus(401))).toEqual({kind: "sessionEnded"});
    });

    it("429: a korlát", () => {
        expect(classifyFailure(withStatus(429))).toEqual({kind: "rateLimited"});
    });

    it.each([400, 403, 404, 413, 499])("%i: VÁRATLAN státusz - a státusszal együtt, hogy a jelentés megnevezhesse", (status) => {
        expect(classifyFailure(withStatus(status))).toEqual({kind: "unexpectedStatus", status});
    });
});
