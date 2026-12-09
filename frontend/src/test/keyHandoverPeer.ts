import {renderHook, waitFor} from "@testing-library/react";
import {expect, type MockedFunction} from "vitest";
import {bytesToBase64} from "../e2ee/base64";
import type {createKeyRequest, openSealedKey, sealKeyFor} from "../e2ee/keyHandover";
import {generateSalt, wrapMasterKeyWithPassword} from "../e2ee/masterKey";
import type {Enrollment} from "../types/api";
import {at} from "./at";
import {isBytes} from "./bytes";

/* A MÁSIK LAP A KULCS-CSATORNÁN - a kulcs-átadás (e2ee/keyHandover.ts) és a masterKeySession tesztjeihez.

   A CSATORNA. Node-ban (és így a jsdom-teszt alatt is) az azonos nevű BroadcastChannel-ek egy
   folyamaton belül üzennek egymásnak, és egy példány a SAJÁT üzenetét nem kapja meg: a teszt saját
   csatornája tehát pontosan úgy viselkedik, mint egy másik lap.

   A PROTOKOLL ITT KÜLÖN, FÜGGETLENÜL VAN MEGÍRVA, nem az e2ee/keyHandover.ts-ből importálva. Ha a
   kulcs-átadás mindkét oldalon ugyanúgy hibázna (például a kötés kimaradna a cél-címkéből), egy
   ugyanazzal a kóddal beszélő „másik lap" ezt nem venné észre; ez a leírás a protokoll szövegéből
   készült (a keyHandover.ts fejkommentje). Mellékhatásként a session tesztjeiben a keyHandover
   függvényeire tett kémek csak a vizsgált lap hívásait látják. (A típusai onnan jönnek: azok nem
   futnak.) */

const CHANNEL_NAME = "e2ee-master-key";
const CURVE: EcKeyGenParams = {name: "ECDH", namedCurve: "P-256"};
const LABEL = new TextEncoder().encode("notes/e2ee/key-handover/v1");
const IV_BYTES = 12;

// A tesztek gyors KDF-je: a beiratkozás így pár ezredmásodperc (éles paraméterek: masterKeySession.ts).
export const TEST_KDF = {memorySize: 256, iterations: 1, parallelism: 1};

/* BEIRATKOZÁS a megadott kulccsal, a session érintése nélkül - mintha a fiók máshol regisztrált volna.
   A kötése (a becsomagolt kulcs szövege) így minden hívásnál más, akkor is, ha a kulcs ugyanaz. */
export async function enrollmentFor(masterKey: Uint8Array, password = "jelszó"): Promise<Enrollment> {
    const salt = generateSalt();
    const wrappedMk = await wrapMasterKeyWithPassword(password, salt, TEST_KDF, masterKey);
    return {wrappedMk, kdfSalt: bytesToBase64(salt), kdf: {algorithm: "argon2id", ...TEST_KDF}};
}

export type PeerKeyPair = {readonly privateKey: CryptoKey; readonly publicKey: Uint8Array<ArrayBuffer>};

export type Provide = {
    readonly to: Uint8Array<ArrayBuffer>;
    readonly from: Uint8Array<ArrayBuffer>;
    readonly iv: Uint8Array<ArrayBuffer>;
    readonly sealed: Uint8Array<ArrayBuffer>;
};

export async function peerKeyPair(): Promise<PeerKeyPair> {
    const pair = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"]);
    return {privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))};
}

async function handoverAesKey(own: CryptoKey, other: Uint8Array<ArrayBuffer>, requester: Uint8Array,
                              provider: Uint8Array, binding: string): Promise<CryptoKey> {
    const otherKey = await crypto.subtle.importKey("raw", other, CURVE, false, []);
    const shared = await crypto.subtle.deriveBits({name: "ECDH", public: otherKey}, own, 256);
    const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
    const tail = new TextEncoder().encode(binding);
    const info = new Uint8Array(LABEL.length + requester.length + provider.length + tail.length);
    info.set(LABEL, 0);
    info.set(requester, LABEL.length);
    info.set(provider, LABEL.length + requester.length);
    info.set(tail, LABEL.length + requester.length + provider.length);
    return crypto.subtle.deriveKey({name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info}, base,
        {name: "AES-GCM", length: 256}, false, ["encrypt", "decrypt"]);
}

// A másik lap ÁTADÓKÉNT: a kérő nyilvános kulcsára titkosítja a megadott kulcsot.
export async function sealFor(requester: Uint8Array<ArrayBuffer>, binding: string,
                              key: Uint8Array<ArrayBuffer>): Promise<Provide> {
    const own = await peerKeyPair();
    const aesKey = await handoverAesKey(own.privateKey, requester, requester, own.publicKey, binding);
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const sealed = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv}, aesKey, key));
    return {to: requester, from: own.publicKey, iv, sealed};
}

// A másik lap KÉRŐKÉNT: a saját kérésére kapott választ kibontja; `null`, ha nem sikerül.
export async function openProvide(request: PeerKeyPair, provide: Provide, binding: string): Promise<Uint8Array | null> {
    try {
        const aesKey = await handoverAesKey(request.privateKey, provide.from, request.publicKey, provide.from, binding);
        return new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: provide.iv}, aesKey, provide.sealed));
    } catch {
        return null;
    }
}

// A MÁSIK LAP CSATORNÁJA. Minden üzenetet, amit kap, a `seen` listába gyűjt.
export type Peer = {
    readonly seen: unknown[];
    readonly post: (message: unknown) => void;
    readonly provide: (answer: Provide) => void;
};

const openChannels: BroadcastChannel[] = [];

export function openPeer(): Peer {
    const channel = new BroadcastChannel(CHANNEL_NAME);
    openChannels.push(channel);
    const seen: unknown[] = [];
    channel.addEventListener("message", (event: MessageEvent<unknown>) => { seen.push(event.data); });
    return {
        seen,
        post: (message) => { channel.postMessage(message); },
        provide: (answer) => { channel.postMessage({type: "provide", ...answer}); },
    };
}

export function closePeers(): void {
    openChannels.forEach((channel) => { channel.close(); });
    openChannels.length = 0;
}

/* A LÁTOTT ÜZENETEK OLVASÁSA. A bájt-mezőket realm-függetlenül vizsgáljuk (a jsdom-tesztben a csatorna
   másolata a Node realmjéből jön, l. bytes.ts), és saját másolatként adjuk tovább. */
const bytesOf = (value: unknown): Uint8Array<ArrayBuffer> | null => (isBytes(value) ? Uint8Array.from(value) : null);

const typeOf = (message: unknown): unknown =>
    typeof message === "object" && message !== null && "type" in message ? message.type : undefined;

function requestKeyOf(message: unknown): Uint8Array<ArrayBuffer> | null {
    if (typeOf(message) !== "request" || typeof message !== "object" || message === null
        || !("publicKey" in message)) return null;
    return bytesOf(message.publicKey);
}

export const requestsIn = (seen: readonly unknown[]): Uint8Array<ArrayBuffer>[] =>
    seen.flatMap((message) => {
        const publicKey = requestKeyOf(message);
        return publicKey === null ? [] : [publicKey];
    });

export const providesIn = (seen: readonly unknown[]): Provide[] =>
    seen.flatMap((message) => {
        if (typeOf(message) !== "provide" || typeof message !== "object" || message === null
            || !("to" in message) || !("from" in message) || !("iv" in message) || !("sealed" in message)) return [];
        const [to, from, iv, sealed] = [bytesOf(message.to), bytesOf(message.from), bytesOf(message.iv),
            bytesOf(message.sealed)];
        return to === null || from === null || iv === null || sealed === null ? [] : [{to, from, iv, sealed}];
    });

const isArrayBuffer = (value: unknown): value is ArrayBuffer =>
    Object.prototype.toString.call(value) === "[object ArrayBuffer]";

/* VAN-E A KULCS AZ ÜZENETEKBEN, BÁRMILYEN OLVASHATÓ ALAKBAN: nyers bájtsorként (bármilyen bájttömbben,
   nézetben vagy pufferben), vagy base64-, base64url- vagy hexa-szövegként. Az üzenetet mélyen bejárja. */
export function containsKey(message: unknown, key: Uint8Array): boolean {
    if (ArrayBuffer.isView(message) || isArrayBuffer(message)) {
        const bytes = isArrayBuffer(message) ? new Uint8Array(message)
            : new Uint8Array(message.buffer, message.byteOffset, message.byteLength);
        for (let start = 0; start + key.length <= bytes.length; start++)
            if (key.every((byte, index) => bytes[start + index] === byte)) return true;
        return false;
    }
    if (typeof message === "string") {
        const base64 = bytesToBase64(key);
        const base64url = base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
        const hex = Array.from(key, (byte) => byte.toString(16).padStart(2, "0")).join("");
        return [base64.replace(/=+$/, ""), base64url, hex].some((form) => message.includes(form));
    }
    if (typeof message === "object" && message !== null)
        return Object.values(message).some((value) => containsKey(value, key));
    return false;
}

/* A ZÁROLT LAP KÉR: a lock-képernyő előtti kísérlet (masterKeySession `usePeerUnlockAttempt`) a zárolt
   munkamenet beiratkozásával. Megvárjuk, hogy a kérés elmenjen, aztán a hookot lebontjuk: a függő kérés a
   modulban marad (ahogy élesben a határidő után is), a karika időzítője viszont nem fut tovább a teszt
   után. A hookot a hívó adja át, mert a tesztek a modul friss példányával dolgoznak. Visszaadja a kérés
   nyilvános kulcsát. */
export async function askWhileLocked(usePeerUnlockAttempt: (enrollment: Enrollment | null) => boolean,
                                     enrollment: Enrollment, peer: Peer): Promise<Uint8Array<ArrayBuffer>> {
    const before = requestsIn(peer.seen).length;
    const {unmount} = renderHook(() => usePeerUnlockAttempt(enrollment));
    await waitFor(() => expect(requestsIn(peer.seen)).toHaveLength(before + 1));
    unmount();
    return at(requestsIn(peer.seen), before, "kérés");
}

/* EGY KÉSŐBB KINYITHATÓ AJTÓ a versenyhelyzet-tesztekhez: a kód egy pontján megállunk, a teszt közben
   lép, aztán továbbengedjük. */
type Gate = {readonly promise: Promise<void>; readonly open: () => void};

function gate(): Gate {
    let open = (): void => {};
    const promise = new Promise<void>((resolve) => { open = resolve; });
    return {promise, open: () => { open(); }};
}

/* MEGÁLLÍTÁS a kulcs-átadás egy átengedő kémén (a vizsgált lap hívásán): a kém KÖVETKEZŐ hívása a
   megadott ponton megáll - „before": a valódi megvalósítás előtt, „after": utána, mielőtt a hívó
   megkapná az eredményt -, és a teszt közben lép (kilép, belép, új kérést indít). */
export type Pause = {readonly reached: Promise<void>; readonly release: () => void};

function realOf<F>(implementation: F | undefined, name: string): F {
    if (implementation === undefined) throw new Error(`A(z) ${name} kémének nincs valódi megvalósítása.`);
    return implementation;
}

// A titkosítás megállítása. A `keyGiven` azt gyűjti, adott-e kulcsot a lap, amikor a titkosítás elkérte.
export function pauseSeal(spy: MockedFunction<typeof sealKeyFor>,
                          point: "before" | "after"): Pause & {readonly keyGiven: boolean[]} {
    const real = realOf(spy.getMockImplementation(), "sealKeyFor");
    const [reached, released] = [gate(), gate()];
    const keyGiven: boolean[] = [];
    spy.mockImplementationOnce(async (requester, binding, keyNow) => {
        const observedKeyNow = (): Uint8Array<ArrayBuffer> | null => {
            const key = keyNow();
            keyGiven.push(key !== null);
            return key;
        };
        if (point === "before") {
            reached.open();
            await released.promise;
        }
        const result = await real(requester, binding, observedKeyNow);
        if (point === "after") {
            reached.open();
            await released.promise;
        }
        return result;
    });
    return {reached: reached.promise, release: released.open, keyGiven};
}

// A kibontás megállítása - a valódi kibontás UTÁN, mielőtt a lap megkapná a kulcsot.
export function pauseOpen(spy: MockedFunction<typeof openSealedKey>): Pause {
    const real = realOf(spy.getMockImplementation(), "openSealedKey");
    const [reached, released] = [gate(), gate()];
    spy.mockImplementationOnce(async (request, answer, binding) => {
        const result = await real(request, answer, binding);
        reached.open();
        await released.promise;
        return result;
    });
    return {reached: reached.promise, release: released.open};
}

// A kulcspár készítésének megállítása - a valódi készítés UTÁN, mielőtt a lap megkapná.
export function pauseCreate(spy: MockedFunction<typeof createKeyRequest>): Pause {
    const real = realOf(spy.getMockImplementation(), "createKeyRequest");
    const [reached, released] = [gate(), gate()];
    spy.mockImplementationOnce(async () => {
        const result = await real();
        reached.open();
        await released.promise;
        return result;
    });
    return {reached: reached.promise, release: released.open};
}

/* EGY ÁTENGEDŐ KÉM i-edik hívásának eredménye, megvárva (a kulcs-átadás függvényei aszinkronok). A kém
   eredménylistáját kapja (`spy.mock.results`). */
type SpyResult<T> = {readonly type: "return"; readonly value: Promise<T>}
    | {readonly type: "throw" | "incomplete"; readonly value: unknown};

export async function resultOf<T>(results: readonly SpyResult<T>[], index: number): Promise<T> {
    const result = at(results, index, "hívás");
    if (result.type !== "return") throw new Error(`A(z) ${index}. hívás nem tért vissza (${result.type}).`);
    return await result.value;
}
