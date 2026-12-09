import {at} from "./at";

/* A MÁSIK LAP A KULCS-ÁTADÁSBAN - a kulcs-átadás (e2ee/keyHandover.ts) tesztjeihez.

   A PROTOKOLL ITT KÜLÖN, FÜGGETLENÜL VAN MEGÍRVA, nem az e2ee/keyHandover.ts-ből importálva. Ha a
   kulcs-átadás mindkét oldalon ugyanúgy hibázna (például a kötés kimaradna a cél-címkéből), egy
   ugyanazzal a kóddal beszélő „másik lap" ezt nem venné észre; ez a leírás a protokoll szövegéből
   készült (a keyHandover.ts fejkommentje). */

const CURVE: EcKeyGenParams = {name: "ECDH", namedCurve: "P-256"};
const LABEL = new TextEncoder().encode("notes/e2ee/key-handover/v1");
const IV_BYTES = 12;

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

/* EGY ÁTENGEDŐ KÉM i-edik hívásának eredménye, megvárva (a kulcs-átadás függvényei aszinkronok). A kém
   eredménylistáját kapja (`spy.mock.results`). */
type SpyResult<T> = {readonly type: "return"; readonly value: Promise<T>}
    | {readonly type: "throw" | "incomplete"; readonly value: unknown};

export async function resultOf<T>(results: readonly SpyResult<T>[], index: number): Promise<T> {
    const result = at(results, index, "hívás");
    if (result.type !== "return") throw new Error(`A(z) ${index}. hívás nem tért vissza (${result.type}).`);
    return await result.value;
}
