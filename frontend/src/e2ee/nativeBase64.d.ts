/* A NATÍV BASE64-DEKÓDOLÓ TÍPUSA — szándékosan OPCIONÁLISKÉNT.

   A `Uint8Array.fromBase64` új böngésző-függvény (a TC39 „ArrayBuffer to/from Base64"
   javaslatából): a Chrome 151 és 153 ismeri (mérve, 2026-10-05), a régebbi böngészők
   nem. A projekt `lib`-je (ES2023, tsconfig.json) még nem írja le, ezért itt fűzzük hozzá
   a `Uint8ArrayConstructor`-hoz (deklaráció-összefésülés, l. vite-env.d.ts).

   AZ OPCIONÁLIS JEL (`?`) A LÉNYEG: azt mondja ki, amit tudunk — a függvény VAGY ott van,
   VAGY nincs. A fordító így nem engedi feltétel nélkül meghívni (mérve, TypeScript
   7.0.2: „TS2722: Cannot invoke an object which is possibly 'undefined'"), tehát aki
   használja, annak futásidőben meg kell néznie (src/e2ee/base64.ts). Az ESNext `lib`
   ugyanezt KÖTELEZŐKÉNT írja le — azzal régi böngészőn fordítási hiba helyett futás
   közben, „fromBase64 is not a function"-nel bukna el a dekódolás, ezért nem arra
   váltottunk.

   Ha a `lib` egyszer mégis ESNext-re lép, a két leírás HANGOSAN ütközik (mérve: „TS2300:
   Duplicate identifier 'fromBase64'") — akkor kell eldönteni, hogy a támogatott böngészők
   mind ismerik-e már, és ez a fájl törölhető-e. */
interface Uint8ArrayConstructor {
    fromBase64?: (text: string) => Uint8Array<ArrayBuffer>;
}
