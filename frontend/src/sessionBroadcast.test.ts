import {waitFor} from "@testing-library/react";
import {afterEach, describe, expect, it, vi} from "vitest";
import {broadcastLogout, broadcastRejection, subscribeRemoteLogout} from "./sessionBroadcast";
import type {SessionSignal} from "./sessionBroadcast";

/* LAPOK KÖZTI KIJELENTKEZÉS. A "másik lapot" egy második, azonos nevű BroadcastChannel
   játssza (Node/jsdom alatt az azonos nevű csatornák egy folyamaton belül üzennek, a saját
   üzenetét egy példány nem kapja meg). A modul csatornája a betöltéskor jött létre. */
describe("lapok közti kijelentkezés (sessionBroadcast)", () => {
    const CHANNEL_NAME = "notes-session";
    const peers: BroadcastChannel[] = [];
    const makePeer = (): BroadcastChannel => {
        const peer = new BroadcastChannel(CHANNEL_NAME);
        peers.push(peer);
        return peer;
    };
    const nextMessage = (peer: BroadcastChannel): Promise<unknown> =>
        new Promise((resolve) => { peer.onmessage = (event) => resolve(event.data); });
    const wait = (ms: number): Promise<void> =>
        new Promise((resolve) => { setTimeout(resolve, ms); });

    // A modul-szintű feliratkozók a tesztek közt is élnének; minden feliratkozást bontunk.
    const unsubscribes: (() => void)[] = [];
    const subscribe = (listener: (signal: SessionSignal) => void): void => {
        unsubscribes.push(subscribeRemoteLogout(listener));
    };
    afterEach(() => {
        unsubscribes.splice(0).forEach((unsubscribe) => { unsubscribe(); });
        peers.forEach((peer) => peer.close());
        peers.length = 0;
    });

    it("broadcastLogout logout üzenetet küld a többi lapnak", async () => {
        const peer = makePeer();
        const message = nextMessage(peer);

        broadcastLogout();

        expect(await message).toEqual({type: "logout"});
    });

    it("egy másik lap logoutja értesíti a feliratkozót", async () => {
        const notified = vi.fn();
        subscribe(notified);

        makePeer().postMessage({type: "logout"});

        await waitFor(() => expect(notified).toHaveBeenCalledTimes(1));
        expect(notified).toHaveBeenCalledWith({kind: "logout"});
    });

    it("broadcastRejection a 401-et kapott kérés indulásának idejével szól", async () => {
        const peer = makePeer();
        const message = nextMessage(peer);

        broadcastRejection(1_764_850_000_000);

        expect(await message).toEqual({type: "rejected", sentAt: 1_764_850_000_000});
    });

    it("egy másik lap 401-jelzése az idővel együtt jut el a feliratkozóhoz", async () => {
        const notified = vi.fn();
        subscribe(notified);

        makePeer().postMessage({type: "rejected", sentAt: 42});

        await waitFor(() => expect(notified).toHaveBeenCalledTimes(1));
        expect(notified).toHaveBeenCalledWith({kind: "rejected", sentAt: 42});
    });

    it("a HIBÁS IDEJŰ 401-jelzés feltétel nélküli kilépésként hat - nem nyelődik el némán", async () => {
        /* Ha az időt nem tudjuk elolvasni, az őr nem dönthet: a biztonságos irány a lezárás, és
           egy elcsúszott küldő így látható hibát okoz, nem némát (sessionBroadcast.ts). */
        const notified = vi.fn();
        subscribe(notified);
        const peer = makePeer();

        peer.postMessage({type: "rejected"});                   // hiányzik
        peer.postMessage({type: "rejected", sentAt: "42"});     // nem szám
        peer.postMessage({type: "rejected", sentAt: Number.NaN});
        peer.postMessage({type: "rejected", sentAt: Number.POSITIVE_INFINITY});

        await waitFor(() => expect(notified).toHaveBeenCalledTimes(4));
        for (const [signal] of notified.mock.calls) expect(signal).toEqual({kind: "logout"});
    });

    it("leiratkozás után NEM értesít (kontroll)", async () => {
        const notified = vi.fn();
        const unsubscribe = subscribeRemoteLogout(notified);
        unsubscribe();

        makePeer().postMessage({type: "logout"});
        await wait(60);

        expect(notified).not.toHaveBeenCalled();
    });

    it("hibás alakú üzenetre NEM értesít", async () => {
        const notified = vi.fn();
        subscribe(notified);
        const peer = makePeer();

        peer.postMessage({type: "nonsense"});   // ismeretlen típus
        peer.postMessage("logout");             // nem objektum
        peer.postMessage(null);                 // null
        await wait(60);

        expect(notified).not.toHaveBeenCalled();
    });
});
