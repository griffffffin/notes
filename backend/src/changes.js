/* A FELHASZNÁLÓ SZEKCIÓNKÉNTI VÁLTOZÁS-SZÁMLÁLÓJA — minden elem-írás lépteti, a
   törlés is.

   MIÉRT KELL. A napi mentés (scripts/daily-export.js) eddig az elemek updatedAt-jéből
   döntötte el, volt-e változás az előző napon. Egy esetet ez nem látott: a TÖRLÉST,
   ami senkit nem tol el. A törölt elem nincs többé, az időbélyegét nincs honnan
   olvasni, és ha a szomszédait sem kellett eltolni (sűrű sorszámozásnál a lista
   UTOLSÓ elemének törlése), akkor aznap semmi nem változott, amit a mentés
   észrevehetett volna — a mentés kimaradt, és a következőig a törölt elemet őrizte.
   A ritka sorszámozással (E2EE.md 6.3/D1) a törlés SOHA nem tol el senkit, tehát ez
   a rés minden törlésre kiterjedne.

   A számláló ezért nem az elemeken él, hanem a FELHASZNÁLÓN: szekciónként egy szám
   (`users.changes.<szekció>`), amit minden írás léptet. A mentés azt nézi, mozdult-e
   a legutóbb mentett értékhez képest. Ez óra-független is (a Pi-nek nincs
   akkumulátoros órája), és egy kimaradt éjszakai futás sem veszít el semmit: a
   számláló addig „mozdult" marad, amíg egy mentés el nem viszi.

   MIÉRT AZ ÍRÁS ELŐTT ÉS UTÁN IS. Az elem és a számláló két külön dokumentum, és
   tranzakció nincs (mérve: a FerretDB v2 a `commitTransaction`-t sem ismeri) — a
   kettő nem írható egyszerre. A két léptetés két KÜLÖNBÖZŐ rést zár:

     - az UTÁNA léptetés: ha a mentés épp akkor fut, amikor az írás célba ér, a
       mentés olyan számláló-értéket rögzíthet, amihez tartozó pillanatképből az írás
       még kimaradt. Az írás UTÁNI léptetés ezt az értéket elavulttá teszi, tehát a
       következő mentés újra lefut;
     - az ELŐTTE léptetés: ha az írás sikerül, de az utána következő léptetés
       elbukik, a változás nyoma így is megvan.

   Csak a kettő EGYÜTTES bekövetkezése marad rés (a mentés az írással egy időben fut,
   ÉS a második léptetés elbukik) — tranzakció nélkül ennél szűkebbre nem zárható.

   A ZÁR ALATT fut: a sorszámot érintő írások a serializePerUser mögött állnak (l.
   routes.js), tehát egy felhasználó két írásának léptetései nem keverednek.

   A SZÁMLÁLÓ ÉRTÉKE A DOKUMENTUM VÁLTOZÁS-JELE IS (`seq`, E2EE.md 6.4). Az ELSŐ léptetés
   után kapott érték kerül az írt dokumentumra: így minden írás egy, a felhasználó
   szekciójában EGYEDI és NÖVEKVŐ számot hagy maga után, és a szinkron („mi változott X óta?")
   pontosan erre kérdez. Ez váltja le az elemenkénti `updatedAt`-et (D7): óra nem kell hozzá
   (a Pi-nek nincs akkumulátoros órája), és az adatbázis-dumpból nem olvasható ki, MIKOR
   szerkesztettek egy elemet — csak az írások egymáshoz képesti sorrendje. A második léptetés
   értéke nem kerül sehova: az csak a mentés-protokollé (l. fent). */
const Users = require("./models/users");
const {logError} = require("./log");
// A seq érvényes értéke — a modellek validátora is ugyanezt kérdezi (seq.js).
const {isValidSeq} = require("./seq");
// A törlés könyvelése (sírkő, korlát) — a félbemaradt törlések befejezéséhez (l. lent).
const {completeDeletion, pendingKey} = require("./deletions");
// A számlálók vízjele a DB-n kívül — a visszaállítás felismerése (counterWatermark.js).
const watermark = require("./watermark");

/* A számláló KULCSA a szekció neve — az, amit a modell a napi mentésnek nyilatkozik
   magáról (Model.exportName, l. scripts/exportSections.js). Ugyanaz a név, amivel a
   mentés-fájl is készül, tehát a mentés a saját szekciójának számlálóját ugyanezen a
   kulcson találja meg — egy második, kézzel karbantartott névlista nem kell.

   A nem-szekció modell (users: `null`) vagy a hiányzó név itt HIBA, nem néma
   kihagyás: egy `changes.undefined` kulcs egy olyan számlálót léptetne, amit soha
   senki nem olvas, és a mentés nem tudna az írásról. */
function sectionKey(Model) {
    const name = Model.exportName;
    if (typeof name !== "string" || name.trim() === "") {
        throw new Error(`A(z) ${Model.modelName ?? "névtelen"} modell nem szekció (nincs exportName), ` +
            "a változás-számlálója nem léptethető.");
    }
    return name;
}

/* Egy léptetés `amount`-tal — és a számláló ÚJ értéke. A növelés és a kiolvasás EGY parancs
   (findOneAndUpdate), nem egy olvasás és egy külön írás, amik közé egy másik léptetés
   beékelődhetne; egy felhasználó léptetései ráadásul a zár alatt amúgy is egymás után futnak
   (l. fent).

   A null eredmény vizsgálata nem díszítés: ha a felhasználót nem találja (törölt fiók), a
   parancs hiba nélkül, SEMMIT nem csinál — a számláló nem mozdul, a mentés nem tud az írásról,
   és seq sincs. A néma kimaradás helyett hiba. A visszakapott érték is ellenőrzött: egy sérült
   (nem szám) számláló ne kerülhessen seq-ként egy dokumentumra.

   Az `extra` a szándék-napló írása (`$set`/`$unset` a `pendingDeletes`-en): UGYANABBAN az atomi
   parancsban, mint a léptetés — a törlés szándéka így pontosan akkor kerül fel, amikor a seq-je
   megszületik. A válasz a felhasználó függő törléseit is visszaadja (a kulcsaikat). */
async function bump(Model, userId, amount = 1, extra = {}) {
    const key = sectionKey(Model);
    const user = await Users.findOneAndUpdate({_id: userId}, {$inc: {["changes." + key]: amount}, ...extra},
        {new: true, projection: {changes: 1, pendingDeletes: 1}, lean: true});
    if (user === null || user === undefined) {
        throw new Error("A változás-számláló léptetése nem talált felhasználót.");
    }
    const value = user.changes?.[key];
    if (!isValidSeq(value)) throw new Error(`A változás-számláló értéke érvénytelen (${typeof value}).`);
    /* A vízjel MINDEN léptetést lát: ha az új érték nem nagyobb a valaha látottnál, az adatbázis
       visszaesett (visszaállítás), és a szekció szinkron-generációja forog (counterWatermark.js). */
    await watermark.observe(userId, key, value, {written: true});
    return {value, pending: Object.keys(user.pendingDeletes ?? {})};
}

/* A szándék-napló bejegyzéseinek kivétele — üres listára üres frissítés (egy üres `$unset`
   operátort nem küldünk). */
const clearing = (entries) =>
    (entries.length === 0 ? {} : {$unset: Object.fromEntries(entries.map((entry) => ["pendingDeletes." + entry, ""]))});

/**
 * Lefuttat egy írást a változás-számláló két léptetése közé (l. a fájl elején, miért
 * kettő), és átadja neki a változás-jelét.
 *
 * A SZÁNDÉK-NAPLÓ (l. deletions.js). Egy törlés (`deleting`: az elem azonosítója) az első
 * léptetéssel együtt feljegyzi magát, és csak a SIKERES írás utáni léptetés veszi ki. Ha
 * félbeszakad, a bejegyzés megmarad — és a felhasználó KÖVETKEZŐ, ugyanebben a szekcióban
 * futó írása (bármelyik: létrehozás, módosítás, átsorolás, törlés) a saját munkája ELŐTT
 * befejezi, friss seq-kel: így az az eszköz is megkapja a sírkövet, amelyiknek a kurzora az
 * eredeti seq-en már túlment. Más szekció bejegyzéséhez nem nyúl (annak a modelljét nem ismeri;
 * azt a saját szekciójának következő írása fejezi be).
 *
 * Az írás egy objektumot kap: `seq` az első léptetés értéke — ezt írja a dokumentumra —,
 * `reserve(count)` pedig további `count` darab SAJÁT seq-et foglal egyetlen léptetéssel, és
 * az elsőt adja vissza (a többi utána sorban). Ez a több dokumentumot érintő írásé (az
 * újraosztás, ordering.js): ott minden dokumentum saját értéket kap, hogy a szinkron kurzora
 * egyetlen szám maradhasson (E2EE.md 6.4). A foglalás a hívótól jön, nem importból: így az
 * ordering.js nem függ a felhasználó-modelltől, és adatbázis nélkül tesztelhető.
 *
 * @param Model   a szekció modellje — a számláló kulcsa a nyilatkozatából jön
 * @param userId  a tulajdonos (a tokenből, nem a kérés törzséből)
 * @param work    az írás: ({seq, reserve}) => ígéret; a visszatérési értéke a hívóé
 * @param options.deleting  törlésnél a törölt elem azonosítója (a szándék-naplóhoz)
 * @returns az írás eredménye; bukásnál az EREDETI hibával utasítódik el
 */
async function countChanges(Model, userId, work, {deleting = null} = {}) {
    const section = sectionKey(Model);
    const intent = deleting === null ? null : pendingKey(section, deleting);
    /* Ha ez bukik el, az írás el sem indul: inkább maradjon el a mentés, mint hogy
       egy változás nyom nélkül történjen meg. */
    const first = await bump(Model, userId, 1, intent === null ? {} : {$set: {["pendingDeletes." + intent]: true}});
    const seq = first.value;
    const reserve = async (count) => {
        /* Csak pozitív egész darab: a 0 vagy a tört semmit nem foglalna, mégis „első" értéket
           adna vissza — egy hívói hiba így hangos, nem egy fel nem foglalt seq. */
        if (!Number.isSafeInteger(count) || count < 1) throw new Error(`Érvénytelen seq-foglalás: ${count}.`);
        return (await bump(Model, userId, count)).value - count + 1;
    };
    /* Ennek a szekciónak a KORÁBBAN félbemaradt törlései (a mostani saját bejegyzésén kívül). */
    const unfinished = first.pending.filter((entry) => entry !== intent && entry.startsWith(section + ":"));
    const finished = [];
    let result;
    try {
        for (const entry of unfinished) {
            await completeDeletion(Model, section, userId, entry.slice(section.length + 1), await reserve(1));
            finished.push(entry);
        }
        result = await work({seq, reserve});
    } catch (error) {
        /* Az írás FÉLÚTON is elbukhatott (egy többlépéses írásnál az első lépés
           megtörténhetett), tehát a második léptetés itt is jár — és kiveszi a már befejezett
           régi bejegyzéseket, a MOSTANIT viszont nem: az épp félbemaradt, a következő írás
           fejezi be. A hibája nem takarhatja el az eredetit: az mondja meg, mi történt. */
        await bump(Model, userId, 1, clearing(finished)).catch(() => undefined);
        throw error;
    }
    /* SIKERES írás utáni léptetés hibája NEM buktatja a kérést: az írás megtörtént,
       a nyomát az előző léptetés már rögzítette, a kliens pedig egy hibaüzenetre
       újrapróbálna — egy törlésnél például a már törölt elemre, ami félrevezető hibát
       adna. A naplóba viszont bekerül (a journal a hibakövető). Ha elbukik, a szándék-napló
       bejegyzései bent maradnak — a következő írás ismételten „befejezi" őket, ami ugyanazt az
       állapotot adja (és a sírkövet friss seq-kel újra kiadja — fölösleges, de nem hiba). */
    await bump(Model, userId, 1, clearing(intent === null ? finished : [...finished, intent]))
        .catch((error) => logError("A változás-számláló utólagos léptetése", error));
    return result;
}

module.exports = {countChanges, sectionKey};
