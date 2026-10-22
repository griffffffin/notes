import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {settle, until} from "./test/realTime";

/* A BÖNGÉSZŐ-SZINTŰ AKTIVITÁS. A „másik lapot" egy második, azonos nevű csatorna játssza
   (Node-ban az azonos nevű csatornák egy folyamaton belül is üzennek egymásnak; a saját
   üzenetét egy példány nem kapja meg).

   MINDEN TESZT FRISS MODULT KAP (vi.resetModules + dinamikus import): az óra és a ritkítás
   állapota modul-szintű, és az előző teszt maradéka — pl. egy hamis órán kiadott, el nem sült
   időzítő — a következőt némán félrevinné.

   AZ IDŐ HAMIS, AZ ÜZENET VALÓDI. A ritkítást a hamis óra méri (Date + setTimeout), a lapok
   közti üzenet viszont a valódi eseményhurkon jön; rá valódi idővel várunk (test/realTime.ts). */
const CHANNEL_NAME = "notes-activity";
const SECOND = 1000;

const loadModule = async () => {
    vi.resetModules();
    return await import("./browserActivity");
};

describe("böngésző-szintű aktivitás (browserActivity)", () => {
    const peers: BroadcastChannel[] = [];
    const makePeer = (): BroadcastChannel => {
        const peer = new BroadcastChannel(CHANNEL_NAME);
        peers.push(peer);
        return peer;
    };
    // A TÖBBI LAP fülel: minden üzenetet gyűjt, érkezési sorrendben.
    let received: unknown[] = [];
    const listen = (): void => { makePeer().onmessage = (event) => { received.push(event.data); }; };
    const receivedAtLeast = async (count: number): Promise<unknown[]> => {
        await until(() => received.length >= count);
        return received;
    };

    beforeEach(() => {
        vi.useFakeTimers();
        received = [];
    });
    afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        peers.splice(0).forEach((peer) => { peer.close(); });
    });

    it("az első bemenet AZONNAL szól a többi lapnak, a bemenet idejével", async () => {
        const activity = await loadModule();
        listen();

        activity.noteActivity();

        expect(await receivedAtLeast(1)).toEqual([{type: "activity", at: Date.now()}]);
    });

    it("30 másodpercen belül nem szól újra, de a sorozat VÉGÉT legkésőbb 30 s múlva elküldi (hátsó él)", async () => {
        const activity = await loadModule();
        listen();
        const start = Date.now();

        activity.noteActivity();
        await vi.advanceTimersByTimeAsync(10 * SECOND);
        activity.noteActivity();
        await vi.advanceTimersByTimeAsync(10 * SECOND);
        activity.noteActivity();   // a sorozat vége: start + 20 s
        await settle();
        expect(received, "30 s-on belül nem szólhat újra (ritkítás)").toEqual([{type: "activity", at: start}]);

        await vi.advanceTimersByTimeAsync(10 * SECOND);   // start + 30 s: a hátsó él ideje

        expect(await receivedAtLeast(2), "a sorozat vége elveszett: a többi lap korábban zárna")
            .toEqual([{type: "activity", at: start}, {type: "activity", at: start + 20 * SECOND}]);
        await settle();
        expect(received, "a sorozat után csend").toHaveLength(2);
    });

    it("a másik lap jelzése frissíti a közös órát", async () => {
        const activity = await loadModule();
        await vi.advanceTimersByTimeAsync(60 * SECOND);
        const otherTabAt = Date.now() - 5 * SECOND;

        makePeer().postMessage({type: "activity", at: otherTabAt});
        await until(() => activity.lastBrowserActivity() === otherTabAt);

        expect(activity.lastBrowserActivity()).toBe(otherTabAt);
    });

    it("egy RÉGEBBI jelzés nem viszi vissza az órát", async () => {
        const activity = await loadModule();
        await vi.advanceTimersByTimeAsync(60 * SECOND);
        activity.noteActivity();
        const mine = Date.now();

        makePeer().postMessage({type: "activity", at: mine - 30 * SECOND});
        await settle();

        expect(activity.lastBrowserActivity()).toBe(mine);
    });

    it("hibás alakú vagy nem véges időpontú jelzést figyelmen kívül hagy — egy NaN különben a zárolást örökre kikapcsolná", async () => {
        const activity = await loadModule();
        const before = activity.lastBrowserActivity();
        await vi.advanceTimersByTimeAsync(60 * SECOND);
        const peer = makePeer();

        for (const message of [
            {type: "activity", at: Number.NaN},
            {type: "activity", at: Number.POSITIVE_INFINITY},
            {type: "activity", at: String(Date.now())},
            {type: "activity"},
            {type: "other", at: Date.now()},
            {at: Date.now()},
            null,
            "activity",
        ]) peer.postMessage(message);
        await settle();

        expect(activity.lastBrowserActivity()).toBe(before);
    });

    it("egy jövőbeli időpont legfeljebb „most\"-ként számít — nem halaszthatja el a zárolást", async () => {
        const activity = await loadModule();
        const before = activity.lastBrowserActivity();
        await vi.advanceTimersByTimeAsync(60 * SECOND);
        const now = Date.now();

        makePeer().postMessage({type: "activity", at: now + 60 * 60 * SECOND});
        await until(() => activity.lastBrowserActivity() !== before);

        expect(activity.lastBrowserActivity()).toBe(now);
    });

    it("a munkamenet indulása (restartActivityClock) helyben indítja az órát, de a többi lapnak NEM szól", async () => {
        const activity = await loadModule();
        listen();
        await vi.advanceTimersByTimeAsync(60 * SECOND);

        activity.restartActivityClock();
        await settle();

        expect(activity.lastBrowserActivity()).toBe(Date.now());
        expect(received, "egy betöltés nem bizonyítja, hogy valaki ott ül").toEqual([]);
    });

    it("BroadcastChannel nélkül a saját bemenet helyben továbbra is számít", async () => {
        vi.stubGlobal("BroadcastChannel", undefined);
        const activity = await loadModule();
        await vi.advanceTimersByTimeAsync(60 * SECOND);

        activity.noteActivity();

        expect(activity.lastBrowserActivity()).toBe(Date.now());
    });
});
