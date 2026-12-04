import {createRequire} from "node:module";
import * as v from "valibot";
import {afterEach, beforeEach, describe, expect, it} from "vitest";
import {base64ToBytes, bytesToBase64} from "../../e2ee/base64";
import {deriveKek, generateSalt, wrapMasterKey} from "../../e2ee/masterKey";
import {clearMasterKey, unlock} from "../../masterKeySession";
import {quoteContentSchema} from "../../types/api";
import {decryptQuote, encryptQuote} from "./quoteContent";

/* LOOPBACK KÖR-MÉRÉS a VALÓDI titkosítással - a terv záró lépése (E2EE.md 10.). A
   read.test.tsx és a save.test.tsx MOCKOLJA a
   quoteContentet (hogy a szerkesztő-/lista-tesztet ne terhelje a kriptó); ITT viszont
   a VALÓDI encryptQuote/decryptQuote fut, a valódi e2ee/content + aead réteggel. Ez
   bizonyítja a teljes kört: a szerkesztő borítéka a szerverre kerülne, onnan
   visszaolvasva a kliens PONTOSAN ugyanazt a tartalmat fejti vissza.

   A MESTERKULCSOT A VALÓDI FELOLDÁS állítja be (masterKeySession `unlock`): a teszt egy ISMERT
   kulcsot csomagol be, és azt oldja fel - így a session is valódi, a kulcs mégis rögzített (az
   arany boríték a saját, befagyasztott kulcsával fejtődik). Az Argon2id paraméterei
   minimálisak: a mérés tárgya a tartalom-titkosítás köre, nem a kulcs-származtatás (azt a
   masterKeySession/masterKey tesztjei fedik). */
const MASTER_KEY = new Uint8Array(32).map((_, index) => (index * 7 + 3) % 256);
const TEST_KDF = {memorySize: 256, iterations: 1, parallelism: 1};

async function unlockWith(masterKey: Uint8Array): Promise<void> {
    const salt = generateSalt();
    const kek = await deriveKek("teszt", salt, TEST_KDF);
    await unlock("teszt", {wrappedMk: wrapMasterKey(kek, masterKey), kdfSalt: bytesToBase64(salt),
        kdf: {algorithm: "argon2id", ...TEST_KDF}});
}

beforeEach(() => unlockWith(MASTER_KEY));
afterEach(() => { clearMasterKey(); });

const ID = "507f1f77bcf86cd799439011";
/* Szándékosan „nehéz" tartalom: félkövér-marker, sortörés, ékezet, nem-alap betűméret. */
const CONTENT = {
    quote: "Az **élet** szép.\nÚj sorban is.", author: "Márai Sándor", fontSize: 170,
    createdAt: "2026-01-01T12:34:56.000Z",
};

describe("quoteContent - loopback kör-mérés (valódi titkosítással)", () => {
    it("titkosít → (tárolt boríték) → visszafejt: UGYANAZ a tartalom", () => {
        const ciphertext = encryptQuote(ID, CONTENT);
        expect(decryptQuote(ID, ciphertext)).toEqual(CONTENT);
    });

    it("a névtelen (szerző nélküli) idézet is körbejár", () => {
        const anonymous = {quote: "Névtelen bölcsesség.", fontSize: 155,
            createdAt: "2026-02-02T00:00:00.000Z"};
        const ciphertext = encryptQuote(ID, anonymous);
        expect(decryptQuote(ID, ciphertext)).toEqual(anonymous);
    });

    it("a boríték NEM tartalmazza olvashatóan a tartalmat", () => {
        const ciphertext = encryptQuote(ID, CONTENT);
        // A titkos rész base64-je visszafejtve (bájtok) sem tartalmazza a nyílt szöveget.
        const secret = atob(ciphertext.split(".")[2] ?? "");
        expect(secret).not.toContain("Márai");
        expect(secret).not.toContain("élet");
    });

    it("MÁSIK elem (_id) alá téve a visszafejtés DOB (helyhez-kötés, AAD)", () => {
        /* Az ellenséges szerver nem teheti egy elem borítékát egy MÁSIK elem helyére:
           az AAD (section|_id) nem egyezik, a GCM-címke bukik (l. content.ts). */
        const ciphertext = encryptQuote(ID, CONTENT);
        expect(() => decryptQuote("507f1f77bcf86cd799439012", ciphertext)).toThrow();
    });

    it("ARANY BORÍTÉK: a szerveren már tárolt alakot ma is visszafejti", async () => {
        /* A fenti kör-tesztek csak azt bizonyítják, hogy a kód ÖNMAGÁVAL egyezik: ha valaki az
           AAD-címkét (quoteSection.ts), a boríték alakját vagy a tartalom mezőneveit átírná, a
           titkosítás és a visszafejtés EGYÜTT változna, és minden kör zöld maradna - a szerveren
           lévő idézetek viszont olvashatatlanná válnának. Ez ellen egy BEFAGYASZTOTT boríték véd:
           a valódi frontend-kóddal gyártották (2026-09-22), és a mentés-visszafejtő tesztjei is
           ezt fejtik (backend/src/test/goldenVector.fixture.js) - tehát a két oldal ugyanarra a
           bájtsorra van kötve, nem két, csendben elcsúszó másolatra.

           HA EZ BUKIK, NE GYÁRTSD ÚJRA a vektort: a bukás azt jelenti, hogy a mai kód a már
           tárolt borítékokat nem tudja olvasni. A javítás vagy a változtatás visszavonása, vagy
           egy kimondott formátum-váltás a régi alak olvasásával (migráció) - nem a minta cseréje.

           A betöltés `require` (a fixtúra CommonJS, a backend csomagjában él), a tartalma pedig
           kívülről jön: séma szűkíti, nem hit (CLAUDE.md). */
        const golden = v.parse(v.object({
            mkBase64: v.string(), id: v.string(), ciphertext: v.string(), content: quoteContentSchema,
        }), createRequire(import.meta.url)("../../../../backend/src/test/goldenVector.fixture.js"));
        await unlockWith(base64ToBytes(golden.mkBase64));

        expect(decryptQuote(golden.id, golden.ciphertext)).toEqual(golden.content);
    });

    it("megbuherált boríték visszafejtése DOB (a hívó ebből tud hibakártyát adni)", () => {
        const ciphertext = encryptQuote(ID, CONTENT);
        /* A titkos rész (base64) ELSŐ karakterének billentése egy bájtot megváltoztat
           → a GCM-hitelesítés elhasal. (A base64 UTOLSÓ karaktere padding-biteket is
           hordozhat, aminek a cseréje azonos bájtot adhat - ezért az elejét rontjuk.) */
        const parts = ciphertext.split(".");
        const secret = parts[2] ?? "";
        parts[2] = (secret[0] === "A" ? "B" : "A") + secret.slice(1);
        expect(() => decryptQuote(ID, parts.join("."))).toThrow();
    });
});
