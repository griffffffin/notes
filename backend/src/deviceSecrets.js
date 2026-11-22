/* AZ ESZKÖZ-TITOK - a helyi, titkosított gyorsítótár kulcsának SZERVER-oldali fele (E2EE.md 6.5 O6,
   6.6 F3b-1).

   MIT VÉD. A kliens a visszafejtett tartalmat a böngészőben, titkosítva tartja (IndexedDB), a kulcsát
   pedig a mesterkulcsból (MK) származtatja - a HKDF sójában ezzel a titokkal. A böngésző a felülírt és a
   törölt értékeket is a lemezen hagyja (MÉRVE, E2EE.md 6.5 T2), tehát maradvány MINDIG marad. Amikor a
   szerver a titkot törli (kijelentkezés, 7 nap távollét), ez a maradvány az MK ismeretében SEM nyitható
   többé: kriptográfiailag halott. A forgatókönyv, ami ellen véd: a lemezt most lemásolják, a jelszót
   pedig KÉSŐBB szerzik meg.

   MIT NEM. A titok önmagában semmit nem nyit (az MK nélkül értéktelen) - nem E2EE-kulcs, hanem a
   TÖRÖLHETŐSÉG eszköze, ezért a szerver ismerheti. A feloldott, futó klienst nem védi.

   AZ ÉLETCIKLUS (a user döntése, 2026-10-05):
     - a visszatérő eszköz minden későbbi napi hívása 7 nappal kitolja a lejárati NAPOT (az egynaposé csak a
       visszatérése, l. a „visszatérő" szabályt); a tétlenségi kijelentkezés NEM törli (a helyi tár marad,
       visszatéréskor csak a delta jön le);
     - a kézi kijelentkezés MINDET törli, ugyanabban az írásban, amelyik a tokenVersion-t növeli
       (controllers/Users/logout.js);
     - a 7 napig vissza nem térő eszköz titka lejár: a fiók saját hívásai lustán, a vissza nem térőkét a
       napi söprés törli - különben a lejárt titok az adatbázisban (és minden későbbi mentésben) ott
       maradna.

   ELTÉRÉS a draftKey.js-től (a testvére: ugyanígy lustán születő, véletlen, fiókon tárolt titok):
     (1) BORSOZVA tárolódik (e2ee/pepper.js), mint a wrappedMk - egy `.env` nélkül kiszivárgott dump ne
         adja ki;
     (2) LEJÁR, és lejárat után ÚJ születik a helyére - a draftKey örök;
     (3) fiókonként TÖBB van belőle, PLAFONNAL. A plafon döntése a teljes térképet olvassa, és csak utána
         ír, ezért a hívás a felhasználónkénti zár alatt fut (routes.js serializePerUser); a draftKey-nek
         egyetlen feltételes írás elég. */
const {randomBytes} = require("node:crypto");
const Users = require("./models/users");
const {sealWithPepper, openWithPepper} = require("./e2ee/pepper");

// A titok hossza: 32 véletlen bájt - a kliens ezt a HKDF sójaként használja (E2EE.md 6.5).
const SECRET_BYTES = 32;

// A lejárat: 7 nap az utolsó hívás NAPJÁTÓL (a user döntése, E2EE.md 6.5).
const LIFETIME_DAYS = 7;

/* A PLAFON fiókonként: ennyi eszköz-gyorsítótár élhet egyszerre (a user döntése, 2026-10-22). Fölötte egy
   bejegyzésnek mennie kell - hogy melyiknek, azt a „visszatérő" szabály dönti el (l. lent): előbb az
   egynapos környezetek (privát lap, friss böngésző-profil), csak utánuk a valódi, visszatérő eszközök. A
   kiszorított legfeljebb egy teljes újraszinkront veszít (az adat a szerveren megvan).

   A korlát a felhasználó-dokumentumot kordában tartja: nélküle egy ellopott token a kérés-korláton belül
   (60 / 10 perc) egy hét alatt ~60 000 bejegyzést, kb. 10 MB-ot halmozhatna fel (egy bejegyzés 163,
   visszatérőként 175 bájt - MÉRVE). Az auth a térképet nem olvassa (vetítés, l. middleware/auth.js), a
   kérésenkénti költsége tehát nem a plafontól függ. */
const MAX_DEVICES = 8;

/* A „VISSZATÉRŐ" SZABÁLY - kit szorít ki a plafon (a user kérése, 2026-10-22: a privát lapok menjenek előbb).

   A privát lapot a szerver közvetlenül nem ismerheti fel (a böngészők szándékosan elrejtik), a viselkedése
   viszont elárulja: a tárolója bezáráskor megszűnik, tehát egy későbbi napon soha nem tér vissza. Ugyanígy
   viselkedik a friss böngésző-profil (pl. egy fej nélküli Chrome-os mérés) és egy ellopott tokennel egy nap
   alatt pörgetett születés-sor. Ezért egy bejegyzés akkor VISSZATÉRŐ (`returning: true`), ha az eszköz
   legalább RETURN_AFTER_DAYS naptári nappal a születése UTÁN újra hív; addig EGYNAPOS. A plafon előbb az
   egynaposakat szorítja ki, és csak utánuk a visszatérőket.

   MIÉRT 2 NAP, ÉS NEM 1. A szomszédos nap egy éjfélen átnyúló privát lapot is visszatérőnek látna.
   A D+2. nap viszont TÖBB MINT 24 ÓRÁT garantál az első és a beszámított hívás
   között (a legkésőbbi első hívás 23:59, a legkorábbi beszámított 00:00 két nappal később) - óra tárolása
   nélkül. A pontos 24 órás változathoz a születés ÓRÁJÁT kellene tárolni, és az a teljes mentésekben is
   megmaradna: elvetve.

   A SZÜLETÉS NAPJA NEM KÜLÖN MEZŐ. Az egynapos bejegyzés lejáratát csak a visszatérése tolja ki; addig az a
   születése napja + LIFETIME_DAYS marad, tehát a születés napja belőle kiolvasható. Így az egyetlen új
   metaadat maga a bit: „legalább két nappal az első napja után is használták".

   AZ ÁRA, kimondva: (1) egy egynapos környezet másnapi hívása NEM tolja ki a lejáratot - az első napja után
   7 nappal lejár; (2) egy valódi új eszköz a 3. naptári napjától védett, addig csak a frissessége óvja (az
   egynaposak közül a legrégebben született megy előbb). */
const RETURN_AFTER_DAYS = 2;
const isReturning = (entry) => entry.returning === true;

/* AZ ESZKÖZ-AZONOSÍTÓ: 16 bájt base64url-ben, KANONIKUSAN - pontosan 22 karakter, az utolsó csak A, Q,
   g vagy w. A kliens a mesterkulcsból származtatja (fiókonként más ugyanabban a böngészőben, E2EE.md
   6.6 F3b-2), és ez lesz a Map-kulcs: adatbázis-útvonal része (`deviceSecrets.<azonosító>`), tehát csak a
   pontos alak mehet át (CLAUDE.md 9.).

   MIÉRT AZ UTOLSÓ KARAKTER IS KÖTÖTT. 16 bájt = 128 bit; 21 karakter 126 bitet visz, a 22. karakter felső
   2 bitje adat, az alsó 4 kitöltés, amit a kódoló nullára állít. A Node dekódolója a kitöltést NEM
   ellenőrzi: MÉRVE (2026-10-22) ugyanarra a 16 bájtra 16 különböző szöveg dekódol. A szerver itt nem
   dekódol, hanem szövegként kulcsol - a laza alakkal ugyanaz az eszköz több kulcson is megjelenhetne, és
   egy rosszul kódoló kliens csendben új titkot kapna (új kulcs → a helyi tár eldobva). A szigorú alakkal
   ez hangos 400. (A syncCursor.js generációja lazább, és ott ez rendben van: azt a szerver a SAJÁT
   értékéhez hasonlítja, nem tárolja.) */
const DEVICE_ID = /^[A-Za-z0-9_-]{21}[AQgw]$/;
const isDeviceId = (value) => typeof value === "string" && DEVICE_ID.test(value);

/* A NAP: az epoch óta eltelt UTC-napok egész száma. NEM a localDate.js helyi dátum-szövege: itt
   aritmetika kell (+7), és az óraátállítás se tolja el a határt. A pontosság szándékosan egy nap - a
   belépések pontos idejét nem tároljuk (E2EE.md 6.5). Egy titok a lejárati NAPJÁN még él: egy visszatérő
   eszközé az utolsó hívás napja után még 7 teljes napig, vagyis 7-8 nap távollét után vész el (egy egynaposé
   ugyanennyivel az első napja után). */
const DAY_MS = 24 * 60 * 60 * 1000;
const dayOf = (milliseconds) => Math.floor(milliseconds / DAY_MS);

/* ÉLŐ-e egy tárolt bejegyzés: szöveges titok és egész lejárati nap, ami még nem múlt el. Ami nem ilyen -
   lejárt, vagy hibás alakú (a kódunk ilyet nem ír, l. a feltételes írásokat) -, abból titok nem megy ki,
   és a fiók következő hívása törli. */
const isLive = (entry, today) =>
    typeof entry?.secret === "string" && Number.isSafeInteger(entry.expiresDay) && entry.expiresDay >= today;

/* „A MUNKAMENET UGYANAZ" - az olvasás és az írás feltétele. Ez zárja a kijelentkezés versenyét: az auth
   a kérés ELEJÉN olvasta a verziót; ha azóta egy másik eszköz kijelentkezett, egy feltétel nélküli írás a
   már kitakarított térképbe írna vissza egy friss titkot, és az túlélné a „kijelentkezés mindenhonnan"-t.
   A feltétellel az írás nem illeszkedik, és a hívó 401-et kap. Tranzakció nem kell hozzá: egy dokumentum
   egyetlen feltételes írása oszthatatlan.

   A 0-S VERZIÓ KÉT ALAKJA. A mező bevezetése előtt született fiókon a tokenVersion fizikailag HIÁNYZIK
   (csak az első kijelentkezés hozza létre) - a Mongoose ilyenkor a séma alapértékét, 0-t mutat (az auth
   így látja), a lekérdezés viszont a hiányzó mezőt nem tekinti 0-nak. MÉRVE (2026-10-22, FerretDB): a sima
   {tokenVersion: 0} az ilyen fiókra NEM illeszkedik - és ilyen fiók lehet. */
const sameSession = (tokenVersion) => (tokenVersion === 0
    ? {$or: [{tokenVersion: 0}, {tokenVersion: {$exists: false}}]}
    : {tokenVersion});

/* A SAJÁT BEJEGYZÉS FELTÉTELE: a titka pontosan az, amit olvastunk - vagy ha nem volt szöveges titka,
   most sincs. A második alak a draftKey-minta (atomi születés): párhuzamos első hívásokból pontosan egy
   illeszkedik. A `$type`-os alak a hiányzó, a fél- és a hibás bejegyzésre is illeszkedik, és a Mongoose
   típus-konverziója sem torzítja (MÉRVE, 2026-10-22).

   MIÉRT KELL A ZÁR MELLETT IS. A zár csak a fiók eszköz-hívásait sorosítja; a söprés és a kijelentkezés
   nem áll be mögé. Egy közben törölt bejegyzésen a feltétel nélküli kitolás (`$set …<id>.expiresDay`)
   ÚJRA LÉTREHOZNÁ a bejegyzést, titok nélkül - MÉRVE: a FerretDB a hiányzó szülőt megteremti, és egy
   {expiresDay} fél-bejegyzés marad. */
const secretAsSeen = (secret) => (typeof secret === "string" ? {$eq: secret} : {$not: {$type: "string"}});

const pathOf = (deviceId) => `deviceSecrets.${deviceId}`;
const unsetting = (deviceIds) =>
    (deviceIds.length === 0 ? {} : {$unset: Object.fromEntries(deviceIds.map((deviceId) => [pathOf(deviceId), ""]))});

/* A TEENDŐ egy olvasott térkép alapján - tiszta függvény, adatbázis nélkül.
   @returns {{secret: string, guard: object, update: object | null}} - `update: null`, ha nincs mit írni */
function planFor(entries, deviceId, today) {
    /* Csak a mi alakunkban álló kulcsokkal dolgozunk: ami nem eszköz-azonosító (a kódunk ilyet nem ír),
       abból adatbázis-útvonalat sem építünk. A SAJÁT kulcs sosem kerül a törlendők közé: ugyanarra az
       útvonalra `$set` és `$unset` egy írásban ütközés (MÉRVE: 40-es hibakód). */
    const others = Object.keys(entries).filter((key) => key !== deviceId && isDeviceId(key));
    const stale = others.filter((key) => !isLive(entries[key], today));
    const current = entries[deviceId];
    const guard = {[`${pathOf(deviceId)}.secret`]: secretAsSeen(current?.secret)};
    const expiresDay = today + LIFETIME_DAYS;

    if (isLive(current, today)) {
        /* A meglévő titok. A borsot az írás ELŐTT szedjük le: ha ez elbukik (rossz bors), ne toljuk ki
           egy olyan bejegyzés lejáratát, amit ki sem tudunk adni. */
        const secret = openWithPepper(current.secret);
        /* KITOLÁS. A visszatérőt minden későbbi napi hívás kitolja; az egynapost csak a visszatérése (a
           születése után RETURN_AFTER_DAYS nappal) - addig a lejárata a születés napja + LIFETIME_DAYS. */
        const returnsNow = !isReturning(current) && today >= current.expiresDay - LIFETIME_DAYS + RETURN_AFTER_DAYS;
        const extend = isReturning(current) ? current.expiresDay < expiresDay : returnsNow;
        const path = pathOf(deviceId);
        const update = {
            ...(extend ? {$set: {[`${path}.expiresDay`]: expiresDay, ...(returnsNow ? {[`${path}.returning`]: true} : {})}} : {}),
            ...unsetting(stale),
        };
        return {secret, guard, update: Object.keys(update).length === 0 ? null : update};
    }

    /* SZÜLETÉS. A plafonba a többi ÉLŐ számít; ha velünk együtt túllépnénk, valakinek mennie kell: előbb az
       egynaposak, utánuk a visszatérők; csoporton belül a legkorábban lejáró (az egynaposak közt ez a
       legrégebben született); egyenlő napnál a kisebb azonosító - csak hogy a döntés determinisztikus legyen. */
    const live = others.filter((key) => isLive(entries[key], today)).sort((first, second) =>
        Number(isReturning(entries[first])) - Number(isReturning(entries[second]))
        || entries[first].expiresDay - entries[second].expiresDay
        || (first < second ? -1 : 1));
    const crowdedOut = live.slice(0, Math.max(0, live.length - (MAX_DEVICES - 1)));
    const secret = randomBytes(SECRET_BYTES).toString("base64");
    return {
        secret,
        guard,
        update: {
            $set: {[pathOf(deviceId)]: {secret: sealWithPepper(secret), expiresDay}},
            ...unsetting([...stale, ...crowdedOut]),
        },
    };
}

/* KÉT KÍSÉRLET. A zár alatt csak a söprés és a kijelentkezés szólhat közbe az olvasás és az írás között.
   A kijelentkezést a második olvasás felismeri (nincs illeszkedő munkamenet → visszavonva); a söprés pedig
   ugyanazt a bejegyzést nem törölheti kétszer, tehát a második kör a friss állapotra születik. Ha mégsem
   illeszkedik, az nem várt eset: hangos hiba, nem végtelen ciklus. */
const ATTEMPTS = 2;

/**
 * Az eszköz titka - a meglévő, kitolt lejárattal; ha nincs élő, egy most született.
 * A felhasználónkénti zár ALATT hívandó (routes.js serializePerUser) - l. a fájl élén.
 *
 * @param userId        a tulajdonos (a tokenből)
 * @param tokenVersion  a munkamenet verziója, ahogy az auth látta (request.tokenVersion)
 * @param deviceId      a kliens eszköz-azonosítója (a validateDevice.js már ellenőrizte)
 * @param now           az óra - a tesztek írják felül
 * @returns {{secret: string} | {revoked: true}}
 */
async function deviceSecretFor(userId, tokenVersion, deviceId, now = Date.now()) {
    /* Az azonosítóból adatbázis-útvonal lesz, ezért itt is megkötjük: egy validálatlan hívó (egy jövőbeli
       út) ne építhessen tetszőleges útvonalat. A hiba programozói, nem a kliensé - 500 lesz belőle. */
    if (!isDeviceId(deviceId)) throw new Error("Érvénytelen eszköz-azonosító: a hívó nem validálta.");
    /* A munkamenet-verzió az auth-ból jön (request.tokenVersion), mindig egész szám. Ha egyszer mégsem az, a
       sameSession feltétele csendben mást jelentene - és épp a kijelentkezés-verseny zárja gyengülne. */
    if (!Number.isSafeInteger(tokenVersion)) throw new Error("A munkamenet-verzió nem egész szám: a hívó nem az auth mögül jön.");
    const today = dayOf(now);
    for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        const user = await Users.findOne({_id: userId, ...sameSession(tokenVersion)}, {deviceSecrets: 1}).lean();
        if (user === null) return {revoked: true};
        const {secret, guard, update} = planFor(user.deviceSecrets ?? {}, deviceId, today);
        if (update === null) return {secret};
        const result = await Users.updateOne({_id: userId, ...sameSession(tokenVersion), ...guard}, update);
        if (result.matchedCount === 1) return {secret};
    }
    throw new Error(`Az eszköz-titok írása ${ATTEMPTS} kísérletből sem illeszkedett.`);
}

/* A NAPI SÖPRÉS - a vissza nem térő eszközök lejárt titkai. A fiók saját hívásai lustán takarítanak, de
   egy eszköz, ami soha nem jön vissza (eladott telefon, törölt böngésző-profil), soha nem is hív: a
   titka nélküle örökre az adatbázisban - és minden későbbi mentésben - maradna.

   ZÁR NÉLKÜL FUT, és ez így biztonságos: bejegyzésenként FELTÉTELESEN töröl - csak ha a lejárati napja
   MÉG MINDIG a mainál korábbi. Egy közben megújított vagy újraszületett bejegyzés lejárata már a jövőben
   áll, rá a feltétel nem illeszkedik. Ugyanezért egy külön folyamatba költöztetve is helyes maradna.

   A lejárati napot nézi (egész, és a mainál korábbi). Más alakú bejegyzést a kódunk nem ír; ha mégis
   volna, a fiók saját hívása törli (planFor).

   @returns a törölt bejegyzések száma */
async function sweepExpiredDeviceSecrets(now = Date.now()) {
    const today = dayOf(now);
    let removed = 0;
    // A `for await` kurzoron át, felhasználónként olvas - nem tölti a memóriába az összeset.
    for await (const user of Users.find({deviceSecrets: {$exists: true}}, {deviceSecrets: 1}).lean()) {
        for (const [deviceId, entry] of Object.entries(user.deviceSecrets ?? {})) {
            if (!isDeviceId(deviceId) || !Number.isSafeInteger(entry?.expiresDay) || entry.expiresDay >= today) continue;
            const result = await Users.updateOne(
                {_id: user._id, [`${pathOf(deviceId)}.expiresDay`]: {$lt: today}},
                {$unset: {[pathOf(deviceId)]: ""}});
            removed += result.modifiedCount;
        }
    }
    return removed;
}

/* A SÖPRÉS ÜTEMEZÉSE AZ APP SAJÁT FOLYAMATÁBAN (app.js, az adatbázis-kapcsolat után): egyszer azonnal -
   így egy leállás utáni indulás pótolja a kimaradt napokat -, utána naponta.

   MIÉRT NEM KÜLÖN IDŐZÍTŐ (systemd timer). Egy külön folyamat más kódverziót futtathatna, mint amelyik a
   titkokat kiadja. A folyamaton belül a kettő mindig ugyanaz, és a hiba a `notes` egység naplójába kerül.

   Az időzítő `unref`-elt: a folyamatot nem tartja életben, a leállás nem vár rá.

   Az ISMÉTLŐ alapértelmezett forrása a `setInterval`; a teszt a sajátját adja (mint a rateLimit.js az
   órát), hogy ne kelljen egy napot várni - és ne kelljen a Node kísérleti óra-mockja hozzá. */
function scheduleDeviceSecretSweep({onDone, onError, repeat = setInterval}) {
    const run = () => sweepExpiredDeviceSecrets().then(onDone, onError);
    void run();
    return repeat(run, DAY_MS).unref();
}

module.exports = {deviceSecretFor, sweepExpiredDeviceSecrets, scheduleDeviceSecretSweep, isDeviceId};
