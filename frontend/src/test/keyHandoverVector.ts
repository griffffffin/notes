/* A KULCS-ÁTADÁS ARANY VEKTORA (e2ee/keyHandover.ts) - a jsdom- és a böngésző-teszt közös bemenete.

   FÜGGETLEN IMPLEMENTÁCIÓBÓL JÖN: a Node beépített ECDH-, HKDF- és AES-GCM-függvényeiből
   (crypto.createECDH, hkdfSync, createCipheriv), a protokoll leírása szerint (a keyHandover.ts
   fejkommentje), 2026-12-09-én. A bemenetek bájtsorok, hogy bárki újraszámolhassa: a kérő titkos
   kulcsa 01 02 … 20, az átadóé 41 42 … 60, az átadott kulcs 00 01 … 1f, az IV 70 71 … 7b, a kötés a
   lenti szöveg. A számoló azt is ellenőrizte, hogy az üres só ugyanazt adja, mint a 32 nulla bájt
   (RFC 5869).

   KÉT DOLGOT RÖGZÍT: hogy a böngésző ugyanazt számolja, mint egy másik implementáció, és hogy a
   protokoll (a cél-címke, a sorrend, a kötés helye) nem változott csendben. Egy csendes változás után a
   frissítés előtt nyitott lap és az új lap nem tudnának egymásnak kulcsot átadni; a változásnak a
   címke verzióját is léptetnie kell.

   A KULCSOK ITT NEM TITKOK: rögzített bájtsorok, csak a méréshez. A kérő titkos kulcsa JWK-alakban
   (`d`, base64url) kell, mert a WebCrypto nyers alakban nem importál titkos EC-kulcsot. */

const hex = (text: string): Uint8Array<ArrayBuffer> =>
    Uint8Array.from(text.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));

const REQUESTER_PUBLIC = hex("04515c3d6eb9e396b904d3feca7f54fdcd0cc1e997bf375dca515ad0a6c3b4035f"
    + "4536be3a50f318fbf9a5475902a221502bef0d57e08c53b2cc0a56f17d9f9354");

const base64url = (bytes: Uint8Array): string =>
    btoa(String.fromCharCode(...bytes)).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export const GOLDEN = {
    requesterPrivateJwk: {
        kty: "EC",
        crv: "P-256",
        d: "AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA",
        x: base64url(REQUESTER_PUBLIC.subarray(1, 33)),
        y: base64url(REQUESTER_PUBLIC.subarray(33)),
    },
    requesterPublic: REQUESTER_PUBLIC,
    providerPublic: hex("04261efbd3550cf068ef013ed7366ba32f5d6fe557b4b2abce8ade58cba168a55e"
        + "1788a0b29a56a6abec4084c0c96bd3dcbca6b507f35dbea9e985708479d8bdc9"),
    iv: hex("707172737475767778797a7b"),
    sealed: hex("7a3f39240052cff1eb3beb92d658a4154936c4055f1a55a528b8946e951e7407"
        + "b30a92eecb9126c0aaf7e651cd33cc0d"),
    masterKey: hex("000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"),
    binding: "notes/test/golden-binding",
};

/* PONTOK A NYILVÁNOS KULCS ELLENŐRZÉSÉHEZ (keyHandover.ts, „A MÁSIK LAP NYILVÁNOS KULCSA"), a P-256
   paramétereiből számolva (Node, BigInt, 2026-12-09). Az x = 0 a görbén van, a lenti y-nal: ez az
   érvényes kontroll, a többi ebből készül. */
const ZERO_X_Y = "66485c780e2f83d72433bd5d84a06bb6541c2af31dae871728bf856a174f93f4";
const FIELD_PRIME = "ffffffff00000001000000000000000000000000ffffffffffffffffffffffff";
const ZERO_COORDINATE = "00".repeat(32);

export const POINTS = {
    valid: hex(`04${ZERO_COORDINATE}${ZERO_X_Y}`),
    invalid: {
        // A (0, 0) „pont": a WebKit erre bármely titkos kulccsal csupa nulla közös titkot számol (MÉRVE).
        "a (0, 0)": hex(`04${ZERO_COORDINATE}${ZERO_COORDINATE}`),
        // Az érvényes pont y-jának legalsó bitje átfordítva: már nincs a görbén.
        "az átfordított bitű": hex(`04${ZERO_COORDINATE}${ZERO_X_Y.slice(0, -1)}5`),
        // Az érvényes pont, de az x a modulussal eltolva (x = p): a modulo vett egyenlet teljesül,
        // csak a koordináta tartománya árulja el.
        "a modulussal eltolt": hex(`04${FIELD_PRIME}${ZERO_X_Y}`),
        // Az érvényes pont koordinátái a tömörített alak jelzőjével: nem ez a formátum.
        "a rossz jelzőjű": hex(`02${ZERO_COORDINATE}${ZERO_X_Y}`),
        // Az érvényes pont egy nulla bájttal hosszabban (az y elé szúrva): a koordináták értéke nem
        // változik, csak a hossz árulja el.
        "a megnyújtott": hex(`04${ZERO_COORDINATE}00${ZERO_X_Y}`),
    },
};

// A kérő oldala az arany vektorból: a titkos kulcs nem kinyerhetőként importálva, ahogy élesben készül.
export async function goldenRequest(): Promise<{privateKey: CryptoKey; publicKey: Uint8Array<ArrayBuffer>}> {
    const privateKey = await crypto.subtle.importKey("jwk", GOLDEN.requesterPrivateJwk,
        {name: "ECDH", namedCurve: "P-256"}, false, ["deriveBits"]);
    return {privateKey, publicKey: GOLDEN.requesterPublic};
}
