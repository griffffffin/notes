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
   routes.js), tehát egy felhasználó két írásának léptetései nem keverednek. */
const Users = require("./models/users");
const {logError} = require("./log");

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

/* Egy léptetés. A `matchedCount` vizsgálata nem díszítés: ha a felhasználót nem
   találja (törölt fiók), az `updateOne` hiba nélkül, SEMMIT nem csinál — a számláló
   nem mozdul, és a mentés nem tud az írásról. A néma kimaradás helyett hiba. */
async function bump(Model, userId) {
    const result = await Users.updateOne({_id: userId}, {$inc: {["changes." + sectionKey(Model)]: 1}});
    if (result?.matchedCount !== 1) {
        throw new Error(`A változás-számláló léptetése nem talált felhasználót (${result?.matchedCount ?? "?"} egyezés).`);
    }
}

/**
 * Lefuttat egy írást a változás-számláló két léptetése közé (l. a fájl elején, miért
 * kettő).
 *
 * @param Model   a szekció modellje — a számláló kulcsa a nyilatkozatából jön
 * @param userId  a tulajdonos (a tokenből, nem a kérés törzséből)
 * @param work    az írás; a visszatérési értéke a hívóé
 * @returns az írás eredménye; bukásnál az EREDETI hibával utasítódik el
 */
async function countChanges(Model, userId, work) {
    /* Ha ez bukik el, az írás el sem indul: inkább maradjon el a mentés, mint hogy
       egy változás nyom nélkül történjen meg. */
    await bump(Model, userId);
    let result;
    try {
        result = await work();
    } catch (error) {
        /* Az írás FÉLÚTON is elbukhatott (egy többlépéses írásnál az első lépés
           megtörténhetett), tehát a második léptetés itt is jár. A hibája viszont nem
           takarhatja el az eredetit: az mondja meg, mi történt valójában. */
        await bump(Model, userId).catch(() => undefined);
        throw error;
    }
    /* SIKERES írás utáni léptetés hibája NEM buktatja a kérést: az írás megtörtént,
       a nyomát az előző léptetés már rögzítette, a kliens pedig egy hibaüzenetre
       újrapróbálna — egy törlésnél például a már törölt elemre, ami félrevezető hibát
       adna. A naplóba viszont bekerül (a journal a hibakövető). */
    await bump(Model, userId).catch((error) => logError("A változás-számláló utólagos léptetése", error));
    return result;
}

module.exports = {countChanges, sectionKey};
