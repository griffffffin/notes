import {act, fireEvent, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {afterEach, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import {renderRoutes} from "../../test/renderRoutes";
import {axiosResponse} from "../../test/axiosResponse";
import {requireElement} from "../../test/dom";
import type {AxiosResponse} from "axios";
import type {QuoteForEdit} from "../../types/api";
import {at} from "../../test/at";
import {flushPendingSaves} from "../../pendingSave";
import {giveDraftKey, readStoredDraft} from "../../test/draftKey";
import {clearDraftKey} from "../../draftCrypto";
import {saveDraft} from "../../drafts";
import {markDraftKeyUnavailable} from "../../draftKeySession";
import {expectPrivateEditor} from "../../test/privateFields";

/* A lekérés törzséből az azonosítót VALÓDI vizsgálattal olvassuk ki (a kém felől
   `unknown`); egy `as` csak állítaná, hogy ott a mező. */
const idOf = (data: unknown): string => {
    if (typeof data === "object" && data !== null && "id" in data && typeof data.id === "string") return data.id;
    throw new Error(`a lekérés törzsében nincs id: ${JSON.stringify(data)}`);
};

/* Csak a SZERVERHÍVÁST cseréljük ki; a téma, a route-tábla és a szerkesztő maga
   valódi (a /quotes/create ↔ /quotes/update viselkedés épp a route-táblán múlik).
   A route-fa renderelésének kerete a közös test/renderRoutes segédben van. */

/* A /quotes/edit válasza a VÉGPONTOK KÖZÖTTI TITKOSÍTÁS (E2EE) után: CSAK a titkosított
   BORÍTÉK (`ciphertext`) - a sorszám nem jön (a léptető pozíciója a rendezett
   azonosító-listából származik, l. QUOTE_IDS). A tartalmi mezőket (szöveg, szerző,
   betűméret, createdAt) a szerkesztő fejti vissza a mesterkulccsal; itt a quoteContent
   modult MOCKOLJUK (lentebb), hogy a boríték egyszerűen a tartalom JSON-ja legyen - így a
   szerkesztő-tesztet nem terheli a valódi kriptó (a kör-mérés az e2ee/content.test.ts-ben).

   A `QUOTE_CONTENT` a DEKÓDOLT blob (amit a boríték rejt); az `editResponse` ebből
   gyártja a /quotes/edit válaszát (QuoteForEdit alak), a `decodeCiphertext` pedig a
   create/update payload borítékát fejti vissza az állításokhoz. */
const QUOTE_CONTENT = {quote: "Az élet szép.", author: "Valaki", fontSize: 155,
    createdAt: "2026-01-01T00:00:00.000Z"};

const editResponse = (content: Partial<typeof QUOTE_CONTENT> = {}): QuoteForEdit =>
    ({ciphertext: JSON.stringify({...QUOTE_CONTENT, ...content})});

/* A RENDEZETT AZONOSÍTÓ-LISTA (/quotes/order): három idézet, a szerkesztett q-1 az ELSŐ
   helyen - a piszkozat-tesztek pillanatképei ezért mondanak `order: 1`-et (a látható
   pozíció). */
const QUOTE_IDS = ["q-1", "q-2", "q-3"];

/* A törzs borítékának visszafejtése - VALÓDI vizsgálattal (a kém felől `unknown`).
   A mock encryptQuote a tartalom JSON-ját teszi a ciphertextbe, ezt parse-oljuk vissza. */
const decodeCiphertext = (data: unknown): Partial<typeof QUOTE_CONTENT> => {
    if (typeof data === "object" && data !== null && "ciphertext" in data && typeof data.ciphertext === "string")
        return JSON.parse(data.ciphertext);
    throw new Error(`a lekérés törzsében nincs ciphertext: ${JSON.stringify(data)}`);
};

/* A tartalom-titkosítás mockja: a boríték a tartalom JSON-ja (encrypt), a visszafejtés
   pedig visszaparse-olja (decrypt). Hibás JSON-nál a decrypt DOB - mint a valódi. */
vi.mock(import("./quoteContent"), () => ({
    encryptQuote: (_id: string, content: unknown) => JSON.stringify(content),
    decryptQuote: (_id: string, ciphertext: string) => JSON.parse(ciphertext),
}));

/* Állandó handleAxios: a komponens effektjei az azonosságára függnek, egy
   rendernként újragyártott függvény végtelen újratöltő ciklust okozna. */
const {auth, handleAxios} = await vi.hoisted(async () => {
    const {mockAuth} = await import("../../test/mockAuth");
    return mockAuth({isLoggedIn: true});
});
vi.mock(import("../../contexts/auth-context"), () => ({useAuth: () => auth}));

// A jsdom nem ad valódi canvas-t; a validáció fieldAnchor-ja measureText-et hív.
beforeAll(() => {
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
        value: () => ({font: "", measureText: () => ({width: 10})}),
        configurable: true,
    });
});

beforeEach(() => {
    window.history.pushState({}, "", "/");
    /* A piszkozat CSAK titkosítva íródik ki, tehát kulcs nélkül meg sem születne
       (drafts.ts). Élesben a bejelentkezés szerzi meg; itt a mockolt auth miatt
       kézzel adjuk oda - l. test/draftKey.ts. */
    giveDraftKey();
    handleAxios.mockReset();
    handleAxios.mockImplementation((url, data, then) => {
        if (url === "/quotes/edit") then(axiosResponse(editResponse()));
        else if (url === "/quotes/order") then(axiosResponse(QUOTE_IDS));
        /* A mentés utáni leaveEditor a /quotes listát tölti - az tömböt vár. (A
           korábbi szerző-javaslat /quotes/authors az E2EE-vel megszűnt.) */
        else if (url === "/quotes") then(axiosResponse([]));
        /* Ami marad, az az ÍRÁS-műveletek (create/update/delete) válasza: azokból
           a kód csak a státuszt nézi, törzset nem olvas - ezért marad a `{}`. */
        else then(axiosResponse({}));
        return Promise.resolve();
    });
});

afterEach(() => {
    document.cookie = "backgroundColor=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

const quoteField = () => screen.getByPlaceholderText("Idézet szövege");

/* A SORSZÁM-léptető gombja. Az idézet-szerkesztőben KÉT léptető van (sorszám és
   betűméret), ugyanazokkal az ikonokkal - ezért a gombot a sorszám-kijelző saját
   konténeréből vesszük, nem az első találatot a lapról. */
const orderStepperButton = (direction: "plus" | "dash"): SVGSVGElement => {
    const container = requireElement('[data-tooltip-id="order-tooltip"]', HTMLElement).parentElement;
    const button = container?.querySelector(`.bi-${direction}-circle`);
    if (!(button instanceof SVGSVGElement)) throw new Error(`nincs ${direction} gomb a sorszám-léptetőn`);
    return button;
};

describe("QuoteSave - create", () => {
    it("idézet mentése a /quotes/create-et hívja a szöveggel, szerzővel, alap hellyel és betűmérettel", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        await userEvent.type(quoteField(), "Új idézet");
        await userEvent.type(screen.getByPlaceholderText("Szerző"), "Én");
        handleAxios.mockClear();
        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        // A léptető alapból 1 (a lista eleje), pontosan a to-do mintájára - az új
        // idézet az első elé kerül, hacsak a felhasználó nem lépteti lejjebb. A fontSize
        // alapból 155 (a Szerző-mező mérete), a "Betűméret"-stepperrel állítható.
        await waitFor(() => {
            const call = handleAxios.mock.calls.find((c) => c[0] === "/quotes/create");
            /* A nyílt mezők (id, a kért hely) a payloadon; a tartalom a titkosított
               borítékban. Sorszámot a kliens nem küld - azt a szerver számolja. */
            expect(call?.[1]).toMatchObject({after: null, before: "q-1"});
            expect(call?.[1]).not.toHaveProperty("order");
            expect(decodeCiphertext(call?.[1])).toMatchObject({quote: "Új idézet", author: "Én", fontSize: 155});
        });
    });

    it("üres idézet + kitöltött szerző: a mentés megáll (a szerző kötelező NEM, az idézet igen)", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        await userEvent.type(screen.getByPlaceholderText("Szerző"), "Én");
        handleAxios.mockClear();
        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        // A hiányzó idézet miatt nem megy ki create-kérés, és a szerkesztőben
        // maradunk. A gomb ilyenkor tiltott is (l. a fenti tesztet), de itt a
        // VÉGEREDMÉNYT állítjuk: szerzővel se lehessen idézet nélkül menteni.
        expect(handleAxios.mock.calls.map((c) => c[0])).not.toContain("/quotes/create");
        expect(window.location.pathname).toMatch(/^\/quotes\/create\/[0-9a-f]{24}$/);
    });

    it("Ctrl+B a kijelölt szöveget félkövérré teszi, ismételt nyomásra vissza (toggle, nem halmoz)", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        // A mező textarea: a kijelölés-API (setSelectionRange, selectionStart)
        // csak azon létezik, a getBy* viszont HTMLElementet ad.
        const field = requireElement("#quoteField", HTMLTextAreaElement);

        await userEvent.type(field, "szép");
        field.setSelectionRange(0, 4);          // a teljes "szép" kijelölése
        await userEvent.keyboard("{Control>}b{/Control}");
        await waitFor(() => expect(field).toHaveValue("**szép**"));

        // A kijelölés a "szép"-en maradt (a ** kívül) - újabb Ctrl+B leveszi.
        await userEvent.keyboard("{Control>}b{/Control}");
        await waitFor(() => expect(field).toHaveValue("szép"));
    });

    /* A Mentés gomb a to-do mintájára addig TILTOTT, amíg a kötelező mező (az
       idézet szövege) üres - a szerző opcionális, az nem oldja fel. Az üres
       űrlapról tehát nem a Mentés visz ki (mint a to-dónál sem), hanem a logó
       vagy a Vissza gomb. */
    it("üres idézetnél a Mentés TILTOTT, a szerző beírása nem oldja fel", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        expect(screen.getByRole("button", {name: "Mentés"})).toBeDisabled();
        await userEvent.type(screen.getByPlaceholderText("Szerző"), "Én");
        expect(screen.getByRole("button", {name: "Mentés"})).toBeDisabled();
    });

    it("az idézet beírása FELOLDJA a Mentés gombot, kiürítése újra tiltja", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        await userEvent.type(quoteField(), "Új idézet");
        expect(screen.getByRole("button", {name: "Mentés"})).toBeEnabled();

        // Csak szóköz = üres (a trim dönt), tehát megint tiltott.
        await userEvent.clear(quoteField());
        await userEvent.type(quoteField(), "   ");
        expect(screen.getByRole("button", {name: "Mentés"})).toBeDisabled();
    });
});

describe("QuoteSave - update", () => {
    it("betölti a szerkesztendő idézetet a /quotes/edit-ről", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        expect(screen.getByPlaceholderText("Szerző")).toHaveValue("Valaki");
    });

    it("update: a mező fókuszált, és a kurzor a szöveg VÉGÉN áll", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        // A mező textarea: a kijelölés-API (setSelectionRange, selectionStart)
        // csak azon létezik, a getBy* viszont HTMLElementet ad.
        const field = requireElement("#quoteField", HTMLTextAreaElement);
        await waitFor(() => expect(field).toHaveValue("Az élet szép."));

        const end = "Az élet szép.".length;
        await waitFor(() => {
            expect(document.activeElement).toBe(field);
            expect(field.selectionStart).toBe(end);
            expect(field.selectionEnd).toBe(end);
        });
    });

    it("10 perc tétlenség után autosave: menti a módosítást és a listára navigál", async () => {
        vi.useFakeTimers();
        try {
            window.history.pushState({}, "", "/quotes/update/q-1");
            renderRoutes();
            // A betöltés (handleAxios → setState) lefuttatása a hamis órán.
            await act(async () => { await vi.advanceTimersByTimeAsync(0); });
            const field = requireElement("#quoteField", HTMLTextAreaElement);
            // Módosítás → dirty ÉS érvényes.
            fireEvent.change(field, {target: {value: "Az élet szép. Módosítva."}});
            handleAxios.mockClear();

            // 10 perc tétlenség (közben SEMMI aktivitás) → az autosave elsül.
            await act(async () => { await vi.advanceTimersByTimeAsync(10 * 60 * 1000); });

            const call = handleAxios.mock.calls.find((c) => c[0] === "/quotes/update");
            expect(call?.[1]).toMatchObject({id: "q-1"});
            // Siker után a listára navigál (kilép a szerkesztőből).
            expect(window.location.pathname).toBe("/quotes");
        } finally {
            vi.useRealTimers();
        }
    });

    it("aktivitás újraindítja az autosave-órát (nem ment idő előtt)", async () => {
        vi.useFakeTimers();
        try {
            window.history.pushState({}, "", "/quotes/update/q-1");
            renderRoutes();
            await act(async () => { await vi.advanceTimersByTimeAsync(0); });
            fireEvent.change(requireElement("#quoteField", HTMLTextAreaElement), {target: {value: "Módosítva."}});
            handleAxios.mockClear();

            // 9 perc tétlenség, egy billentyű, majd újabb 9 perc - összesen 18 perc, de
            // tétlenül csak 9 → NEM autosave-el, és bent maradunk a szerkesztőben.
            await act(async () => { await vi.advanceTimersByTimeAsync(9 * 60 * 1000); });
            await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown")); });
            await act(async () => { await vi.advanceTimersByTimeAsync(9 * 60 * 1000); });

            expect(handleAxios.mock.calls.some((c) => c[0] === "/quotes/update")).toBe(false);
            expect(window.location.pathname).toBe("/quotes/update/q-1");
        } finally {
            vi.useRealTimers();
        }
    });

    it("módosítás után a /quotes/update-et hívja az id-val", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));

        await userEvent.type(quoteField(), " Tényleg.");
        handleAxios.mockClear();
        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        await waitFor(() => {
            const call = handleAxios.mock.calls.find((c) => c[0] === "/quotes/update");
            expect(call?.[1]).toMatchObject({id: "q-1"});
        });
    });

    it("változatlan tartalommal a Mentés NEM ment (nincs /quotes/update)", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));

        handleAxios.mockClear();
        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        expect(handleAxios.mock.calls.map((c) => c[0])).not.toContain("/quotes/update");
    });
});

/* A BETÖLTÉS HIBAÁGA - a SZERVER VÁLASZA dönt, nem a hiba puszta ténye.

   A to-do szerkesztőjének AZONOS blokkja (Todos/save.test.tsx) a részletes
   indoklás helye; itt azért áll meg a saját párja, mert a két szerkesztő
   viselkedése nem csúszhat szét némán. A backend szabálya is azonos: a
   readForEdit.js 403-at ad a nem létező ÉS az idegen idézetre egyaránt, 500-at a
   saját hibájára - a hálózati hibának pedig egyáltalán nincs státusza.

   A tétel: a kinavigálás azt ÁLLÍTJA, hogy nincs mit szerkeszteni. Ezt csak a
   403-ból tudjuk; minden másra maradunk és újrapróbálást kínálunk. */
describe("QuoteSave - az idézet betöltése elbukik", () => {
    const failQuoteLoad = (error: unknown) =>
        handleAxios.mockImplementation((url, data, then, catchError) => {
            if (url === "/quotes/edit") catchError(error);
            else if (url === "/quotes/order") then(axiosResponse(QUOTE_IDS));
            else if (url === "/quotes") then(axiosResponse([]));
            else then(axiosResponse({}));
            return Promise.resolve();
        });

    it("hálózati hibánál a szerkesztőben maradunk, újrapróbálási lehetőséggel", async () => {
        failQuoteLoad({message: "timeout of 15000ms exceeded"});
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        expect(await screen.findByText(/Hiba az oldal betöltése közben/)).toBeVisible();
        expect(screen.getByRole("button", {name: "Adatok ismételt lekérése"})).toBeVisible();
        // NEM navigáltunk el: a szerkesztő címén állunk.
        expect(window.location.pathname).toBe("/quotes/update/q-1");
        // A karika sem pörög tovább (ez volt a kinavigálás eredeti indoka).
        expect(document.querySelector(".spinner-border")).not.toBeInTheDocument();
    });

    it("500-nál is maradunk: a szerver akadt meg, nem az idézet tűnt el", async () => {
        failQuoteLoad({response: {status: 500}});
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        expect(await screen.findByText(/Hiba az oldal betöltése közben/)).toBeVisible();
        expect(window.location.pathname).toBe("/quotes/update/q-1");
    });

    it("403-nál a listára visz: az idézet tényleg nem érhető el", async () => {
        failQuoteLoad({response: {status: 403}});
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        await waitFor(() => expect(window.location.pathname).toBe("/quotes"));
        expect(screen.queryByText(/Hiba az oldal betöltése közben/)).not.toBeInTheDocument();
    });

    it("az ÚJRA gomb megismétli a lekérést, és megnyílik a szerkesztő", async () => {
        let shouldFail = true;
        handleAxios.mockImplementation((url, data, then, catchError) => {
            if (url === "/quotes/edit" && shouldFail) catchError(new Error("Network Error"));
            else if (url === "/quotes/edit") then(axiosResponse(editResponse()));
            else if (url === "/quotes/order") then(axiosResponse(QUOTE_IDS));
            else if (url === "/quotes") then(axiosResponse([]));
            else then(axiosResponse({}));
            return Promise.resolve();
        });
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        expect(await screen.findByText(/Hiba az oldal betöltése közben/)).toBeVisible();

        shouldFail = false;
        await userEvent.click(screen.getByRole("button", {name: "Adatok ismételt lekérése"}));

        /* EGY waitFor, KÉT állítással: ÁTMENET van, és két külön pillanatban
           kérdezve a második elkaphatja a félidőt (l. Quotes/read.test.tsx). */
        await waitFor(() => {
            expect(quoteField()).toHaveValue("Az élet szép.");
            expect(screen.queryByText(/Hiba az oldal betöltése közben/)).not.toBeInTheDocument();
        });
    });
});

/* A szerkesztő ELHAGYÁSA (logóra kattintás, Vissza gomb, bármely navigáció) a
   szerkesztő leválását (unmount) jelenti - ilyenkor ugyanaz a mentés fusson le, mint
   a Mentés/Escape-nél, csak navigáció nélkül. A leválást a teszt az unmount()-tal
   modellezi. A legfontosabb a NEGATÍV eset: a Mentés utáni leválás ne mentsen újra
   (create-nél nehogy DUPLÁN hozzon létre). */
describe("QuoteSave - mentés leváláskor (logó/Vissza/navigáció)", () => {
    it("módosított idézet a szerkesztő leválásakor (unmount) mentődik", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));

        await userEvent.type(quoteField(), " Tényleg.");
        handleAxios.mockClear();
        view.unmount();

        const call = handleAxios.mock.calls.find((c) => c[0] === "/quotes/update");
        expect(call?.[1]).toMatchObject({id: "q-1"});
        expect(decodeCiphertext(call?.[1])).toMatchObject({quote: "Az élet szép. Tényleg."});
    });

    it("érintetlen szerkesztő leválása NEM ment", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));

        handleAxios.mockClear();
        view.unmount();

        expect(handleAxios.mock.calls.map((c) => c[0])).not.toContain("/quotes/update");
    });

    it("Mentés után a leválás NEM ment újra (nincs dupla create)", async () => {
        window.history.pushState({}, "", "/quotes/create");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        await userEvent.type(quoteField(), "Új idézet");
        handleAxios.mockClear();
        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));
        // A Mentés ment (create), majd a /quotes-ra navigál - a szerkesztő leválik.
        await waitFor(() => expect(handleAxios.mock.calls.some((c) => c[0] === "/quotes/create")).toBe(true));
        view.unmount();

        const creates = handleAxios.mock.calls.filter((c) => c[0] === "/quotes/create");
        expect(creates).toHaveLength(1);
    });
});

/* A VISSZA GOMB (böngésző POP) a useBlocker-en át pontosan úgy viselkedik, mint a
   Mentés/logó: van mentenivaló → ellenőriz; érvényesnél MENT, majd folytatja a
   visszalépést (proceed); érvénytelennél a helyén marad (reset). A böngésző Vissza
   gombját a teszt a window.history.back()-kal modellezi (a data router popstate-re
   ugyanazt az utat futtatja). */
describe("QuoteSave - Vissza gomb (böngésző POP) a blockeren át", () => {
    it("érvényes módosítást MENT, majd visszaenged az előző oldalra", async () => {
        // Előzmény: a lista, majd a szerkesztő - így van hová visszalépni.
        window.history.pushState({}, "", "/quotes");
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));

        await userEvent.type(quoteField(), " Tényleg.");
        handleAxios.mockClear();
        window.history.back();

        // A blocker elkapja a POP-ot, ment, majd folytatja a visszalépést a listára.
        await waitFor(() => expect(handleAxios.mock.calls.some((c) => c[0] === "/quotes/update")).toBe(true));
        await waitFor(() => expect(window.location.pathname).toBe("/quotes"));
    });

    it("érvénytelen (üres) idézettel NEM enged vissza, és nem ment", async () => {
        window.history.pushState({}, "", "/quotes");
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        // Csak a szerzőt írjuk be, az idézet üres → érvénytelen.
        await userEvent.type(screen.getByPlaceholderText("Szerző"), "Én");
        handleAxios.mockClear();
        window.history.back();

        // A blocker blokkol, érvénytelen → visszaállít (reset): a szerkesztőben maradunk.
        await waitFor(() => expect(window.location.pathname).toMatch(/^\/quotes\/create\/[0-9a-f]{24}$/));
        expect(handleAxios.mock.calls.map((c) => c[0])).not.toContain("/quotes/create");
    });
});

/* A LOGÓRA (és minden szerkesztőn kívüli linkre) kattintás a Mentés-sel AZONOS
   ellenőrzés+mentést fut: érvénytelennél MARAD a szerkesztőben (nem enged a listára),
   érvényesnél MENT, majd a mentés BEFEJEZŐDÉSE UTÁN navigál (friss lista). A logó
   felirata az aktuális szekció ("Quotes"). */
describe("QuoteSave - logóra kattintás a szerkesztőben (ellenőrzés + mentés)", () => {
    it("ÉRVÉNYTELEN idézettel a logó NEM enged a listára, és nem ment", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        // Csak a szerzőt írjuk be, az idézet üres → érvénytelen.
        await userEvent.type(screen.getByPlaceholderText("Szerző"), "Én");
        handleAxios.mockClear();
        await userEvent.click(screen.getByText("Quotes"));

        expect(handleAxios.mock.calls.map((c) => c[0])).not.toContain("/quotes/create");
        expect(window.location.pathname).toMatch(/^\/quotes\/create\/[0-9a-f]{24}$/);
    });

    it("ÉRVÉNYES idézetet a logó MENT, majd a listára visz", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        await userEvent.type(quoteField(), "Új idézet");
        handleAxios.mockClear();
        await userEvent.click(screen.getByText("Quotes"));

        await waitFor(() => expect(handleAxios.mock.calls.some((c) => c[0] === "/quotes/create")).toBe(true));
        await waitFor(() => expect(window.location.pathname).toBe("/quotes"));
    });
});

/* VERSENYHELYZET a betöltő effektben - a save.tsx `active` zászlójának őre, a to-do
   szerkesztőjének tesztjével azonos felállásban (Todos/save.test.tsx). A
   /quotes/update/:id route-on a szerkesztő NEM mountol újra, ha csak az :id
   változik (a route key="quote-update" mindkét címen ugyanaz), tehát az effekt fut
   le megint. A két betöltés válasza fordított sorrendben is visszaérhet, és a
   LEJÁRT kérés callbackje felülírhatná a friss mezőket ÉS a `loaded` pillanatképet
   is - az utóbbi a súlyosabb: a "változott-e?" ellenőrzés attól kezdve a MÁSIK
   idézethez hasonlítana. Néma hiba: semmi nem dob, a szerkesztő kitöltve áll, csak
   nem azzal, amit megnyitottunk.

   Amit ez a három teszt rögzít: a betöltés sikeres és hibás ága, és az azonosító-
   lista visszahívásáé. (A lista régi elődjének, a /last/order-nek nem volt tesztje: a
   két válasza ugyanabból a listahosszból jött. A lista viszont a mentéskori
   szomszédokat is adja - a lejárt felülírása ma már valódi kárt okozhatna.) */
describe("QuoteSave - versenyhelyzet a betöltésben", () => {
    /* A /quotes/edit hívások callbackjeit összegyűjti ahelyett, hogy válaszolna; a
       többi végpont marad automatikus, különben a szerkesztő a betöltőn ragadna. */
    const capturePendingLoads = () => {
        /* A típus kimondja, mit tart a tömb: a kért azonosítót és azt a
           visszahívást, ami MAJD a szerkesztendő idézetet kapja. */
        const pending: {id: string; then: (response: AxiosResponse<QuoteForEdit>) => void}[] = [];
        handleAxios.mockImplementation((url, data, then) => {
            if (url === "/quotes/edit") pending.push({id: idOf(data), then});
            else if (url === "/quotes/order") then(axiosResponse(QUOTE_IDS));
            else if (url === "/quotes") then(axiosResponse([]));
            else then(axiosResponse({}));
            return Promise.resolve();
        });
        return pending;
    };

    /* Két szerkesztő-cím egymás után az előzményben, majd a böngésző Vissza gombja
       (a data router popstate-re navigál): a q-2 kérése MÁR FUT, amikor a q-1 kérése
       elindul. A visszalépést nem akasztja meg a blocker, mert betöltetlen szerkesztő
       (loaded === null) nem "piszkos". */
    const openTwoEditorsAndGoBack = async () => {
        const pending = capturePendingLoads();
        window.history.pushState({}, "", "/quotes/update/q-1");
        window.history.pushState({}, "", "/quotes/update/q-2");
        renderRoutes();
        await waitFor(() => expect(pending).toHaveLength(1));

        window.history.back();
        await waitFor(() => expect(pending).toHaveLength(2));
        // A sorrend a teszt előfeltétele: előbb a lejárt q-2, utána a friss q-1.
        expect(pending.map((call) => call.id)).toEqual(["q-2", "q-1"]);
        return pending;
    };

    it("a lejárt :id KÉSVE érkező válasza nem írja felül a friss idézet mezőit", async () => {
        const pending = await openTwoEditorsAndGoBack();

        // Előbb a FRISS (q-1) válasza érkezik meg, és csak utána a lejárt q-2-é.
        act(() => at(pending, 1).then(axiosResponse(editResponse({quote: "A friss idézet."}))));
        // A lejárt (q-2) válasza más tartalommal - ez NEM írhatja felül a frisset.
        act(() => at(pending, 0).then(axiosResponse(
            editResponse({quote: "A lejárt idézet.", author: "Másvalaki"}))));

        await waitFor(() => expect(quoteField()).toHaveValue("A friss idézet."));
        expect(screen.getByPlaceholderText("Szerző")).toHaveValue("Valaki");
    });

    it("a lejárt :id KÉSVE érkező HIBÁJA nem rángatja ki a szerkesztőből", async () => {
        const pending = await openTwoEditorsAndGoBack();
        // A hiba-ág a NEGYEDIK argumentum (a sikeres a harmadik).
        const staleCall = handleAxios.mock.calls
            .find((call) => call[0] === "/quotes/edit" && idOf(call[1]) === "q-2");
        if (!staleCall) throw new Error("nem indult lekérés a q-2-re");
        const staleError = staleCall[3];

        act(() => at(pending, 1).then(axiosResponse(editResponse({quote: "A friss idézet."}))));
        await waitFor(() => expect(quoteField()).toHaveValue("A friss idézet."));
        /* A lejárt kérés elszáll (idegen vagy közben törölt idézet: 403) - az ő
           hiba-ága a listára navigálna. Ez az az eset, amit a save.tsx komment a
           "leválás" alatt ír le: törlés után dupla, félrevezető navigáció lenne. */
        act(() => staleError({response: {status: 403}}));

        expect(window.location.pathname).toBe("/quotes/update/q-1");
        expect(quoteField()).toHaveValue("A friss idézet.");
    });

    it("a lejárt :id KÉSVE érkező azonosító-listája nem írja felül a frisset", async () => {
        /* A két listát KÜLÖN hosszal küldjük, hogy a felülírás a léptető korlátján
           látsszon (a to-do szerkesztőjének azonos tesztje: Todos/save.test.tsx). */
        const lists: ((response: AxiosResponse<string[]>) => void)[] = [];
        handleAxios.mockImplementation((url, data, then) => {
            if (url === "/quotes/order") lists.push(then);
            else if (url === "/quotes/edit") then(axiosResponse(editResponse()));
            else if (url === "/quotes") then(axiosResponse([]));
            else then(axiosResponse({}));
            return Promise.resolve();
        });
        window.history.pushState({}, "", "/quotes/update/q-1");
        window.history.pushState({}, "", "/quotes/update/q-2");
        renderRoutes();
        await waitFor(() => expect(lists).toHaveLength(1));
        window.history.back();
        await waitFor(() => expect(lists).toHaveLength(2));

        act(() => at(lists, 1)(axiosResponse(["q-1", "q-2", "q-3"])));
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        act(() => at(lists, 0)(axiosResponse(["q-2", "q-1", "a", "b", "c"])));

        const orderValue = () => requireElement('[data-tooltip-id="order-tooltip"]', HTMLElement).textContent;
        expect(orderValue()).toBe("1");
        const plus = orderStepperButton("plus");
        for (let step = 0; step < 4; step++) {
            fireEvent.mouseDown(plus);
            fireEvent.mouseUp(plus);
            await act(async () => { await new Promise((resolve) => setTimeout(resolve, 150)); });
        }
        expect(orderValue()).toBe("3");
    });
});

/* A LÉPTETŐ MINT ÁTHELYEZÉS - a to-do szerkesztőjének azonos blokkja szerint
   (Todos/save.test.tsx): a léptető a LÁTHATÓ POZÍCIÓT mutatja, a mentés a két szomszédot
   küldi, és változatlan pozíciónál helyet sem kér. */
describe("QuoteSave - a léptető helyet kér, nem sorszámot", () => {
    const orderValue = () => requireElement('[data-tooltip-id="order-tooltip"]', HTMLElement).textContent;
    const stepTo = async (direction: "plus" | "dash", target: string) => {
        const button = orderStepperButton(direction);
        while (orderValue() !== target) {
            const before = orderValue();
            fireEvent.mouseDown(button);
            fireEvent.mouseUp(button);
            await waitFor(() => expect(orderValue()).not.toBe(before));
        }
    };
    const sentBody = (url: string) => handleAxios.mock.calls.find((call) => call[0] === url)?.[1];
    const openUpdate = async (id: string) => {
        window.history.pushState({}, "", "/quotes/update/" + id);
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
    };

    it("LÉTREHOZÁS a lista VÉGÉRE (N+1. hely): az utolsó idézet után", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await userEvent.type(await screen.findByPlaceholderText("Idézet szövege"), "Új idézet");
        await stepTo("plus", "4");

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        await waitFor(() => expect(sentBody("/quotes/create")).toMatchObject({after: "q-3", before: null}));
    });

    it("ha a szerkesztett idézet NINCS a rendezett listában, az betöltési hiba - nem „1. hely”", async () => {
        handleAxios.mockImplementation((url, data, then) => {
            if (url === "/quotes/edit") then(axiosResponse(editResponse()));
            else if (url === "/quotes/order") then(axiosResponse(["q-2", "q-3"]));
            else then(axiosResponse({}));
            return Promise.resolve();
        });
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();

        expect(await screen.findByText(/Hiba az oldal betöltése közben/)).toBeVisible();
    });

    it("MÓDOSÍTÁS: a léptető a listabeli HELYET mutatja (q-3 → 3)", async () => {
        await openUpdate("q-3");

        expect(orderValue()).toBe("3");
    });

    it("MÓDOSÍTÁS felfelé, a lista ELEJÉRE: az első idézet elé", async () => {
        await openUpdate("q-3");
        await stepTo("dash", "1");

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        await waitFor(() => expect(sentBody("/quotes/update")).toMatchObject({after: null, before: "q-1"}));
    });

    it("MÓDOSÍTÁS a pozíció változtatása NÉLKÜL: a mentés helyet sem kér", async () => {
        await openUpdate("q-2");
        await userEvent.type(quoteField(), " Tényleg.");

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        await waitFor(() => expect(sentBody("/quotes/update")).toBeDefined());
        expect(sentBody("/quotes/update")).not.toHaveProperty("after");
        expect(sentBody("/quotes/update")).not.toHaveProperty("before");
        expect(sentBody("/quotes/update")).not.toHaveProperty("order");
    });
});

/* A PISZKOZAT - a néma adatvesztés ellen (2026-08-18).

   A leváláskori mentés (kijelentkezés) a legkockázatosabb út: a képernyő épp
   megszűnik, tehát ha a kérés elbukik, NINCS kinek szólni, és a beírt szöveg
   nyomtalanul elvész. Ezért a hibaágon helyi másolat készül (drafts.ts), amit a
   szerkesztő legközelebbi megnyitásakor felajánlunk.

   A tesztek a VALÓDI localStorage-ot használják (a jsdom ad ilyet), és minden
   eset után ürítik - a piszkozat modul-szintű állapotot nem tart, a tároló
   viszont igen. */
describe("QuoteSave - piszkozat sikertelen mentés után", () => {
    const DRAFT_KEY = "notes-draft:quotes:q-1";
    const failSave = () => handleAxios.mockImplementation((url, data, then, catchError) => {
        if (url === "/quotes/update" || url === "/quotes/create") catchError(new Error("Network Error"));
        else if (url === "/quotes/edit") then(axiosResponse(editResponse()));
        else if (url === "/quotes/order") then(axiosResponse(QUOTE_IDS));
        else then(axiosResponse({}));
        return Promise.resolve();
    });

    afterEach(() => localStorage.clear());

    it("a leváláskori mentés bukása után a szöveg PISZKOZATKÉNT megmarad", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        await userEvent.type(quoteField(), " Tényleg.");

        failSave();
        /* A PISZKOZAT CSAK A HÁROM PRÓBA UTÁN születik meg (saveRetry.ts: 1 s,
           majd 3 s várakozás). Az órát ezért előretekerjük - valódi várakozás
           négy másodpercig lassú lenne, és a gép terhelésétől függene. */
        vi.useFakeTimers();
        view.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        vi.useRealTimers();

        /* A TARTALMAT kérdezzük, nem a nyers tárolt értéket: az titkosítva fekszik
           ott (drafts.ts). Hogy a lemezen tényleg olvashatatlan, azt a
           drafts.test.ts vizsgálja - ott az a tárgy, itt az, hogy MI került bele. */
        expect(readStoredDraft(DRAFT_KEY)).toMatchObject({payload: {quote: "Az élet szép. Tényleg."}});
    });

    it("a piszkozat a BASE-t is megőrzi (enélkül nem lehetne ütközést vizsgálni)", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        await userEvent.type(quoteField(), " Tényleg.");

        failSave();
        vi.useFakeTimers();
        view.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        vi.useRealTimers();

        /* A `base` a BETÖLTÉSKORI szerver-állapot - ehhez képest dől el a
           legközelebbi megnyitáskor, hogy a piszkozat magától visszaállhat-e. */
        expect(readStoredDraft(DRAFT_KEY)).toMatchObject({base: {quote: "Az élet szép."}});
    });

    it("RÉGI formátumú (base nélküli) piszkozatot ELDOB: kétségnél a szerver nyer", async () => {
        /* A `base` nélkül nem tudjuk ellenőrizni, változott-e a szerveren valami a
           piszkozat óta. A szabály ilyenkor is ugyanaz, mint ütközésnél: a
           szerveren lévő (biztosan mentett) változat marad. */
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
            savedAt: Date.now(),
            payload: {quote: "Régi formátumú piszkozat", author: "Valaki", order: 1, fontSize: 155},
        }));
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("SIKERES mentés TÖRLI a korábbi piszkozatot", async () => {
        /* A kiinduló helyzet: egy korábbi bukás piszkozatot hagyott. A felhasználó
           most újranyitja, dolgozik, és a mentés SIKERÜL - innentől a szerveren van
           a friss tartalom. Ha a régi piszkozat bent maradna, a következő
           megnyitáskor egy ELAVULT szöveget ajánlanánk fel, ami felülírná a
           frissebb, mentett változatot. */
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
            savedAt: Date.now(),
            payload: {quote: "Régi, elavult piszkozat", author: "", order: 1, fontSize: 155},
        }));
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        /* A felajánlást SZÁNDÉKOSAN nem érintjük: a felhasználó rá se néz, csak
           dolgozik tovább. A piszkozatot így a SIKERES MENTÉS kell hogy eltakarítsa. */
        await userEvent.type(quoteField(), " Tényleg.");

        // Az alapértelmezett mock SIKERREL válaszol a mentésre.
        view.unmount();

        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("nincs piszkozat → a szerver adata marad (kontroll)", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
});

/* AZ ÚJRAPRÓBÁLÁS A PISZKOZAT ELŐTT (2026-08-19).

   A háttérben futó mentés bukása nagyrészt MÚLÓ ok miatt történik. Ilyenkor a
   helyes válasz még egy próba - a piszkozat csak akkor kerüljön elő, ha tényleg
   nincs kapcsolat. E nélkül a felhasználó minden wifi-zökkenő után egy felajánlott
   piszkozattal találkozna, ami zaj, nem segítség. */
describe("QuoteSave - a leváláskori mentés újrapróbál", () => {
    const DRAFT_KEY = "notes-draft:quotes:q-1";

    afterEach(() => localStorage.clear());

    it("az ELSŐ próba bukik, a MÁSODIK sikerül: nincs piszkozat", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        await userEvent.type(quoteField(), " Tényleg.");

        let saveCalls = 0;
        handleAxios.mockImplementation((url, data, then, catchError) => {
            if (url === "/quotes/update") {
                saveCalls += 1;
                if (saveCalls === 1) catchError(new Error("Network Error"));
                else then(axiosResponse({}));
            } else then(axiosResponse({}));
            return Promise.resolve();
        });

        vi.useFakeTimers();
        view.unmount();
        await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
        vi.useRealTimers();

        expect(saveCalls).toBe(2);
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
});

/* A KIJELENTKEZÉS MEGVÁRJA A MENTÉST (2026-08-19).

   Eddig a kijelentkezés azonnal törölte a tokent, a szerkesztő azonnal levált, és
   a mentése a háttérben, a leválás pillanatában indult el. Most ugyanaz a szabály
   érvényes rá, mint a navigációra: előbb a mentés, aztán a kilépés - így a kérés
   még a teljes jogú munkamenetben fut le, és a piszkozatra ritkábban van szükség. */
describe("QuoteSave - kijelentkezéskor előbb ment", () => {
    afterEach(() => localStorage.clear());

    it("a kijelentkezés BEVÁRJA a mentést (a token törlése előtt fut le)", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        await userEvent.type(quoteField(), " Tényleg.");

        const order: string[] = [];
        handleAxios.mockImplementation((url, data, then) => {
            if (url === "/quotes/update") order.push("mentés");
            then(axiosResponse({}));
            return Promise.resolve();
        });

        /* A kijelentkezés a Providerből jön (a próbafa valódi AuthProvidert
           használ): a flush a mentést a süti törlése ELŐTT futtatja le. */
        await act(async () => { await flushPendingSaves(); order.push("kilépés"); });

        expect(order).toEqual(["mentés", "kilépés"]);
    });
});

/* A PISZKOZAT MAGÁTÓL VISSZAÁLL - ha nincs mivel ütköznie (2026-08-19).

   A user kérése: ne kelljen a felhasználónak döntenie, ha nincs miről. A
   feltétel: a szerveren azóta SEMMI nem változott, hogy a piszkozat készült - ezt
   a piszkozatban őrzött `base` (a betöltéskori szerver-állapot) és a most
   betöltött állapot összevetése dönti el.

   Ha viszont eltér (másik eszközön módosították), marad a felajánlás: ott
   emberi döntés kell, mert két érvényes változat van. */
describe("QuoteSave - a piszkozat magától visszaáll", () => {
    const DRAFT_KEY = "notes-draft:quotes:q-1";
    const SERVER = {quote: "Az élet szép.", author: "Valaki", order: 1, fontSize: 155};

    afterEach(() => localStorage.clear());

    it("VÁLTOZATLAN szerver mellett magától visszatölt, felajánlás NÉLKÜL", async () => {
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
            savedAt: Date.now(),
            payload: {...SERVER, quote: "A mentetlen szövegem"},
            base: SERVER,
        }));
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("A mentetlen szövegem"));
        expect(screen.queryByText(/Mentetlen piszkozat maradt/)).not.toBeInTheDocument();
        // A visszaállítás után a bejegyzés okafogyott: a szöveg a szerkesztőben él.
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("ha a szerver MÁR A PISZKOZAT tartalmát mutatja, nincs mit visszaállítani", async () => {
        /* A mentés valójában átment, csak a válasz veszett el - ezért hittük
           bukásnak, és ezért készült piszkozat. A szerveren már a mi szövegünk
           van: a visszaállítás ugyanazt írná be, a piszkozat pedig okafogyott. */
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
            savedAt: Date.now(),
            payload: {...SERVER, quote: "Az élet szép."},
            base: {...SERVER, quote: "Egy RÉGEBBI szöveg"},
        }));
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });

    it("ha a szerveren KÖZBEN változott valami, a SZERVER nyer, a piszkozat elvész", async () => {
        /* A `base` egy RÉGEBBI szerver-állapotot őriz, mint amit most kaptunk -
           tehát más eszközön MENTETTEK azóta. A user döntése: a tudatosan
           elvégzett, mentett módosítás többet ér, mint egy el nem mentett szöveg.
           Kérdés sincs, és a piszkozat sem marad ott kísérteni. */
        localStorage.setItem(DRAFT_KEY, JSON.stringify({
            savedAt: Date.now(),
            payload: {...SERVER, quote: "A mentetlen szövegem"},
            base: {...SERVER, quote: "Egy RÉGEBBI szöveg"},
        }));
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
});

/* A LAP BEZÁRÁSA - itt a mentésre már nincs idő (2026-08-19).

   A böngésző a lap eltűnésekor eldobja a függő kéréseket: az újrapróbálás
   második-harmadik köre biztosan nem fut le. Ezért a `beforeunload` nem mentést
   indít, hanem AZONNAL kiírja a piszkozatot - az localStorage-írás, tehát
   szinkron, még a bezárás előtt megtörténik. */
describe("QuoteSave - a lap bezárása", () => {
    const DRAFT_KEY = "notes-draft:quotes:q-1";

    afterEach(() => localStorage.clear());

    it("beforeunload-ra AZONNAL piszkozatot ír (nem vár mentésre)", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        await userEvent.type(quoteField(), " Tényleg.");
        handleAxios.mockClear();

        act(() => { window.dispatchEvent(new Event("beforeunload")); });

        expect(readStoredDraft(DRAFT_KEY)).toMatchObject({payload: {quote: "Az élet szép. Tényleg."}});
        // És NEM indított kérést: arra már úgysem lenne idő.
        expect(handleAxios.mock.calls.map((call) => call[0])).not.toContain("/quotes/update");
    });

    it("ÉRINTETLEN szerkesztőnél nem ír piszkozatot (kontroll)", async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));

        act(() => { window.dispatchEvent(new Event("beforeunload")); });

        expect(localStorage.getItem(DRAFT_KEY)).toBeNull();
    });
});

/* MENTÉS KÖZBEN A SZERKESZTŐ NEM HAGYHATÓ EL - az idézet-szerkesztő oldala.

   A mechanizmus és az indoklás a to-do szerkesztőjével AZONOS (l.
   Todos/save.test.tsx ugyanezt a blokkot): a `savingRef` tart bent, amíg a kérés
   úton van, a bukás visszaállítja a feliratot és piszkozatot ír, és a
   navigációval indított mentés bukása után a Mentés gombra kerül a fókusz.
   Azért van külön teszt, mert a két szerkesztő KÜLÖN kódot futtat: egy javítás,
   ami csak az egyikbe megy át, itt bukna el. */
/* A LÁNCRA VÁRÁS TÜRELME. Az alábbi próbák nem egy renderre várnak, hanem egy
   TÖBB LÉPÉSES LÁNCRA: kattintás → űrlap-beküldés → navigáció → a blocker
   közbelép → effekt → mentés-állapot → újrarajzolás. A `waitFor` alapértelmezett
   EGY másodperce ehhez terhelt gépen kevés - 2026-08-21-én ez a tesztsor
   pontosan így bukott el kétszer, miközben a Pi négy magján párhuzamos
   commit-ellenőrzés futott (izoláltan 45/45 zöld).

   Az emelt korlát NEM gyengíti az állításokat: hibás kód a hosszabb várakozás
   alatt SEM állítaná elő a várt állapotot. Csak nem a gép pillanatnyi
   terheltsége dönti el, zöld-e a tesztsor. */
const CHAIN = {timeout: 5000};

describe("QuoteSave - mentés közben nem lehet elhagyni a szerkesztőt", () => {
    const pendingSave = () => {
        const pending: Array<{ok: () => void; fail: () => void}> = [];
        handleAxios.mockImplementation((url, data, then, catchError) => {
            if (url === "/quotes/edit") then(axiosResponse(editResponse()));
            else if (url === "/quotes/order") then(axiosResponse(QUOTE_IDS));
            else if (url === "/quotes") then(axiosResponse([]));
            else if (url === "/quotes/update") pending.push({
                ok: () => then(axiosResponse({})),
                fail: () => catchError({message: "timeout of 15000ms exceeded"}),
            });
            else then(axiosResponse({}));
            return Promise.resolve();
        });
        return pending;
    };

    const openAndEdit = async () => {
        window.history.pushState({}, "", "/quotes/update/q-1");
        const view = renderRoutes();
        await waitFor(() => expect(screen.getByPlaceholderText("Idézet szövege")).toHaveValue(QUOTE_CONTENT.quote), CHAIN);
        await userEvent.type(screen.getByPlaceholderText("Idézet szövege"), " Nagyon.");
        return view;
    };

    afterEach(() => localStorage.clear());

    it("a LOGÓ nem visz ki a futó mentés alól (a szöveg nem veszhet el)", async () => {
        const pending = pendingSave();
        await openAndEdit();

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));
        await waitFor(() => expect(pending).toHaveLength(1), CHAIN);

        await userEvent.click(requireElement("a", HTMLAnchorElement));

        await waitFor(() => {
            expect(window.location.pathname).toBe("/quotes/update/q-1");
            expect(screen.getByPlaceholderText("Idézet szövege")).toHaveValue(QUOTE_CONTENT.quote + " Nagyon.");
        }, CHAIN);
    });

    it("visszaírt eredeti szöveg mellett SEM enged ki a futó mentés alól", async () => {
        /* EZ A TESZT MÉRI A `savingRef`-ET (a fenti logós nem): amíg az űrlap eltér
           a szerverétől, a shouldBlock a dirty jelző miatt amúgy is blokkolna. Itt a
           felhasználó a mentés MEGINDÍTÁSA UTÁN visszaírja az eredeti szöveget,
           tehát az űrlap újra érintetlennek látszik - pedig a kérés úton van.
           A to-do oldalán a mutáció-próba pontosan ezt a rést mutatta meg. */
        const pending = pendingSave();
        await openAndEdit();

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));
        await waitFor(() => expect(pending).toHaveLength(1), CHAIN);

        await userEvent.clear(screen.getByPlaceholderText("Idézet szövege"));
        await userEvent.type(screen.getByPlaceholderText("Idézet szövege"), QUOTE_CONTENT.quote);
        await userEvent.click(requireElement("a", HTMLAnchorElement));

        await waitFor(() => {
            expect(window.location.pathname).toBe("/quotes/update/q-1");
            expect(screen.getByPlaceholderText("Idézet szövege")).toHaveValue(QUOTE_CONTENT.quote);
        }, CHAIN);
    });

    it("a MENTÉS gomb tiltott és 'Mentés…' feliratú, amíg a válasz meg nem jön", async () => {
        const pending = pendingSave();
        await openAndEdit();

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        await waitFor(() => expect(screen.getByRole("button", {name: "Mentés…"})).toBeDisabled(), CHAIN);
        expect(screen.getByRole("button", {name: "Törlés"})).toBeDisabled();

        await act(async () => { at(pending, 0).ok(); });
        await waitFor(() => expect(window.location.pathname).toBe("/quotes"), CHAIN);
    });

    it("a bukás PISZKOZATOT ír és visszaállítja a feliratot", async () => {
        const pending = pendingSave();
        await openAndEdit();

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));
        await waitFor(() => expect(pending).toHaveLength(1), CHAIN);
        act(() => at(pending, 0).fail());

        await waitFor(() => expect(screen.getByRole("button", {name: "Mentés"})).toBeEnabled(), CHAIN);
        expect(window.location.pathname).toBe("/quotes/update/q-1");

        expect(readStoredDraft("notes-draft:quotes:q-1"))
            .toMatchObject({payload: {quote: QUOTE_CONTENT.quote + " Nagyon."}});
    });

    it("a LOGÓval indított mentés bukása után a Mentés gombra kerül a fókusz", async () => {
        const pending = pendingSave();
        await openAndEdit();

        await userEvent.click(requireElement("a", HTMLAnchorElement));
        await waitFor(() => expect(pending).toHaveLength(1), CHAIN);
        act(() => at(pending, 0).fail());

        await waitFor(() => expect(screen.getByRole("button", {name: "Mentés"})).toHaveFocus(), CHAIN);
    });

    it("futó mentés MELLÉ a leválás nem indít másodikat (nincs dupla mentés)", async () => {
        const pending = pendingSave();
        const view = await openAndEdit();

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));
        await waitFor(() => expect(pending).toHaveLength(1), CHAIN);
        handleAxios.mockClear();
        view.unmount();

        expect(handleAxios.mock.calls.map((c) => c[0])).not.toContain("/quotes/update");
    });
});

/* A VISSZATÖLTÖTT PISZKOZATOT MENTENI IS LEHET - l. a Todos/save.test.tsx azonos
   blokkját az indoklásért. Create-nél nincs szerver-betöltés, ami az idézet
   érvényesség-jelzőjét igazra állítaná, a piszkozat pedig programból tölti ki a
   mezőt: a jelző nélkül a Mentés a kitöltött mező fölé írt hibabuborékot. */
describe("QuoteSave - a visszatöltött create-piszkozat menthető", () => {
    afterEach(() => localStorage.clear());

    it("érintetlen visszatöltés után a Mentés MENT, nem hibabuborékot ad", async () => {
        localStorage.setItem("notes-draft:quotes:create", JSON.stringify({
            savedAt: Date.now(),
            payload: {quote: "Kész idézet", author: "Valaki", order: 1, fontSize: 155},
        }));
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(screen.getByPlaceholderText("Idézet szövege")).toHaveValue("Kész idézet"), CHAIN);
        handleAxios.mockClear();

        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        await waitFor(() => expect(handleAxios.mock.calls.map((c) => c[0])).toContain("/quotes/create"), CHAIN);
        expect(screen.queryByText(/kitöltése kötelező/)).not.toBeInTheDocument();
    });
});

/* A PISZKOZAT-KULCS KAPUJA - a szerkesztő csak védett munkához nyílik meg.

   MIÉRT KAPU, ÉS NEM FIGYELMEZTETÉS: kulcs nélkül nincs piszkozat (drafts.ts),
   tehát egy elbukott mentés után a beírt szöveg SEHOL nem létezne. És a kulcs-
   lekérés pontosan akkor bukik el, amikor a mentés is el fog - ugyanaz a
   hálózat, ugyanaz a szerver. A "van szövegem, de nincs másolata" állapot ezért
   nem üzenetet kap, hanem nem jön létre.

   A GLOBÁLIS beforeEach ad kulcsot (l. test/draftKey.ts), ezért ezek a tesztek
   előbb ELVESZIK - pont az az állapot érdekes, ami akkor van, amikor a lekérés
   még nem ért be, vagy elbukott. */
describe("QuoteSave - a piszkozat-kulcs kapuja", () => {
    it("kulcs nélkül NEM nyílik meg a szerkesztő, a kulcs megérkezésekor viszont igen", async () => {
        clearDraftKey();
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();

        // Nincs mibe írni: betöltő karika áll a szerkesztő helyén.
        await waitFor(() => expect(document.querySelector(".spinner-border")).toBeInTheDocument());
        expect(screen.queryByPlaceholderText("Idézet szövege")).not.toBeInTheDocument();

        act(() => { giveDraftKey(); });

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."), CHAIN);
    });

    it("ha a kulcs nem szerezhető meg, a hibakártya jön - és az újrapróbálás megnyitja", async () => {
        /* A SORREND A VALÓSÁGOT KÖVETI: a szerkesztő megnyílik (karika), a
           kulcs-lekérés fut, és csak AZUTÁN derül ki, hogy nem sikerül. A kapu
           ugyanis megnyitáskor magától újrapróbál - ha a bukást a render ELÉ
           tennénk, azt az első próbálkozás azonnal törölné, és a teszt egy soha
           be nem következő állapotot várna. (Az első változatom pont ezen
           bukott el.) */
        clearDraftKey();
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();
        act(() => { markDraftKeyUnavailable(); });

        const notice = await screen.findByRole("alert");
        expect(notice).toHaveTextContent("Hiba az oldal betöltése közben");
        expect(screen.queryByPlaceholderText("Idézet szövege")).not.toBeInTheDocument();

        /* A gomb a kulcs-lekérést is újraindítja. Itt nincs valódi hálózat (a
           handleAxios mockolt, a kulcsot az app a saját útján kapná) - a
           lényeg, hogy a hibaállapotból KIVEZET, és amint a kulcs megvan, a
           szerkesztő megnyílik. */
        await userEvent.click(screen.getByRole("button", {name: "Adatok ismételt lekérése"}));
        act(() => { giveDraftKey(); });

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."), CHAIN);
    });

    it("KÉSVE érkező kulcs mellett is VISSZATÖLTI a piszkozatot", async () => {
        /* A LEGALATTOMOSABB ESET, és a titkosítás hozta magával. A szerkesztő a
           piszkozatot a LEGELSŐ renderben olvassa ki (lusta kezdőérték) - a
           kulcs viszont csak egy kérésnyivel később érkezik meg (mérve: 61 ms
           medián). Ha a komponens belseje már a kulcs ELŐTT lefut, a piszkozat
           "nincs"-nek látszik, és a szerkesztő a szerver tartalmát mutatja:
           a mentetlen munka némán elvész - pontosan az, amiért az egész
           mechanizmus van.

           Ezért a kapu nem a renderben, hanem a komponens ELŐTT áll: a
           szerkesztő belseje csak kulccsal mountol. */
        const server = {quote: "Az élet szép.", author: "Valaki", order: 1, fontSize: 155};
        saveDraft("notes-draft:quotes:q-1", {...server, quote: "A mentetlen szövegem"}, server);
        // A lap újratöltése: a kulcs a memóriából eltűnik, a piszkozat marad.
        clearDraftKey();
        window.history.pushState({}, "", "/quotes/update/q-1");

        renderRoutes();
        act(() => { giveDraftKey(); });

        await waitFor(() => expect(quoteField()).toHaveValue("A mentetlen szövegem"), CHAIN);
    });

    it("ÍRHATATLAN tároló mellett a szerkesztő használható - csak a piszkozat esik ki", async () => {
        /* A MENTÉSHEZ NEM KELL localStorage: az csak egy EXTRA réteg (a
           piszkozat). Volt egy változat, ami a tároló írhatóságát is a kapu
           feltételévé tette - privát ablakban vagy tele kvótánál elvette volna
           magát a szerkesztést is. Aránytalan: a felhasználó ilyenkor is tud
           dolgozni és menteni, csak a háló hiányzik alóla. */
        const setItem = vi.spyOn(Storage.prototype, "setItem")
            .mockImplementation(() => { throw new Error("QuotaExceededError"); });
        window.history.pushState({}, "", "/quotes/update/q-1");
        renderRoutes();

        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."), CHAIN);
        await userEvent.type(quoteField(), " Tényleg.");
        await userEvent.click(screen.getByRole("button", {name: "Mentés"}));

        // A mentés elindult, hiába nem tudtunk piszkozatot írni.
        await waitFor(() => expect(handleAxios.mock.calls.map((call) => call[0]))
            .toContain("/quotes/update"), CHAIN);
        setItem.mockRestore();
    });
});

/* A BÖNGÉSZŐ NE MENTSE EL és ne adja tovább a beírt szöveget (privateFields.ts): a Chrome a
   munkamenet-fájlba nyíltan írná a mezőket (mérve), Androidon pedig a billentyűzet javasolna. */
describe("QuoteSave - a beírt szöveg a szerkesztőben marad", () => {
    it("a form és minden szövegmező kikapcsolja a böngésző mentéseit és a billentyűzet-javaslatokat", async () => {
        window.history.pushState({}, "", "/quotes/create");
        renderRoutes();
        await waitFor(() => expect(quoteField()).toBeInTheDocument());

        expectPrivateEditor(quoteField().closest("form"));
    });
});
