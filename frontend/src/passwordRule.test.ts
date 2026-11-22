import {describe, expect, it} from "vitest";
import {NORMALIZATION_FORM, normalizePassword, PASSWORD_RULE} from "./passwordRule";

/* A KLIENS JELSZÓ-SZABÁLYA. A szabály szövegét és a normalizálási alakot a backend
   frontendContract.test.js-e köti a szerveréhez (a részletes esetek a backend passwordRule.test.js-ében);
   itt azt mérjük, hogy a kliens ugyanígy ÉRTI őket. */
describe("a jelszó alakja a kliensen", () => {
    it("a kétféleképpen begépelt ékezet normalizálva ugyanaz, az ASCII változatlan", () => {
        expect(NORMALIZATION_FORM).toBe("NFKC");
        expect(normalizePassword("Tészt")).toBe(normalizePassword("Tészt"));
        expect(normalizePassword("Teszt1234!")).toBe("Teszt1234!");
    });

    it("elfogadja az írásjeles, ékezetes jelszót, ha van benne kisbetű, nagybetű és szám", () => {
        expect(PASSWORD_RULE.test(normalizePassword("Árvíz-tűrő tükör 1!"))).toBe(true);
        expect(PASSWORD_RULE.test(normalizePassword("árvíz-tűrő tükör 1!"))).toBe(false);
        expect(PASSWORD_RULE.test(normalizePassword("Teszt1234\n"))).toBe(false);
    });
});
