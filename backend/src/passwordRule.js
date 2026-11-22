/* A JELSZÓ ALAKJA - a normalizálás és a regisztrációs szabály.

   A KÉT CSOMAG KÖZÖS SZERZŐDÉSE. A frontend párja a frontend/src/passwordRule.ts; a kettőt a
   frontendContract.test.js köti össze (a szabály forrása és jelzői, és a normalizálási alak betűre
   egyezzen). A szerveré a valódi kapu, a kliensé az azonnali visszajelzés és a kulcsszármaztatás.

   A DÖNTÉS (a user, 2026-11-21): a jelszóban bármilyen nyomtatható karakter állhat - írásjel, szóköz,
   ékezetes betű, más írásrendszer betűje is -, de kisbetű, nagybetű és számjegy továbbra is KELL bele,
   és legalább 8 karakter hosszú. Indok: a jelszókezelők gyakran írásjelet
   is tesznek a generált jelszóba, és egy szóközös jelmondat vagy egy ékezetes szó is lehet erős jelszó.

   MIÉRT KELL NORMALIZÁLNI. Ugyanaz a látható karakter többféle bájtsorként is érkezhet: az „é” lehet
   egyetlen kódpont (U+00E9), vagy egy „e” és egy kombináló ékezet (U+0065 U+0301) - a billentyűzettől
   és a rendszertől függ, melyiket kapjuk. Normalizálás nélkül a kettő két KÜLÖNBÖZŐ jelszó volna: egy
   másik eszközről a belépés elbukna, és mivel a mesterkulcs is a jelszóból származik, a titkosított
   tartalom és a mentés visszafejtése is. Ezért a jelszót MINDEN felhasználás előtt ugyanarra az alakra
   hozzuk: a szerver a szabály, a hash-elés és az ellenőrzés előtt (controllers/Users/create.js,
   controllers/Users/login.js), a mentés-visszafejtő a kulcsszármaztatás előtt
   (scripts/decrypt-export.js), a kliens a küldés és a kulcsszármaztatás előtt.

   MIÉRT NFKC. A NIST jelszó-irányelve (SP 800-63B) az NFKC-t vagy az NFKD-t ajánlja: a
   „kompatibilitási” változatokat (a teljes szélességű „Ａ”-t, a „ﬁ” ligatúrát) is a közönséges alakjukra
   hozza, így egy másik beviteli módszer sem ad más jelszót. A választás VÉGLEGES jellegű: egy későbbi
   váltás a nem-ASCII jelszavú fiókokat zárná ki. A korábbi szabály szerint
   megadott jelszót nem érinti: az NFKC azt változatlanul hagyja.

   A SZABÁLY a normalizált alakon, a `u` jelzővel (a hossz így KÓDPONTBAN értendő, a betű-osztály pedig
   Unicode-tulajdonság: az „á” is kisbetű, az „Á” is nagybetű):
     - legalább egy kisbetű (\p{Ll}), egy nagybetű (\p{Lu}) és egy számjegy (\p{Nd});
     - legalább 8 karakter, és egyik sem lehet
         vezérlőkarakter (\p{Cc}: sortörés, tabulátor, NUL),
         páratlan helyettesítő (\p{Cs}: hibás UTF-16 - bájtokká alakítva U+FFFD-vé torzulna, tehát két
         különböző bevitel ugyanazt a kulcsot adná),
         sor- vagy bekezdés-elválasztó (\p{Zl}, \p{Zp}: nem gépelhetők, és a sortöréshez hasonlóan
         kettévágnák a szöveget - a `.` sem lép át rajtuk, a fenti előretekintések tehát csalnának). */
const NORMALIZATION_FORM = "NFKC";

/** A jelszó egységes alakja - minden ellenőrzés, hash-elés és kulcsszármaztatás ezt kapja. */
const normalizePassword = (password) => password.normalize(NORMALIZATION_FORM);

const PASSWORD_RULE = /^(?=.*\p{Ll})(?=.*\p{Lu})(?=.*\p{Nd})[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{8,}$/u;

module.exports = {NORMALIZATION_FORM, normalizePassword, PASSWORD_RULE};
