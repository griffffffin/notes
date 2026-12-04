/* BÁJT-VIZSGÁLATOK A TESZTEKHEZ - a kulcsok felülírásának tesztjeihez. */

/* CSUPA NULLA-E, azaz felülírták-e. Szándékosan a vizsgált kódtól független mérce: ha a kód egy
   hasonló vizsgálata elromlik, a teszt ne ugyanazzal a hibával mérjen. */
export const isAllZero = (bytes: Uint8Array): boolean => bytes.every((byte) => byte === 0);

/* BÁJTTÖMB-E, realm-függetlenül. A jsdom-környezetben a tesztkód és a Node belső függvényei más-más
   globális `Uint8Array`-t látnak, így egy könyvtár kimenetére az `instanceof Uint8Array` hamis is
   lehet, holott bájttömb (MÉRVE 2026-10-22: a TextEncoder, a structuredClone és a WebCrypto
   kimenetén). A típus szerinti címke viszont mindkét oldalon ugyanaz. */
export const isBytes = (value: unknown): value is Uint8Array =>
    ArrayBuffer.isView(value) && Object.prototype.toString.call(value) === "[object Uint8Array]";
