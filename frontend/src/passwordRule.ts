/* A JELSZÓ ALAKJA - a normalizálás és a regisztrációs szabály, a kliens oldalán.

   A backend párja a backend/src/passwordRule.js; ott áll a részletes indoklás (miért kell
   normalizálni, miért NFKC, mit enged a szabály). A két csomag szándékosan nem oszt kódot, ezért a
   kettőt a backend/src/frontendContract.test.js köti össze: a szabály forrása és jelzői, és a
   normalizálási alak betűre egyezzen. Itt a szabály az azonnali visszajelzés (a gomb engedélyezése);
   a normalizálás viszont KÖTELEZŐ: a jelszót a szerver ezen az alakon hash-eli, a mesterkulcs pedig
   ugyanebből az alakból származik (e2ee/masterKey.ts deriveKek). */
export const NORMALIZATION_FORM = "NFKC";

/** A jelszó egységes alakja - a küldés és a kulcsszármaztatás ezt kapja. */
export const normalizePassword = (password: string): string => password.normalize(NORMALIZATION_FORM);

export const PASSWORD_RULE = /^(?=.*\p{Ll})(?=.*\p{Lu})(?=.*\p{Nd})[^\p{Cc}\p{Cs}\p{Zl}\p{Zp}]{8,}$/u;
