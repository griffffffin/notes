/* A MESTERKULCS ÁTADÁSA KÉT LAP KÖZÖTT, TITKOSÍTVA (E2EE.md 6.6, F3b-2).

   MIÉRT KELL TITKOSÍTANI egy üzenetet, ami a böngészőn belül marad. A lapok közti csatorna
   (BroadcastChannel, masterKeySession.ts) üzenete a böngésző FŐ folyamatán megy át: ez a böngésző
   központi folyamata, a lapoké mellett, és a böngésző bezárásáig él - asztali gépen napokig. Az ott
   maradt másolathoz egy lap nem fér hozzá, felülírni sem tudja, a memóriája pedig a swapbe, a
   hibernálás lemezképébe vagy egy összeomlás-jelentésbe kerülhet. MÉRVE (2026-12-08, Chromium 156, a
   böngésző folyamatainak memóriáját végigolvasva): a csatornán nyersen küldött kulcs közvetlenül az
   átadás után 3 futásból 3-szor ott volt a fő folyamatban, base64-szövegként küldve 3-ból 2-szer, és
   nyers bájtként két futásban akkor is megmaradt, amikor a lapok a saját másolatukat már felülírták.
   A csatornán ezért csak olyasmi mehet, amiből a kulcs nem olvasható ki.

   A PROTOKOLL a böngésző beépített, auditált WebCrypto-jával, az ECIES néven ismert minta szerint:
     1. A KÉRŐ (zárolt) lap egyszer használatos P-256 kulcspárt készít (`createKeyRequest`). A titkos
        fele nem kinyerhető; a nyilvánosat küldi el.
     2. Az ÁTADÓ (feloldott) lap a saját, szintén egyszer használatos kulcspárjával ECDH-t számol a
        kérő nyilvános kulcsára. (ECDH: két fél a saját titkos és a másik nyilvános kulcsából ugyanazt
        a közös titkot számolja ki, anélkül hogy a titkot bárki elküldené.) A közös titokból
        HKDF-SHA-256-tal AES-GCM-kulcsot vezet le, azzal titkosítja a mesterkulcsot, és a saját
        nyilvános kulcsát, az IV-t meg a titkos szöveget küldi vissza (`sealKeyFor`).
     3. A kérő a saját titkos felével és az átadó nyilvános kulcsával ugyanazt a kulcsot vezeti le, és
        visszafejt (`openSealedKey`).
   A közös titkot csak a két lap ismeri. A csatornán, tehát a fő folyamatban is, csak a két nyilvános
   kulcs és a titkos szöveg jár. A másik lap nyilvános kulcsát mindkét oldal maga ellenőrzi, mielőtt
   számolna vele (lent, „A MÁSIK LAP NYILVÁNOS KULCSA").

   A KÖTÉS (`binding`). A levezetés cél-címkéjébe (a HKDF `info`-ja) a két nyilvános kulcs mellé a
   hívó által adott kötés is bekerül: egy szöveg, ami pontosan egy mesterkulcshoz tartozik (hogy mi,
   azt a hívó választja). Ha a két lap kötése eltér (más fiók, vagy egy törölt és azonos néven újra
   létrehozott fiók nyitva maradt lapja), a két oldal más kulcsot vezet le, a visszafejtés elbukik, és
   a kérő nem vesz át idegen kulcsot.

   HITELESÍTÉS NINCS, és nem is kell. A csatornára csak a mi originünk lapjai írhatnak (ezt a böngésző
   kényszeríti ki), és aki ott kódot futtat (XSS), az a lap memóriájában a kulcsot amúgy is eléri
   (masterKeySession.ts, FENYEGETÉSMODELL). A titkosítás a böngésző saját folyamatai ellen véd: amit
   azok őriznek, abból ne lehessen kulcsot olvasni.

   AMI A LAPBAN MARAD. Az egyszer használatos titkok (a két titkos kulcs, a közös titok, az AES-kulcs)
   a lapok saját folyamataiban élnek. Ott a munkamenet alatt maga a mesterkulcs is megvan, tehát egy
   ott maradt másolat semmi újat nem ad. A JavaScriptben csak a közös titok jár, azt rögtön
   felülírjuk; a többi a WebCrypto-é, és nem kinyerhető. A kijelentkezéskor új folyamatot
   adó köztes oldal az F3b-2 hátralévő része (E2EE.md, „Állapot").

   MÉRVE (2026-12-08, Chromium 156, 2×3 futás ismert és 2×3 véletlen kulcsokkal): sem közvetlenül az
   átadás után, sem a helyi kijelentkezés után nem volt a fő, a hálózati vagy a GPU-folyamatban se
   mesterkulcs, se egyszer használatos titok. Miután pedig mindkét lap egy elszigetelt (COOP és COEP
   fejléces) oldalra navigált, és ettől a böngésző új folyamatot adott nekik (a régiek kiléptek), egyik
   folyamatban sem. A kontroll szerint a keresés nem vak: a titkos szöveget és a nyilvános kulcsot a fő
   folyamatban megtalálta. Egy átadás ideje a Pi-n 15-18 ms (egy első futásban 30 ms). */

import {KEY_BYTES} from "./masterKey";

const CURVE: EcKeyGenParams = {name: "ECDH", namedCurve: "P-256"};
/* A cél-címke ELEJE, verzióval: ha a formátum egyszer változik, a régi és az új változat más kulcsot
   vezet le, és nem tudnak egymásnak csendben rossz kulcsot átadni (egy frissítés után a régi kódú
   nyitott lap és az új lap között). */
const LABEL = new TextEncoder().encode("notes/e2ee/key-handover/v1");
// Az RFC 5869 szerinti „nincs só": a HKDF ilyenkor csupa nulla sót használ. A bemenet véletlen.
const NO_SALT = new Uint8Array(0);
const GCM_TAG_BYTES = 16;

// A P-256 nyilvános kulcsa tömörítetlen pontként: 0x04, aztán a két 32 bájtos koordináta.
export const PUBLIC_KEY_BYTES = 65;
export const IV_BYTES = 12;
// A titkosított mesterkulcs: a kulcs és a GCM hitelesítő címkéje.
export const SEALED_KEY_BYTES = KEY_BYTES + GCM_TAG_BYTES;

// A kérő lap egyszer használatos kulcspárja: a titkos fele nem kinyerhető, a nyilvánosat küldi el.
export type KeyRequest = {readonly privateKey: CryptoKey; readonly publicKey: Uint8Array<ArrayBuffer>};

// Az átadó válasza: a saját nyilvános kulcsa, az IV és a titkosított kulcs (a GCM-címkével).
export type SealedKey = {
    readonly from: Uint8Array<ArrayBuffer>;
    readonly iv: Uint8Array<ArrayBuffer>;
    readonly sealed: Uint8Array<ArrayBuffer>;
};

/* A MÁSIK LAP NYILVÁNOS KULCSA: valóban pont-e a P-256 görbén. Az ECDH-hoz a szabvány előírja, hogy a
   másik fél nyilvános kulcsát ellenőrizni kell (SEC 1 3.2.2.1; NIST SP 800-56A, 5.6.2.3): egy görbén
   kívüli „pontra" számolt közös titok kitalálható lehet. MÉRVE (2026-12-09, a böngésző-tesztek
   motorjaiban): a Chromium és a Firefox a görbén kívüli pontot már az importnál elutasítja, a WebKit (a
   Playwright linuxos buildje) viszont elfogadja, és számol vele. A (0, 0) „pontra" 50 friss titkos
   kulcsból 18-szor csupa nulla közös titkot adott, a többiben hibát dobott; a görbén kívüli, de nem nulla
   pontokra minden próbában számolt. (A valódi Safari más kripto-könyvtárral fut, azt itt nem mérhetjük.)
   Ezért nem a motorra bízzuk: a kód maga ellenőriz, mindkét oldalon, mielőtt a pontot a WebCrypto-nak
   átadná. A mi fenyegetésmodellünkben ez nem nyit új utat (aki a csatornára írhat, érvényes kulccsal is
   kérhet, l. HITELESÍTÉS fent), de így a protokoll mindhárom motorban ugyanúgy viselkedik, és egy
   gyenge közös titokkal lezárt kulcs akkor sem kerülhet a csatornára, ha valaki rossz pontot küld.

   A P-256 KOFAKTORA 1: a görbe minden pontja a teljes, prím rendű csoport eleme, kis rendű alcsoport
   nincs, a végtelen távoli pont pedig 65 bájton le sem írható. A teljes ellenőrzés így három lépés: a
   tömörítetlen alak jelzője (0x04), a két koordináta a modulusnál kisebb (különben ugyanaz a pont több
   alakban is leírható volna), és a pont kielégíti a görbe egyenletét. A paraméterek: SEC 2, 2.4.2. */
const FIELD_PRIME = 0xffffffff00000001000000000000000000000000ffffffffffffffffffffffffn;
const CURVE_B = 0x5ac635d8aa3a93e7b3ebbd55769886bc651d06b0cc53b0f63bce3c3e27d2604bn;
const COORDINATE_BYTES = 32;

// Egy koordináta nagy-endián egészként, ha kisebb a modulusnál; különben `null`.
function coordinate(bytes: Uint8Array): bigint | null {
    const value = bytes.reduce((total, byte) => (total << 8n) | BigInt(byte), 0n);
    return value < FIELD_PRIME ? value : null;
}

function isOnCurve(point: Uint8Array): boolean {
    if (point.length !== PUBLIC_KEY_BYTES || point[0] !== 0x04) return false;
    const x = coordinate(point.subarray(1, 1 + COORDINATE_BYTES));
    const y = coordinate(point.subarray(1 + COORDINATE_BYTES));
    if (x === null || y === null) return false;
    // y² = x³ - 3x + b (mod p). A `%` eredménye a bal oldal előjelét viszi, a nulla-vizsgálatot ez nem érinti.
    return (y * y - (x * x * x - 3n * x + CURVE_B)) % FIELD_PRIME === 0n;
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
    const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        joined.set(part, offset);
        offset += part.length;
    }
    return joined;
}

export async function createKeyRequest(): Promise<KeyRequest> {
    const pair = await crypto.subtle.generateKey(CURVE, false, ["deriveBits"]);
    return {privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey))};
}

/* A KÉT LAP KÖZÖS KULCSA. Mindkét oldal ugyanazt számolja: a saját titkos kulcsát a másik nyilvános
   kulcsával. A cél-címke a két nyilvános kulcsot (kérő, átadó sorrendben) és a kötést tartalmazza. A
   másik lap kulcsa csak az ellenőrzésen át jut a WebCrypto-hoz: ez az egyetlen hely, ahol importáljuk. */
async function handoverKey(privateKey: CryptoKey, peerPublicKey: Uint8Array<ArrayBuffer>,
                           requester: Uint8Array<ArrayBuffer>, provider: Uint8Array<ArrayBuffer>,
                           binding: string, usage: "encrypt" | "decrypt"): Promise<CryptoKey> {
    if (!isOnCurve(peerPublicKey)) throw new Error("A másik lap nyilvános kulcsa nem pont a P-256 görbén.");
    const peer = await crypto.subtle.importKey("raw", peerPublicKey, CURVE, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({name: "ECDH", public: peer}, privateKey, 256));
    try {
        const base = await crypto.subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
        const info = concat(LABEL, requester, provider, new TextEncoder().encode(binding));
        return await crypto.subtle.deriveKey({name: "HKDF", hash: "SHA-256", salt: NO_SALT, info}, base,
            {name: "AES-GCM", length: 256}, false, [usage]);
    } finally {
        shared.fill(0);
    }
}

/* AZ ÁTADÓ OLDAL. A titkosítandó kulcsot a TITKOSÍTÁS PILLANATÁBAN kéri el (`keyNow`), nem előre: a
   levezetés aszinkron, és közben a lap kijelentkezhet, vagy a kulcsa kicserélődhet. Ha addigra nincs
   átadható kulcs (`null`), nincs válasz. A WebCrypto a bájtokat a hívás pillanatában lemásolja (a
   szabvány szerint), tehát a hívó kulcsa utána felülírható.

   MINDEN BUKÁS `null`, csendben. A kérő nyilvános kulcsa egy másik laptól jön; ha nem érvényes pont a
   görbén (fent, „A MÁSIK LAP NYILVÁNOS KULCSA"), a rossz bemenetet elengedjük, ahogy a lapok közti
   csatorna minden rossz alakú üzenetét (masterKeySession.ts). Az elmaradt átadás nem hiba: a kérő lap
   a jelszót kéri.
   Hogy a böngészők a műveleteket egyáltalán támogatják, azt a böngésző-tesztek mérik, mindhárom
   motorban (keyHandover.browser.test.ts). */
export async function sealKeyFor(requester: Uint8Array<ArrayBuffer>, binding: string,
                                 keyNow: () => Uint8Array<ArrayBuffer> | null): Promise<SealedKey | null> {
    try {
        const own = await createKeyRequest();
        const key = await handoverKey(own.privateKey, requester, requester, own.publicKey, binding, "encrypt");
        const plaintext = keyNow();
        if (plaintext === null) return null;
        const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
        const sealed = new Uint8Array(await crypto.subtle.encrypt({name: "AES-GCM", iv}, key, plaintext));
        return {from: own.publicKey, iv, sealed};
    } catch {
        return null;
    }
}

/* A KÉRŐ OLDAL. A visszafejtett bájtok a hívóéi: ő veszi át őket kulcsnak, vagy ő írja felül. `null`,
   ha a válasz nem nekünk szól, nem a mi kötésünkkel készült (más fiók), vagy sérült. */
export async function openSealedKey(request: KeyRequest, answer: SealedKey,
                                    binding: string): Promise<Uint8Array<ArrayBuffer> | null> {
    try {
        const key = await handoverKey(request.privateKey, answer.from, request.publicKey, answer.from, binding,
            "decrypt");
        return new Uint8Array(await crypto.subtle.decrypt({name: "AES-GCM", iv: answer.iv}, key, answer.sealed));
    } catch {
        return null;
    }
}
