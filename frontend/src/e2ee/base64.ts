/* BASE64 a böngésző btoa/atob-jával, DARABOLVA — a bájt↔szöveg átalakítás egy helyen az
   e2ee-modulokhoz (aead.ts, masterKeySession.ts).

   A DARABOLÁS NEM ÓVATOSKODÁS: a `String.fromCharCode(...bytes)` a tömb MINDEN bájtját
   külön argumentumként adná át, és a JS-motorok argumentum-száma véges — egy nagyobb
   tartalomnál `RangeError: Maximum call stack size exceeded` lenne belőle, némán. A 8192-es
   darabolás ezt zárja ki. A részletes indoklás a draftCrypto.ts-ben: az KÜLÖN feature
   (piszkozat, más formátum), saját másolattal; ez a közös segéd az ÚJ e2ee-modulokhoz.

   A DEKÓDOLÁS NATÍV, AHOL A BÖNGÉSZŐ TUDJA (E2EE.md 6.3 D5). A `Uint8Array.fromBase64` a
   böngésző beépített dekódolója; a tartalék út (`atob` + `Uint8Array.from`) karakterenként
   egy függvényhívással dolgozik, és MÉRVE (E2EE.md 6.2 G) 12–18×-osan lassabb: 50 000
   idézet első szinkronjánál 4×-es CPU-fojtással 7,3 s a natív 0,45 s-ával szemben. Az új
   függvényt nem minden böngésző ismeri, ezért a típusa OPCIONÁLIS (nativeBase64.d.ts), és
   futásidőben nézzük meg; a régi út — helyes, csak lassú — tartalékként marad. A kettő
   ugyanarra a bemenetre ugyanazt adja (mérve, Chrome 151: 2000 véletlen és 18 szélső eset —
   szóköz, hiányzó vagy fölös `=`, idegen karakter): ugyanazt fogadják el, és ugyanarra
   dobnak, csak más hibatípussal (`SyntaxError` / `InvalidCharacterError`), amire a hívók
   nem építenek.

   A KÓDOLÁS a régi úton marad: nem forró út (mentéskor elemenként egyszer fut), és a mérés
   nem mutatott rajta gondot.

   A DEKÓDOLÓ TÍPUSA `Uint8Array<ArrayBuffer>`, nem a tágabb `Uint8Array`. Egy bájttömb mögött
   kétféle memória állhat: saját `ArrayBuffer`, vagy a szálak közt megosztható
   `SharedArrayBuffer`. A WebCrypto (`crypto.subtle.importKey` és társai) csak az elsőt
   fogadja el, ezért a tágabb típust a fordító ott elutasítja (MÉRVE: TS2769 a mesterkulcson).
   Mindkét dekódoló út friss, saját ArrayBuffer-t ad, tehát a szűkebb típus a forrásnál igaz,
   és nem kell utólag másolni vagy állítani. */

const CHUNK = 8192;

export function bytesToBase64(bytes: Uint8Array): string {
    let binary = "";
    for (let index = 0; index < bytes.length; index += CHUNK)
        binary += String.fromCharCode(...bytes.subarray(index, index + CHUNK));
    return btoa(binary);
}

export const base64ToBytes = (text: string): Uint8Array<ArrayBuffer> =>
    Uint8Array.fromBase64 === undefined
        ? Uint8Array.from(atob(text), (character) => character.charCodeAt(0))
        : Uint8Array.fromBase64(text);
