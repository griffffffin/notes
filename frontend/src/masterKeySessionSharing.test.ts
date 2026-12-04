import {waitFor} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {bytesToBase64} from "./e2ee/base64";

/* A KIJELENTKEZŐ LAP KILÉP A KULCS-MEGOSZTÁSBÓL (masterKeySession.ts `stopSharingMasterKey`).

   KÜLÖN FÁJLBAN, mert a kilépés a lap életére szól: a modul állapota nem állítható vissza (élesben
   az újratöltés indít tisztán). Minden teszt ezért a modul FRISS példányát tölti be
   (`vi.resetModules`), és a végén azt is kilépteti: a régi példány a csatornán tovább hallgat, és
   különben egy későbbi teszt üzenetére válaszolna. A tesztek a kilépés ELŐTTI viselkedést is
   megmutatják (kontroll), hogy a „nem történt semmi" ne egy eleve néma csatornát mérjen. */

type Session = typeof import("./masterKeySession");

const CHANNEL_NAME = "e2ee-master-key";
const TEST_KDF = {memorySize: 256, iterations: 1, parallelism: 1};
const MK = new Uint8Array(32).fill(7);
const PROVIDE = {type: "provide", mk: bytesToBase64(MK)};
const REQUEST = {type: "request"};

let session: Session;
const peers: BroadcastChannel[] = [];

const makePeer = (): BroadcastChannel => {
    const peer = new BroadcastChannel(CHANNEL_NAME);
    peers.push(peer);
    return peer;
};
const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

// A másik lap által látott üzenetek. (A saját üzenetét egy csatorna-példány nem kapja vissza.)
function messagesSeenBy(peer: BroadcastChannel): unknown[] {
    const seen: unknown[] = [];
    peer.onmessage = (event: MessageEvent<unknown>) => { seen.push(event.data); };
    return seen;
}

// A kulcs egy másik lap átadásával érkezik: az átvétel nem szór tovább (a regisztráció és a feloldás igen).
async function adoptFrom(peer: BroadcastChannel): Promise<void> {
    peer.postMessage(PROVIDE);
    await waitFor(() => expect(session.hasMasterKey()).toBe(true));
}

beforeEach(async () => {
    vi.resetModules();
    session = await import("./masterKeySession");
});

afterEach(() => {
    session.clearMasterKey();
    session.stopSharingMasterKey();
    peers.forEach((peer) => { peer.close(); });
    peers.length = 0;
});

describe("kilépés a kulcs-megosztásból (a kijelentkezés első lépése)", () => {
    it("kérésre nem adja át a kulcsot - a kulcs közben a lapon marad, a mentések titkosíthatnak vele", async () => {
        const peer = makePeer();
        await adoptFrom(peer);
        const seen = messagesSeenBy(peer);
        peer.postMessage(REQUEST);
        await waitFor(() => expect(seen, "kontroll: kilépés előtt a kérésre átadja").toEqual([PROVIDE]));

        session.stopSharingMasterKey();
        peer.postMessage(REQUEST);
        await wait(60);

        expect(seen, "a kijelentkező lap átadta a kulcsot").toEqual([PROVIDE]);
        expect(session.decryptWithMasterKey("quotes", "id", session.encryptWithMasterKey("quotes", "id", "szöveg")))
            .toBe("szöveg");
    });

    it("zárolt lapként nem fogad el kulcsot", async () => {
        const peer = makePeer();
        await adoptFrom(peer);
        session.clearMasterKey();

        session.stopSharingMasterKey();
        peer.postMessage(PROVIDE);
        await wait(60);

        expect(session.hasMasterKey(), "a kijelentkező lap átvette a kulcsot").toBe(false);
    });

    it("nem kér kulcsot a többi laptól", async () => {
        const seen = messagesSeenBy(makePeer());
        session.requestMasterKeyFromPeers();
        await waitFor(() => expect(seen, "kontroll: kilépés előtt a kérés elmegy").toEqual([REQUEST]));

        session.stopSharingMasterKey();
        session.requestMasterKeyFromPeers();
        await wait(60);

        expect(seen).toEqual([REQUEST]);
    });

    it("a regisztráció és a feloldás után sem szórja szét a kulcsot", async () => {
        const seen = messagesSeenBy(makePeer());
        const enrollment = await session.enroll("jelszó", TEST_KDF);
        await waitFor(() => expect(seen, "kontroll: kilépés előtt a regisztráció szétszórja").toHaveLength(1));
        session.clearMasterKey();

        session.stopSharingMasterKey();
        await session.unlock("jelszó", enrollment);
        await session.enroll("másik jelszó", TEST_KDF);
        await wait(60);

        expect(session.hasMasterKey()).toBe(true);
        expect(seen).toHaveLength(1);
    });
});
