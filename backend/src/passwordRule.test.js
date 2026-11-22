/* A JELSZÓ ALAKJÁNAK TESZTJEI (l. passwordRule.js).

   Két dolog romolhat el némán: a normalizálás (akkor a másképp begépelt ékezet más jelszó volna,
   és a belépés vagy a mentés visszafejtése elbukna egy másik eszközön), és a szabály (akkor a
   regisztráció mást engedne át, mint amit a user eldöntött). A szabály szövegét a
   frontendContract.test.js köti a klienséhez; itt a JELENTÉSÉT mérjük. */
const test = require("node:test");
const assert = require("node:assert");
const {NORMALIZATION_FORM, normalizePassword, PASSWORD_RULE} = require("./passwordRule");

test("a kétféleképpen begépelt ékezet normalizálva ugyanaz", () => {
    const decomposed = "Tészt", composed = "Tészt";
    assert.notStrictEqual(decomposed, composed, "kontroll: a két bevitel tényleg más kódpont-sor");
    assert.strictEqual(normalizePassword(decomposed), normalizePassword(composed));
});

test("a kompatibilitási változatok a közönséges alakjukra jönnek (NFKC)", () => {
    assert.strictEqual(NORMALIZATION_FORM, "NFKC");
    assert.strictEqual(normalizePassword("Ａｂ１"), "Ab1", "a teljes szélességű betű és szám");
    assert.strictEqual(normalizePassword("ﬁx"), "fix", "a ligatúra");
});

test("az ASCII változatlanul megy át - a korábban megadott jelszó nem változik", () => {
    /* A teljes nyomtatható ASCII-t mérjük: ha a normalizálás bármelyiket átírná, egy korábban
       megadott jelszó csendben megváltozna. */
    const printable = Array.from({length: 0x7e - 0x20 + 1}, (_, i) => String.fromCharCode(0x20 + i)).join("");
    assert.strictEqual(normalizePassword(printable), printable);
});

test("a szabály elfogadja az írásjelet, a szóközt, az ékezetes és a más írású betűt", () => {
    for (const password of ["Teszt1234", "Árvíz-tűrő tükör 1!", "Correct horse battery 9", "Пароль2024",
        "Kémény#seprő@7"])
        assert.ok(PASSWORD_RULE.test(normalizePassword(password)), `el kellett volna fogadnia: ${password}`);
});

test("a szabály: kisbetű, nagybetű és számjegy továbbra is kötelező", () => {
    for (const [password, missing] of [["árvíztűrő tükör 1!", "nagybetű"], ["ÁRVÍZTŰRŐ TÜKÖR 1!", "kisbetű"],
        ["Árvíztűrő tükör!", "számjegy"]])
        assert.ok(!PASSWORD_RULE.test(normalizePassword(password)), `hiányzik a(z) ${missing}: ${password}`);
});

test("a szabály elutasítja a vezérlőkaraktert, a hibás UTF-16-ot és a sor-elválasztót", () => {
    for (const [password, what] of [["Teszt1234\n", "sortörés"], ["Teszt\t1234", "tabulátor"],
        ["Teszt1234\u0000", "NUL"], ["Teszt1234\ud800", "páratlan helyettesítő"],
        ["Teszt 1234", "sor-elválasztó"], ["Teszt 1234", "bekezdés-elválasztó"]])
        assert.ok(!PASSWORD_RULE.test(password), `el kellett volna utasítania (${what})`);
});

test("a hossz kódpontban értendő: egy emoji egy karakter", () => {
    /* A `u` jelző nélkül egy emoji (két UTF-16 egység) kettőnek számítana, és egy 7 karakteres
       jelszó is átjutna. */
    assert.ok(!PASSWORD_RULE.test("Ab1\u{1f600}\u{1f600}\u{1f600}\u{1f600}"), "7 kódpont: kevés");
    assert.ok(PASSWORD_RULE.test("Ab1\u{1f600}\u{1f600}\u{1f600}\u{1f600}\u{1f600}"), "8 kódpont: elég");
});
