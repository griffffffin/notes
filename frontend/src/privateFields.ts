/* A TARTALMAT FOGADÓ űrlapok és szövegmezők közös attribútumai: a böngésző a beírt szöveget
   se a saját tárolóiba ne mentse, se ne adja tovább (E2EE.md 1.). A user elve (2026-10-23):
   „a biztonság az elsődleges", akkor is, ha kényelembe kerül.

   A FORMRA: `autocomplete="off"`. MÉRVE (Chrome, 2026-10-23): a Chrome a munkamenet-
   visszaállításhoz a mezők tartalmát NYÍLTAN a profil `Sessions` mappájába írja, és a
   hozzáfűzős naplóban a kitörölt szöveg is megmarad. A form attribútuma a form MINDEN
   mezőjét kizárja, a később hozzáadottakat is, külön teendő nélkül. Ugyanez kapcsolja ki az
   űrlap-előzményt, vagyis a korábbi értékek felajánlását. A belépési és a feloldó form is
   megkapja, mert ott a JELSZÓ a tét: a szem-ikonnal láthatóvá tett jelszómező szövegmező, és a
   Chrome a munkamenet-fájlba nyíltan kiírta (MÉRVE; a rejtett jelszómezőt nem). A jelszókezelőt
   ez nem zavarja: a Chrome 2014 óta szándékosan figyelmen kívül hagyja a jelszómezőkön.

   A MEZŐRE: `autocomplete="off"` + `autocorrect="off"`. Androidon a Chrome a billentyűzetnek is
   jelez: a mező SAJÁT `autocomplete=off`-ja azt kéri, hogy ne javasoljon szavakat
   (TYPE_TEXT_FLAG_NO_SUGGESTIONS), az `autocorrect=off` pedig azt, hogy ne javítson
   automatikusan. A form attribútumát ehhez nem nézi (Chromium-forrás:
   InputMethodController::TextInputFlags és ImeUtils), ezért kell mindkettő. (A user döntése,
   2026-10-23: „Ne legyenek javaslatok.") Azt viszont lapból nem lehet megtiltani, hogy a
   billentyűzet a beírt szavakat megtanulja.

   A helyesírás-ellenőrzés, a fordítás és az írássegéd tiltása nem itt van, hanem az egész
   appra, az index.html <html> elemén: azok az attribútumok öröklődnek, ezek nem. */

export const PRIVATE_FORM = {autoComplete: "off"} as const;

export const PRIVATE_FIELD = {autoComplete: "off", autoCorrect: "off"} as const;
