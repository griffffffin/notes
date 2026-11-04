/* A HITELESÍTETT KÉRÉSEK KÖZÖS BEÁLLÍTÁSA: időkorlát és süti, egy helyen.

   Minden sütivel hitelesített kérés innen veszi a beállítását, nem saját másolatból: két
   másolatot semmi nem tart össze, és ha az egyikben megváltozik az időkorlát, a másik némán a
   régivel fut tovább. (A szerződés-hiba jelentése kivétel: hitelesítés nélküli végpontra megy,
   a saját, rövidebb időkorlátjával - l. contractFault.ts.)

   AZ IDŐKORLÁT. Egy szerverhívás legfeljebb ennyi ideig várhat válaszra. Időkorlát NÉLKÜL egy
   néma szerver vagy megszakadt hálózat esetén a kérés örökké függne - sem a siker-, sem a
   hiba-ág nem futna le -, és a betöltő-jelző a végtelenségig pörögne. 15 s bőven elég a
   leglassabb valós válasznak is, de véges. Az axiosnál a 0 nem azonnali lejáratot jelent,
   hanem azt, hogy NINCS időkorlát - ezért a végességet teszt őrzi (sessionRequest.test.ts).

   MINDEN KÉRÉS VIGYE A SÜTIT. Az axios alapból NEM küld sütit cross-origin kérésnél, és
   fejlesztéskor épp ilyen a felállás: a Vite dev szervere az 5173-on, az API a 3001-en - más
   origin, hiába ugyanaz a gép. Enélkül a fejlesztői mód némán hitelesítetlen volna (minden
   kérés 401), miközben a süti ott van a böngészőben. Élesben azonos originről megy, ott ez a
   beállítás nem változtat semmin - de kimondva nem tud elcsúszni.

   Az `as const` miatt a mezők csak olvashatók: a közös példányt egyik hívó sem írhatja át a
   többi alatt. Ha egy kérésnek több kell (például lemondó jel), szétteríti:
   `{...withSession, signal}`. */
const REQUEST_TIMEOUT_MS = 15 * 1000;

export const withSession = {timeout: REQUEST_TIMEOUT_MS, withCredentials: true} as const;
