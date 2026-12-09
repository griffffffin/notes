import {renderHook, waitFor} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {bytesToBase64} from "./e2ee/base64";
import {decryptContent} from "./e2ee/content";
import {at} from "./test/at";
import {isAllZero} from "./test/bytes";
import {askWhileLocked, closePeers, containsKey, enrollmentFor, openPeer, openProvide, pauseCreate, pauseOpen,
    pauseSeal, peerKeyPair, providesIn, requestsIn, resultOf, sealFor, TEST_KDF} from "./test/keyHandoverPeer";
import {settle} from "./test/realTime";
import type {Enrollment} from "./types/api";

/* A LAPOK KÖZTI KULCS-ÁTADÁS (masterKeySession.ts, e2ee/keyHandover.ts): a zárolt lap egyszer használatos
   nyilvános kulccsal kér, a feloldott lap erre titkosítva ad át, feloldáskor pedig csak jelez.

   FRISS MODULPÉLDÁNY minden tesztben (`vi.resetModules`), mint a masterKeySessionSharing.test.ts-ben: a
   kulcs, a függő kérés és a csatorna-kezelő modul-szintű, és egy korábbi teszt függő kérése különben a
   következőbe is átnyúlna. A végén minden példány kilép a megosztásból: a csatornán tovább hallgató régi
   példány így nem válaszol egy későbbi teszt üzenetére. Egy tesztben két példány két lapot játszhat.

   A KULCS-ÁTADÁS FÜGGVÉNYEIRE átengedő kémek kerülnek: a valódit hívják, de látszik, hogy a lap kibont-e
   vagy titkosít-e egyáltalán, és a versenyhelyzet-tesztek a megadott ponton meg is állíthatják őket. A
   „másik lap" (test/keyHandoverPeer.ts) a protokollt függetlenül beszéli, nem ezeket hívja. */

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
const OTHER_MK = new Uint8Array(32).fill(9);

let session: Session;
let handover: Handover;
const tabs: Session[] = [];

/* KEZELETLEN HIBA. A lap a csatorna üzeneteit egy eseménykezelőben dolgozza fel, és onnan `void`-dal
   aszinkron munkát indít; ha bármelyik elhasal, a hiba senkihez nem jut el. A kezelő kivétele
   „uncaughtException", az aszinkron munkáé „unhandledRejection" lesz. Az egész fájlra mindkettőt
   figyeljük, és a teszt végén számon kérjük: így a rossz alakú vagy rossz időben érkező üzenet a hozzá
   tartozó tesztet buktatja, nem csak a futás végén jelenik meg. */
const unhandled = vi.fn();

// Egy új „lap": a modul friss példánya, a kulcs-átadás friss kémeivel.
async function openTab(): Promise<Session> {
    vi.resetModules();
    const tab = await import("./masterKeySession");
    tabs.push(tab);
    return tab;
}

beforeEach(async () => {
    session = await openTab();
    handover = await import("./e2ee/keyHandover");
    vi.clearAllMocks();
    process.on("unhandledRejection", unhandled);
    process.on("uncaughtException", unhandled);
});

afterEach(() => {
    tabs.forEach((tab) => {
        tab.clearMasterKey();
        tab.stopSharingMasterKey();
    });
    tabs.length = 0;
    closePeers();
    process.off("unhandledRejection", unhandled);
    process.off("uncaughtException", unhandled);
    expect(unhandled, "kezeletlen hiba").not.toHaveBeenCalled();
});

/* MELYIK KULCS VAN A LAPNÁL - a viselkedéséből (a nyers kulcsot nem adja ki): amit titkosít, azt a
   megadott kulcs visszafejti. */
function keyEquals(tab: Session, key: Uint8Array): boolean {
    const envelope = tab.encryptWithMasterKey("probe", "probe-id", "probe");
    try {
        return decryptContent(key, "probe", "probe-id", envelope) === "probe";
    } catch {
        return false;
    }
}

const typeOf = (message: unknown): unknown =>
    typeof message === "object" && message !== null && "type" in message ? message.type : undefined;

// A kémek eredményei, megvárva (a titkosítás és a kibontás aszinkron).
const sealResult = (index: number) => resultOf(vi.mocked(handover.sealKeyFor).mock.results, index);
const openResult = (index: number) => resultOf(vi.mocked(handover.openSealedKey).mock.results, index);

describe("a zárolt lap: egyszer használatos kulccsal kér, és csak a neki szóló, saját kötésű választ veszi át", () => {
    it("a kérésben csak egy P-256 nyilvános kulcs megy, és a rá titkosított kulcsot átveszi - jelszó nélkül", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();

        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);

        expect(peer.seen.map(typeOf)).toEqual(["request"]);
        expect(publicKey).toHaveLength(65);
        expect(publicKey[0], "tömörítetlen pont: 0x04 + a két koordináta").toBe(4);

        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));

        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
        expect(keyEquals(session, MK)).toBe(true);
    });

    it("más kötésű választ (egy másik fiók kulcsát) nem vesz át; a saját kötésűt igen (kontroll)", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);

        peer.provide(await sealFor(publicKey, (await enrollmentFor(OTHER_MK)).wrappedMk, OTHER_MK));
        await waitFor(() => expect(handover.openSealedKey).toHaveBeenCalledTimes(1));

        expect(await openResult(0)).toBeNull();
        expect(session.hasMasterKey()).toBe(false);

        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
        expect(keyEquals(session, MK)).toBe(true);
    });

    it("a más lapnak címzett választ ki sem nyitja", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        const elsewhere = await peerKeyPair();

        peer.provide(await sealFor(elsewhere.publicKey, enrollment.wrappedMk, MK));
        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));

        expect(handover.openSealedKey).toHaveBeenCalledTimes(1);
    });

    it("a kijelentkezett lap semmilyen felajánlott kulcsot nem vesz át - a korábbi, nyílt alakút sem -, és nem is kér",
        async () => {
            /* Kijelentkezve nincs beiratkozás, tehát nincs mit kérni, és nincs függő kérés sem, amire a
               válasz szólhatna. A korábbi protokoll a kulcsot nyíltan küldte, és ezt minden kulcs nélküli
               lap átvette - a kijelentkezett is. */
            const peer = openPeer();
            const stranger = await peerKeyPair();

            peer.post({type: "provide", mk: bytesToBase64(MK)});
            peer.provide(await sealFor(stranger.publicKey, "akármi", MK));
            peer.post({type: "available"});
            await settle();

            expect(session.hasMasterKey()).toBe(false);
            expect(handover.openSealedKey).not.toHaveBeenCalled();
            expect(peer.seen, "a kijelentkezett lap kért vagy válaszolt").toEqual([]);
        });

    it("zárolva a kérésre hallgat, és ki sem számol - a kulcs eldobása után sem", async () => {
        const peer = openPeer();
        const requester = await peerKeyPair();

        peer.post({type: "request", publicKey: requester.publicKey});
        await settle();
        await session.unlock("jelszó", await enrollmentFor(MK));
        session.clearMasterKey();
        peer.post({type: "request", publicKey: requester.publicKey});
        await settle();

        expect(providesIn(peer.seen)).toEqual([]);
        expect(handover.sealKeyFor).not.toHaveBeenCalled();
    });
});

describe("a feloldott lap: a kérésre a kérő nyilvános kulcsára titkosítva ad át", () => {
    it("csak a kérő tudja kibontani, és csak a feloldott beiratkozás kötésével", async () => {
        const enrollment = await enrollmentFor(MK);
        await session.unlock("jelszó", enrollment);
        const peer = openPeer();
        const requester = await peerKeyPair();

        peer.post({type: "request", publicKey: requester.publicKey});
        await waitFor(() => expect(providesIn(peer.seen)).toHaveLength(1));

        const answer = at(providesIn(peer.seen), 0, "válasz");
        expect([...answer.to]).toEqual([...requester.publicKey]);
        expect([...(await openProvide(requester, answer, enrollment.wrappedMk)) ?? []]).toEqual([...MK]);
        expect(await openProvide(await peerKeyPair(), answer, enrollment.wrappedMk), "egy másik lap kibontotta")
            .toBeNull();
        // Ugyanannak a kulcsnak egy másik beiratkozása is más kötés.
        expect(await openProvide(requester, answer, (await enrollmentFor(MK)).wrappedMk), "más kötéssel is nyílik")
            .toBeNull();
    });

    it("a regisztráló lap a friss kulcsát a saját beiratkozásának kötésével adja át", async () => {
        const peer = openPeer();
        const enrollment = await session.enroll("jelszó", TEST_KDF);
        const requester = await peerKeyPair();

        peer.post({type: "request", publicKey: requester.publicKey});
        await waitFor(() => expect(providesIn(peer.seen)).toHaveLength(1));

        const key = await openProvide(requester, at(providesIn(peer.seen), 0, "válasz"), enrollment.wrappedMk);
        expect(key).not.toBeNull();
        expect(keyEquals(session, key ?? new Uint8Array(32))).toBe(true);
    });
});

describe("feloldáskor a lap csak jelez, a zárolt lap erre újra kér", () => {
    it("a feloldás és a regisztráció csak egy üres jelzést küld - a kulcsot nem", async () => {
        const peer = openPeer();

        await session.unlock("jelszó", await enrollmentFor(MK));
        await waitFor(() => expect(peer.seen).toEqual([{type: "available"}]));
        session.clearMasterKey();
        await session.enroll("jelszó", TEST_KDF);

        await waitFor(() => expect(peer.seen).toEqual([{type: "available"}, {type: "available"}]));
    });

    it("a jelzésre a zárolt lap újra kér, ugyanazzal a nyilvános kulccsal", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const first = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);

        peer.post({type: "available"});

        await waitFor(() => expect(requestsIn(peer.seen)).toHaveLength(2));
        expect([...at(requestsIn(peer.seen), 1, "második kérés")]).toEqual([...first]);
    });

    it("egy zárolás alatt egyetlen kulcspár: a kísérlet megismétlésekor sem készül új", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();

        const first = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        const second = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);

        expect([...second]).toEqual([...first]);
        expect(handover.createKeyRequest).toHaveBeenCalledTimes(1);
    });

    it("két lap között, a valódi kóddal: a zárolt lap átveszi a kulcsot, és a csatornán SOHA nem jár olvasható kulcs",
        async () => {
            const eavesdropper = openPeer();
            const enrollment = await enrollmentFor(MK);
            await session.unlock("jelszó", enrollment);
            const lockedTab = await openTab();

            const {unmount} = renderHook(() => lockedTab.usePeerUnlockAttempt(enrollment));
            await waitFor(() => expect(lockedTab.hasMasterKey()).toBe(true));
            unmount();

            expect(keyEquals(lockedTab, MK)).toBe(true);
            expect(eavesdropper.seen.filter((message) => containsKey(message, MK)), "olvasható kulcs a csatornán")
                .toEqual([]);
            expect(eavesdropper.seen.map(typeOf)).toEqual(["available", "request", "provide"]);
        });
});

describe("rossz alakú üzenetek: csendben elengedi őket, kezeletlen hiba nélkül", () => {
    it("a zárolt lap a rossz alakú választ ki sem nyitja, a sérültet elengedi, és utána egy jót átvesz", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        const good = await sealFor(publicKey, enrollment.wrappedMk, MK);

        [
            {type: "provide", mk: bytesToBase64(MK)},                     // a korábbi, nyílt alak
            {type: "provide", ...good, to: publicKey.slice(1)},
            {type: "provide", ...good, from: good.from.slice(1)},
            {type: "provide", ...good, iv: good.iv.slice(1)},
            {type: "provide", ...good, sealed: good.sealed.slice(1)},
            {type: "provide", ...good, sealed: new Uint8Array(good.sealed.length + 1)},
            {type: "provide", ...good, to: [...publicKey]},               // sima tömb, nem bájttömb
            {type: "provide", ...good, iv: new Int8Array(good.iv)},       // más típusú nézet
            {type: "provide", ...good, sealed: bytesToBase64(good.sealed)},
            {type: "provide", to: good.to, from: good.from, iv: good.iv}, // hiányzó mező
            {type: "nonsense"}, "provide", null, 42,
        ].forEach((message) => { peer.post(message); });
        // Jó alakú, de sérült: a titkos szöveg egy bitje átfordítva. Ezt megpróbálja, és elengedi.
        peer.provide({...good, sealed: good.sealed.map((byte, index) => (index === 0 ? byte ^ 1 : byte))});
        await waitFor(() => expect(handover.openSealedKey).toHaveBeenCalledTimes(1));
        expect(await openResult(0)).toBeNull();
        expect(session.hasMasterKey()).toBe(false);

        peer.provide(good);
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));

        expect(handover.openSealedKey).toHaveBeenCalledTimes(2);
    });

    it("a feloldott lap a rossz alakú kérésre ki sem számol, a görbén kívüli pontot elengedi, és utána egy jóra válaszol",
        async () => {
            await session.unlock("jelszó", await enrollmentFor(MK));
            const peer = openPeer();
            const requester = await peerKeyPair();

            [
                {type: "request"},                                        // a korábbi alak, kulcs nélkül
                {type: "request", publicKey: requester.publicKey.slice(1)},
                {type: "request", publicKey: [...requester.publicKey]},
                {type: "request", publicKey: new Int8Array(requester.publicKey)},
                {type: "request", publicKey: bytesToBase64(requester.publicKey)},
            ].forEach((message) => { peer.post(message); });
            // Jó hosszú, de nem pont a görbén: ezt megpróbálja, és elengedi.
            const offCurve = new Uint8Array(65);
            offCurve[0] = 4;
            peer.post({type: "request", publicKey: offCurve});
            await waitFor(() => expect(handover.sealKeyFor).toHaveBeenCalledTimes(1));
            expect(await sealResult(0)).toBeNull();

            peer.post({type: "request", publicKey: requester.publicKey});
            await waitFor(() => expect(providesIn(peer.seen)).toHaveLength(1));

            expect(handover.sealKeyFor).toHaveBeenCalledTimes(2);
        });
});

/* VERSENYHELYZETEK. A titkosítás, a kibontás és a kulcspár készítése aszinkron; közben a lap kiléphet,
   kulcsot kaphat más úton, vagy a kulcsa kicserélődhet. A lap minden várakozás után újra megnézi, hogy
   amit elkezdett, az még érvényes-e. */
describe("versenyhelyzetek: minden várakozás után újra megnézi, érvényes-e még, amit elkezdett", () => {
    it("ha az átadó a titkosítás ELŐTT kilép a megosztásból, a kulcsot ki sem adja, és nem válaszol", async () => {
        await session.unlock("jelszó", await enrollmentFor(MK));
        const paused = pauseSeal(vi.mocked(handover.sealKeyFor), "before");
        const peer = openPeer();

        peer.post({type: "request", publicKey: (await peerKeyPair()).publicKey});
        await paused.reached;
        session.stopSharingMasterKey();
        paused.release();

        expect(await sealResult(0)).toBeNull();
        await settle();
        expect(paused.keyGiven).toEqual([false]);
        expect(providesIn(peer.seen)).toEqual([]);
    });

    it("ha az átadó a titkosítás UTÁN, a küldés előtt lép ki, nem válaszol", async () => {
        await session.unlock("jelszó", await enrollmentFor(MK));
        const paused = pauseSeal(vi.mocked(handover.sealKeyFor), "after");
        const peer = openPeer();

        peer.post({type: "request", publicKey: (await peerKeyPair()).publicKey});
        await paused.reached;
        session.stopSharingMasterKey();
        paused.release();

        expect(await sealResult(0), "kontroll: a titkosítás megtörtént").not.toBeNull();
        await settle();
        expect(providesIn(peer.seen)).toEqual([]);
    });

    it("ha az átadó kulcsa a titkosítás előtt kicserélődik (egy másik fiók lép be), a régi kötéssel nem adja át az újat",
        async () => {
            await session.unlock("jelszó", await enrollmentFor(MK));
            const paused = pauseSeal(vi.mocked(handover.sealKeyFor), "before");
            const peer = openPeer();

            peer.post({type: "request", publicKey: (await peerKeyPair()).publicKey});
            await paused.reached;
            await session.unlock("jelszó", await enrollmentFor(OTHER_MK));
            paused.release();

            expect(await sealResult(0)).toBeNull();
            await settle();
            expect(paused.keyGiven).toEqual([false]);
            expect(providesIn(peer.seen)).toEqual([]);
        });

    it("ha a kérő a kibontás közben kilép, a kibontott kulcsot nem veszi át, és felülírja", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
        const paused = pauseOpen(vi.mocked(handover.openSealedKey));

        peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));
        await paused.reached;
        session.stopSharingMasterKey();
        paused.release();
        const opened = await openResult(0);
        await settle();

        expect(session.hasMasterKey()).toBe(false);
        expect(opened, "kontroll: a kibontás sikerült").not.toBeNull();
        expect(isAllZero(opened ?? MK)).toBe(true);
    });

    it("ha a kérő a kibontás közben már egy másik beiratkozás kulcsát kéri, a régire érkezettet nem veszi át",
        async () => {
            const enrollment = await enrollmentFor(MK);
            const other = await enrollmentFor(OTHER_MK);
            const peer = openPeer();
            const publicKey = await askWhileLocked(session.usePeerUnlockAttempt, enrollment, peer);
            const paused = pauseOpen(vi.mocked(handover.openSealedKey));

            peer.provide(await sealFor(publicKey, enrollment.wrappedMk, MK));
            await paused.reached;
            // A munkamenet közben egy másik fiókra váltott: a lap már annak a kulcsát kéri.
            const {unmount} = renderHook(() => session.usePeerUnlockAttempt(other));
            unmount();
            paused.release();
            const opened = await openResult(0);
            await settle();

            expect(session.hasMasterKey()).toBe(false);
            expect(isAllZero(opened ?? MK)).toBe(true);
        });

    it("ha a kérő a kulcspár készítése közben a jelszóval felold, a kérés elmarad", async () => {
        const enrollment = await enrollmentFor(MK);
        const paused = pauseCreate(vi.mocked(handover.createKeyRequest));
        const peer = openPeer();

        const {unmount} = renderHook(() => session.usePeerUnlockAttempt(enrollment));
        await paused.reached;
        await session.unlock("jelszó", enrollment);
        paused.release();
        await settle();
        unmount();

        expect(requestsIn(peer.seen)).toEqual([]);
    });

    it("ha a kérő a kulcspár készítése közben kilép, a kérés elmarad", async () => {
        const enrollment = await enrollmentFor(MK);
        const paused = pauseCreate(vi.mocked(handover.createKeyRequest));
        const peer = openPeer();

        const {unmount} = renderHook(() => session.usePeerUnlockAttempt(enrollment));
        await paused.reached;
        session.stopSharingMasterKey();
        paused.release();
        await settle();
        unmount();

        expect(requestsIn(peer.seen)).toEqual([]);
    });

    it("két egymás utáni kérésből a később indult nyer", async () => {
        const first = await enrollmentFor(MK);
        const second = await enrollmentFor(OTHER_MK);
        const paused = pauseCreate(vi.mocked(handover.createKeyRequest));
        const peer = openPeer();

        const {rerender, unmount} = renderHook(({enrollment}: {enrollment: Enrollment}) =>
            session.usePeerUnlockAttempt(enrollment), {initialProps: {enrollment: first}});
        await paused.reached;
        rerender({enrollment: second});
        await waitFor(() => expect(requestsIn(peer.seen)).toHaveLength(1));
        paused.release();
        await settle();
        unmount();

        expect(requestsIn(peer.seen)).toHaveLength(1);
        peer.provide(await sealFor(at(requestsIn(peer.seen), 0, "kérés"), second.wrappedMk, OTHER_MK));
        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
        expect(keyEquals(session, OTHER_MK)).toBe(true);
    });
});

/* A LOCK-KÉPERNYŐ ELŐTTI KÍSÉRLET hookja. Zárolt lapon kérdez és VÁR (a hívó karikát mutat), a határidő
   után feladja; nem-zárolt lapon nem csinál semmit. */
describe("usePeerUnlockAttempt", () => {
    it("zárolt lapon kérdez, karikát jelez, majd a határidő után feladja", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const rendered: boolean[] = [];

        const {result} = renderHook(() => {
            const isAsking = session.usePeerUnlockAttempt(enrollment);
            rendered.push(isAsking);
            return isAsking;
        });

        /* Már az ELSŐ megjelenítésben karika: az effekt csak utána fut, és ha addig a kezdőérték „nem
           kérdez" volna, a lock-képernyő egy pillanatra felvillanna. (A `result` ezt nem mutatná: a
           renderHook az effekteket is lefuttatja, mire visszatér.) */
        expect(at(rendered, 0, "első megjelenítés")).toBe(true);
        expect(result.current).toBe(true);
        await waitFor(() => expect(requestsIn(peer.seen)).toHaveLength(1));
        await waitFor(() => expect(result.current).toBe(false));
    });

    it("ha a lapnak már megvan a kulcsa, nem kér, és kulcspárt sem készít", async () => {
        /* Élesben a hívó ilyenkor `null`-t ad (app.tsx), de a kulcs a megjelenítés és a hook effektje
           között is megérkezhet egy másik laptól. */
        const enrollment = await enrollmentFor(MK);
        await session.unlock("jelszó", enrollment);
        const peer = openPeer();

        const {unmount} = renderHook(() => session.usePeerUnlockAttempt(enrollment));
        await settle();
        unmount();

        expect(requestsIn(peer.seen)).toEqual([]);
        expect(handover.createKeyRequest).not.toHaveBeenCalled();
    });

    it("nem-zárolt lapon nem kérdez és nem vár (kontroll)", async () => {
        const peer = openPeer();

        const {result} = renderHook(() => session.usePeerUnlockAttempt(null));

        expect(result.current).toBe(false);
        await settle();
        expect(peer.seen).toEqual([]);
    });

    it("a határidő után is feloldódik, ha egy lap később adja át a kulcsot", async () => {
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const {result} = renderHook(() => session.usePeerUnlockAttempt(enrollment));
        await waitFor(() => expect(result.current).toBe(false));

        peer.provide(await sealFor(at(requestsIn(peer.seen), 0, "kérés"), enrollment.wrappedMk, MK));

        await waitFor(() => expect(session.hasMasterKey()).toBe(true));
    });

    it("ugyanannak a beiratkozásnak egy új példánya (a munkamenet megújítása) nem indít új kísérletet", async () => {
        /* Ha indítana, a zárolt lapon a lock-képernyő helyére újra a karika kerülne, és a félig begépelt
           jelszó elveszne. */
        const enrollment = await enrollmentFor(MK);
        const peer = openPeer();
        const {result, rerender} = renderHook(({current}: {current: Enrollment}) =>
            session.usePeerUnlockAttempt(current), {initialProps: {current: enrollment}});
        await waitFor(() => expect(result.current).toBe(false));

        rerender({current: {...enrollment, kdf: {...enrollment.kdf}}});

        expect(result.current).toBe(false);
        await settle();
        expect(requestsIn(peer.seen)).toHaveLength(1);
    });
});
