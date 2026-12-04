/* A HELYI TÁR MEGNYITÁSA - a feloldás után, a mesterkulccsal (E2EE.md 6.5, 6.6 F3b-2).

   A LÁNC, és hogy melyik lépés mit ad:
     1. KAPU: biztonságos kontextus, IndexedDB, Web Locks. A WebCrypto és a Web Locks csak biztonságos
        kontextusban (HTTPS vagy `localhost`) létezik; a Web Locks-ot külön is nézzük, mert egy régebbi
        motorban (a Safari 15.4 előtt) biztonságos kontextusban is hiányzik.
     2. A BÖNGÉSZŐ-SÓ (browserSalt.ts): böngészőnként állandó, nem titok.
     3. Az ESZKÖZ-AZONOSÍTÓ és az ADATBÁZIS NEVE a mesterkulcsból és a sóból (e2ee/localKeys.ts) -
        fiókonként más, így két fiók egy böngészőben nem keveredik. A nyers mesterkulcsot ez a modul
        sem látja: a levezetést a masterKeySession futtatja (`deriveFromMasterKey`), és ha a kulcs
        közben eltűnt (zárolás, kijelentkezés), eredmény helyett `locked`-ot ad.
     4. Az ESZKÖZ-TITOK a szervertől, az azonosítóval (deviceSecret.ts).
     5. A TÁR KULCSAI és az ujjlenyomatuk a mesterkulcsból és a titokból. A titok bájtjait utána nullákkal
        felülírjuk: ami a memóriában sincs, azt a swap sem viheti lemezre (E2EE.md 1.).
     6. Az ADATBÁZIS megnyitása, és a meta-rekord rendbetétele (indexedDbStore.ts `prepareDatabase`): ha az
        ujjlenyomat nem a mienk, a régi tartalom törlődik.

   NÉGY KIMENET:
     - `disk`: a titkosított, lemezes tár. A `reset` mondja meg, ha a nyitás a régi tartalmat törölte, és
       miért: `missing` (új adatbázis - ilyen az első nyitás), `replaced` (az eszköz-titok cserélődött:
       csendes, a szinkron mindent újra letölt), `malformed` (a meta-rekord sérült: jelentendő).
     - `memory`: memória-mód (memoryStore.ts), mert a környezet vagy a szerver miatt nincs lemezes tár.
       KAPU NINCS: a helyi tár gyorsítótár, nélküle csak lassabb az indulás (E2EE.md 6.5 „Kiürítés
       kezelése" (3)). Az ok a naplónak szól, az előtagja a lépés (`salt:`, `database:`).
     - `sessionEnded`: a szerver szerint a munkamenet véget ért (401) - a hívó kiléptet.
     - `aborted`: a hívó lemondott, vagy a mesterkulcs eltűnt a levezetés közben (zárolás,
       kijelentkezés a nyitás közben). Egy addigra megnyitott adatbázis-kapcsolatot bezárunk.

   A KAPCSOLAT ELVESZTÉSE (`onLost`, idb.ts): ha egy újabb kódot futtató lap verzióváltást kér, vagy a
   felhasználó törli az oldal adatait, a tár kapcsolata bezárul, és szólunk; utána a tár minden művelete
   `unavailable`. Hogy újranyit vagy memória-módba lép, azt a hívó dönti el. Az `onLost` CSAK egy már
   átadott (`disk`) tárra szól: ha a kapcsolat még a nyitás közben veszik el, a hívó nem kapott tárat,
   amit elveszíthetne - a kimenet ilyenkor memória-mód (`database:lost`). */

import {fetchDeviceSecret} from "../deviceSecret";
import {deriveBrowserIdentity, deriveLocalKeys, type Derived, type LocalKeys, type MasterKeyDerivation}
    from "../e2ee/localKeys";
import {loadBrowserSalt} from "./browserSalt";
import {openDatabase} from "./idb";
import {createIndexedDbStore, LOCAL_SCHEMA, prepareDatabase, type DatabaseReset} from "./indexedDbStore";
import {createMemoryStore} from "./memoryStore";
import type {LocalStore} from "./store";

export type LocalStoreOutcome =
    | {readonly kind: "disk"; readonly store: LocalStore; readonly reset: DatabaseReset | undefined}
    | {readonly kind: "memory"; readonly store: LocalStore; readonly reason: string}
    | {readonly kind: "sessionEnded"}
    | {readonly kind: "aborted"};

const memory = (reason: string): LocalStoreOutcome => ({kind: "memory", store: createMemoryStore(), reason});

/* Ami a böngészőből hiányzik a lemezes tárhoz - vagy `undefined`, ha minden megvan. */
function missingCapability(): string | undefined {
    if (!isSecureContext) return "insecure-context";
    if (!("indexedDB" in globalThis)) return "no-indexeddb";
    if (!("locks" in navigator)) return "no-web-locks";
    return undefined;
}

/* A tár kulcsai az eszköz-titokból; a titok bájtjait utána - egy hibánál és egy zárolásnál is -
   nullázzuk. A titok a miénk: a deviceSecret.ts a válaszból új puffert ad, és rajtunk kívül senki nem
   tartja. */
async function keysFrom(derive: MasterKeyDerivation, secret: Uint8Array<ArrayBuffer>): Promise<Derived<LocalKeys>> {
    try {
        return await derive((ikm) => deriveLocalKeys(ikm, secret));
    } finally {
        secret.fill(0);
    }
}

/* @param derive  levezetés a mesterkulcsból - élesben a masterKeySession `deriveFromMasterKey`-e;
   @param signal  a lemondás jele (zárolás, kijelentkezés);
   @param onLost  a lemezes tár kapcsolatának elvesztésekor hívódik (l. fent). */
export async function openLocalStore(derive: MasterKeyDerivation, signal: AbortSignal,
                                     onLost: () => void): Promise<LocalStoreOutcome> {
    const missing = missingCapability();
    if (missing !== undefined) return memory(missing);

    const salt = await loadBrowserSalt();
    if (salt.kind !== "salt") return memory(`salt:${salt.reason}`);
    const identity = await derive((ikm) => deriveBrowserIdentity(ikm, salt.salt));
    if (identity.kind === "locked") return {kind: "aborted"};
    const {deviceId, databaseName} = identity.value;

    /* A lemondást a lekérés figyeli (deviceSecret.ts): egy már lemondott jelre kérés sem indul. */
    const secret = await fetchDeviceSecret(deviceId, signal);
    if (secret.kind === "sessionEnded" || secret.kind === "aborted") return secret;
    if (secret.kind === "unavailable") return memory("device-secret");
    const derived = await keysFrom(derive, secret.secret);
    if (derived.kind === "locked") return {kind: "aborted"};
    const {fingerprint, ...keys} = derived.value;

    /* Az elvesztés jelzése a tár átadásáig itt marad (l. fent): addig nem a hívóé. */
    let delivered = false;
    let lostWhileOpening = false;
    const opened = await openDatabase(databaseName, LOCAL_SCHEMA, () => {
        if (delivered) onLost();
        else lostWhileOpening = true;
    });
    if (opened.kind !== "open") return memory(`database:${opened.reason}`);
    const prepared = await prepareDatabase(opened.connection, fingerprint);
    if (prepared.kind !== "ready") {
        opened.connection.close();
        return memory(`database:${prepared.reason}`);
    }
    const store = createIndexedDbStore(opened.connection, keys, fingerprint);
    /* A titok lekérése után már csak helyi, ezredmásodperces lépések jönnek; egy közben érkezett
       lemondást itt, a végén nézünk meg, és a már nyitott kapcsolatot elengedjük. */
    if (signal.aborted) {
        store.close();
        return {kind: "aborted"};
    }
    if (lostWhileOpening) {
        store.close();
        return memory("database:lost");
    }
    // Innentől nincs várakozás a visszatérésig: egy elvesztés már a hívónak szól.
    delivered = true;
    return {kind: "disk", store, reset: prepared.reset};
}
