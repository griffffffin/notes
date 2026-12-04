import {act, render, screen, waitFor} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import axios from "axios";
import {CookiesProvider} from "react-cookie";
import {afterEach, describe, expect, it, vi} from "vitest";
import Routes from "../routes";
import type {RoutesProps} from "../routes";
import {AuthProvider} from "../../contexts/auth";
import {ThemeProvider} from "../../contexts/theme";
import {ENDPOINTS} from "../../endpoints";
import {bytesToBase64} from "../../e2ee/base64";
import {decryptContent} from "../../e2ee/content";
import {deriveKek, generateSalt, wrapMasterKey} from "../../e2ee/masterKey";
import {clearMasterKey, hasMasterKey, unlock} from "../../masterKeySession";
import {hasDraftKey, isEncryptedDraft} from "../../draftCrypto";
import {acceptDraftKey, dropDraftKey} from "../../draftKeySession";
import {draftKey} from "../../drafts";
import {reloadToRoot} from "../../reload";
import {axiosResponse} from "../../test/axiosResponse";
import {readStoredDraft} from "../../test/draftKey";
import {encryptQuote} from "./quoteContent";
import type {SessionSignal} from "../../sessionBroadcast";

/* EGY MÁSIK LAP KILÉPÉSE NEM VISZI EL A MENTETLEN IDÉZETET (2026-12-04).

   A HIBA, amit ez a teszt a javítás előtti kódon reprodukált: a másik lap „kiléptem" jelzésére a
   lap AZONNAL eldobta a mesterkulcsot, és a felület átváltott a belépő képernyőre. A nyitott
   idézet-szerkesztő ettől levált, és a leváláskori mentése már a titkosításnál elhasalt (zárolt
   kulccsal a titkosítás dob) - mentés sem ment el, piszkozat sem született: a beírt szöveg nyom
   nélkül elveszett. A javítás után a jelzés a közös helyi lezáráson megy át (contexts/auth.tsx,
   signOutLocally): a mentés még a mesterkulccsal titkosít, a halott munkamenet miatt 401-et kap, a
   piszkozat a piszkozat-kulccsal megszületik, és a kulcsok csak ezután mennek el.

   Itt MINDEN valódi, ami a hibában részt vett: az AuthProvider, a route-fa és az idézet-szerkesztő,
   a mesterkulcs-session, a tartalom- és a piszkozat-titkosítás. Ki van váltva a szerver (axios),
   az újratöltés (a jsdom nem navigál, l. reload.ts) és a lapok közti csatorna: a „másik lap"
   jelzését a teszt adja le, a csatorna saját időzítése nélkül (azt a sessionBroadcast.test.ts
   vizsgálja). */

vi.mock(import("axios"));
vi.mock(import("../../reload"));

const remoteLogout = vi.hoisted(() => {
    const listeners: ((signal: SessionSignal) => void)[] = [];
    return {
        broadcastLogout: vi.fn(),
        broadcastRejection: vi.fn(),
        subscribeRemoteLogout: vi.fn((listener: (signal: SessionSignal) => void) => {
            listeners.push(listener);
            return () => {
                const index = listeners.indexOf(listener);
                if (index >= 0) listeners.splice(index, 1);
            };
        }),
        fire: () => { listeners.slice().forEach((listener) => { listener({kind: "logout"}); }); },
    };
});
vi.mock(import("../../sessionBroadcast"), () => ({
    broadcastLogout: remoteLogout.broadcastLogout,
    broadcastRejection: remoteLogout.broadcastRejection,
    subscribeRemoteLogout: remoteLogout.subscribeRemoteLogout,
}));

/* A kulcsok rögzítettek, hogy a teszt a szerverre küldött borítékot és a lemezre írt piszkozatot
   a SAJÁT kulcsával is ki tudja nyitni. Az Argon2id paraméterei minimálisak: a feloldás itt csak
   eszköz, nem a vizsgálat tárgya (azt a masterKeySession.test.ts fedi). */
const MASTER_KEY = new Uint8Array(32).map((_, index) => (index * 7 + 3) % 256);
const DRAFT_KEY = new Uint8Array(32).fill(5);
const TEST_KDF = {memorySize: 256, iterations: 1, parallelism: 1};

const QUOTE_ID = "q-1";
const QUOTE = {quote: "Az élet szép.", author: "Valaki", fontSize: 155, createdAt: "2026-01-01T00:00:00.000Z"};
const DRAFT_STORAGE_KEY = draftKey("quotes", QUOTE_ID);

/* Az App UI-propjai: a szerkesztő egyiket sem használja, a szerződés viszont kötelezővé teszi őket
   (ugyanaz a semleges készlet, mint a test/renderRoutes.tsx-ben - az a hitelesítést mockolja, itt
   viszont a valódi AuthProvider kell). */
const ROUTE_PROPS = {
    categories: [], categoriesFailed: false, categoriesLoading: false,
    handleLinkClicked: vi.fn(), handleCategoryChange: vi.fn(),
    setIsColorAngleClicked: vi.fn(), isColorAngleClicked: false,
    setIsCategoryAngleClicked: vi.fn(), isCategoryAngleClicked: false,
    isNavigationBlocked: false,
} satisfies RoutesProps;

async function unlockWith(masterKey: Uint8Array): Promise<void> {
    const salt = generateSalt();
    const kek = await deriveKek("teszt", salt, TEST_KDF);
    await unlock("teszt", {wrappedMk: wrapMasterKey(kek, masterKey), kdfSalt: bytesToBase64(salt),
        kdf: {algorithm: "argon2id", ...TEST_KDF}});
}

/* A SZERVER, amikor a munkamenetet egy másik lap már visszavonta: a betöltés még a régi tokennel
   ment le, minden írás viszont 401-et kap. */
function serverAfterRevocation(editCiphertext: string): void {
    vi.mocked(axios.post).mockImplementation((url) => {
        const path = typeof url === "string" ? url : "";
        if (path.endsWith(ENDPOINTS.me)) return Promise.resolve(axiosResponse({name: "anna"}));
        if (path.endsWith(ENDPOINTS.draftKey)) return Promise.resolve(axiosResponse(bytesToBase64(DRAFT_KEY)));
        if (path.endsWith(ENDPOINTS.quoteForEdit)) return Promise.resolve(axiosResponse({ciphertext: editCiphertext}));
        if (path.endsWith(ENDPOINTS.quoteOrder)) return Promise.resolve(axiosResponse([QUOTE_ID, "q-2", "q-3"]));
        if (path.endsWith(ENDPOINTS.quoteUpdate)) return Promise.reject({response: {status: 401}});
        return Promise.resolve(axiosResponse({}));
    });
}

// A szerverre küldött mentések borítékai - VALÓDI vizsgálattal (a kém felől a törzs `unknown`).
function sentUpdateEnvelopes(): string[] {
    return vi.mocked(axios.post).mock.calls
        .filter(([url]) => typeof url === "string" && url.endsWith(ENDPOINTS.quoteUpdate))
        .map(([, data]) => {
            if (typeof data === "object" && data !== null && "ciphertext" in data && typeof data.ciphertext === "string")
                return data.ciphertext;
            throw new Error(`a mentés törzsében nincs ciphertext: ${JSON.stringify(data)}`);
        });
}

const quoteField = () => screen.getByPlaceholderText("Idézet szövege");

afterEach(() => {
    vi.useRealTimers();
    clearMasterKey();
    dropDraftKey();
    localStorage.clear();
    document.cookie = "backgroundColor=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/";
});

describe("Egy másik lap kilépése nyitott idézet-szerkesztőnél", () => {
    it("a beírt szöveg titkosított piszkozatként megmarad, és a két kulcs csak utána megy el", async () => {
        await unlockWith(MASTER_KEY);
        serverAfterRevocation(encryptQuote(QUOTE_ID, QUOTE));
        window.history.pushState({}, "", `/quotes/update/${QUOTE_ID}`);
        render(
            <CookiesProvider>
                <ThemeProvider>
                    <AuthProvider>
                        <Routes {...ROUTE_PROPS}/>
                    </AuthProvider>
                </ThemeProvider>
            </CookiesProvider>
        );
        await waitFor(() => expect(quoteField()).toHaveValue("Az élet szép."));
        await userEvent.type(quoteField(), " Tényleg.");

        /* A mentés háromszor próbál (saveRetry.ts: 1, majd 3 másodperc szünettel), utána születik a
           piszkozat, és csak akkor ér véget a lezárás. Az órát előretekerjük, KÉT lépésben: a 3.
           másodpercnél a felület kijelentkezik (pendingSave.ts, a határidő), és a szerkesztő levál. A
           böngésző ezt azonnal kirajzolja, az `act` viszont csak a hívása végén - egyetlen 5
           másodperces tekerésnél a leválás a lánc vége UTÁN jönne, ami a böngészőben nem fordul elő. */
        vi.useFakeTimers();
        act(() => { remoteLogout.fire(); });
        await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
        await act(async () => { await vi.advanceTimersByTimeAsync(2000); });

        /* A mentés elment, és a tartalmat a MESTERKULCCSAL titkosította: a kulcs a mentés alatt még
           megvolt (a régi kódon ide el sem jutott - a titkosítás dobott). */
        const [firstEnvelope] = sentUpdateEnvelopes();
        expect(firstEnvelope, "a mentés el sem indult").toBeDefined();
        expect(JSON.parse(decryptContent(MASTER_KEY, "quotes", QUOTE_ID, firstEnvelope ?? "")))
            .toMatchObject({quote: "Az élet szép. Tényleg."});

        // A lezárás végén mindkét kulcs elment, és a lap újratölt.
        expect(hasMasterKey(), "a mesterkulcs a lezárás után is a lapon maradt").toBe(false);
        expect(hasDraftKey(), "a piszkozat-kulcs a lezárás után is a lapon maradt").toBe(false);
        expect(vi.mocked(reloadToRoot)).toHaveBeenCalledTimes(1);
        /* A mentés 401-e egy már záró lapon érkezett: nem szól vissza (a jelzés onnan jött). */
        expect(remoteLogout.broadcastRejection).not.toHaveBeenCalled();

        /* A munka a lemezen TITKOSÍTVA vár (a kulcsa már nincs a lapon)... */
        const stored = localStorage.getItem(DRAFT_STORAGE_KEY);
        expect(stored, "nem született piszkozat: a beírt szöveg elveszett").not.toBeNull();
        expect(isEncryptedDraft(stored ?? "")).toBe(true);
        /* ...és az újbóli belépés után olvasható: a szerver ugyanazt a piszkozat-kulcsot adja vissza
           (másolatként, ahogy a válaszból is új bájtok érkeznének). */
        acceptDraftKey(new Uint8Array(DRAFT_KEY));
        expect(readStoredDraft(DRAFT_STORAGE_KEY)).toMatchObject({payload: {quote: "Az élet szép. Tényleg."}});
    });
});
