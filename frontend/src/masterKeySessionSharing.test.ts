import {renderHook, waitFor} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {askWhileLocked, closePeers, enrollmentFor, openPeer, peerKeyPair, providesIn, requestsIn, sealFor, TEST_KDF}
    from "./test/keyHandoverPeer";
import {settle} from "./test/realTime";

/* A KIJELENTKEZŐ LAP KILÉP A KULCS-MEGOSZTÁSBÓL (masterKeySession.ts `stopSharingMasterKey`).

   KÜLÖN FÁJLBAN, mert a kilépés a lap életére szól: a modul állapota nem állítható vissza (élesben
   az újratöltés indít tisztán). Minden teszt ezért a modul FRISS példányát tölti be
   (`vi.resetModules`), és a végén azt is kilépteti: a régi példány a csatornán tovább hallgat, és
   különben egy későbbi teszt üzenetére válaszolna. A tesztek a kilépés ELŐTTI viselkedést is
   megmutatják (kontroll), hogy a „nem történt semmi" ne egy eleve néma csatornát mérjen.

   A kulcs-átadás függvényeire átengedő kémek kerülnek: így az is látszik, hogy a kilépett lap egy kérésre
   ki sem számol, egy választ ki sem nyit, és kérni sem készül - nem csak az, hogy végül nem küld és nem
   vesz át. A „másik lap" a test/keyHandoverPeer.ts. */

vi.mock(import("./e2ee/keyHandover"), async (importOriginal) => {
    const actual = await importOriginal();
    return {
        ...actual,
        createKeyRequest: vi.fn(actual.createKeyRequest),
        sealKeyFor: vi.fn(actual.sealKeyFor),
        openSealedKey: vi.fn(actual.openSealedKey),
    };
});

type Session = typeof import("./masterKeySession");
type Handover = typeof import("./e2ee/keyHandover");

const MK = new Uint8Array(32).fill(7);

let session: Session;
let handover: Handover;

beforeEach(async () => {
    vi.resetModules();
    session = await import("./masterKeySession");
    handover = await import("./e2ee/keyHandover");
    vi.clearAllMocks();
});

afterEach(() => {
    session.clearMasterKey();
    session.stopSharingMasterKey();
    closePeers();
});

describe("kilépés a kulcs-megosztásból (a kijelentkezés első lépése)", () => {
    it("kérésre nem adja át a kulcsot - a kulcs közben a lapon marad, a mentések titkosíthatnak vele", async () => {
        await session.unlock("jelszó", await enrollmentFor(MK));
        const peer = openPeer();
        const requester = await peerKeyPair();
        peer.post({type: "request", publicKey: requester.publicKey});
        await waitFor(() => expect(providesIn(peer.seen), "kontroll: kilépés előtt a kérésre átadja").toHaveLength(1));

        session.stopSharingMasterKey();
        peer.post({type: "request", publicKey: requester.publicKey});
        await settle();

        expect(providesIn(peer.seen), "a kijelentkező lap átadta a kulcsot").toHaveLength(1);
        expect(handover.sealKeyFor, "a kijelentkező lap a kérésre titkosítani kezdett").toHaveBeenCalledTimes(1);
        expect(session.decryptWithMasterKey("quotes", "id", session.encryptWithMasterKey("quotes", "id", "szöveg")))
            .toBe("szöveg");
    });

    it("zárolt lapként nem fogad el kulcsot: a függő kérésére érkező választ ki sem nyitja", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const first = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        peer.provide(await sealFor(first, enrollment.wrappedMk, MK));
        await waitFor(() => expect(session.hasMasterKey(), "kontroll: kilépés előtt a választ átveszi").toBe(true));
        session.clearMasterKey();
        const second = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);

        session.stopSharingMasterKey();
        peer.provide(await sealFor(second, enrollment.wrappedMk, MK));
        await settle();

        expect(session.hasMasterKey(), "a kijelentkező lap átvette a kulcsot").toBe(false);
        expect(handover.openSealedKey, "a kijelentkező lap kibontotta a választ").toHaveBeenCalledTimes(1);
    });

    it("nem kér kulcsot a többi laptól - egy feloldó lap jelzésére sem", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        peer.post({type: "available"});
        await waitFor(() => expect(requestsIn(peer.seen), "kontroll: kilépés előtt a jelzésre újra kér").toHaveLength(2));

        session.stopSharingMasterKey();
        const {unmount} = renderHook(() => session.usePeerUnlockAttempt(enrollment));
        peer.post({type: "available"});
        await settle();
        unmount();

        expect(requestsIn(peer.seen)).toHaveLength(2);
        expect(handover.createKeyRequest, "a kijelentkező lap új kulcspárt készített").toHaveBeenCalledTimes(1);
    });

    it("a regisztráció és a feloldás után sem jelez a többi lapnak", async () => {
        const peer = openPeer();
        const enrollment = await session.enroll("jelszó", TEST_KDF);
        await waitFor(() => expect(peer.seen, "kontroll: kilépés előtt a regisztráció jelez").toEqual([{type: "available"}]));
        session.clearMasterKey();

        session.stopSharingMasterKey();
        await session.unlock("jelszó", enrollment);
        await session.enroll("másik jelszó", TEST_KDF);
        await settle();

        expect(session.hasMasterKey()).toBe(true);
        expect(peer.seen).toEqual([{type: "available"}]);
    });
});
