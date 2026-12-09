# E2EE - végpontok közötti titkosítás terve

A tartalom (jegyzet, idézet, film, to-do…) úgy tárolódjon a szerveren, hogy a
**szerver a nyílt szöveget soha ne lássa**. Ez a `notes` „megfigyelés-mentes"
pozicionálásának belépője. Ez a dokumentum a
megvalósítás terve; a fázisok külön menetekben, teszttel és mutáció-próbával mennek.

> **Állapot (2026-12-09):** F1 (kriptó-mag, beiratkozás/feloldás, quotes-boríték), F2 (offline
> mentés-visszafejtő + beiratkozás-mentés), F3-0 (ritka sorszám) és F3a (backend-szinkron) KÉSZ
> és commitolva, NEM élesítve. Folyamatban az **F3b** (kliens-szinkron + helyi tár): kész az
> F3b-0 (böngésző-szintű, csak helyben záró tétlenség), az F3b-1 (eszköz-titok), és az F3b-2-ből
> a helyi kulcsok (HKDF), az eszköz-titok kliense, a tiszta mag a memória-tárral, valamint a
> titkosított IndexedDB-tár a nyitójával és a részleges betöltéssel (egy lap csak azt olvassa
> újra, amit egy másik lap változtatott; Chromiumban, Firefoxban és WebKitben tesztelve), és a
> kulcsbájtok felülírása a munkamenet végén, valamint hogy a lapok egymásnak a kulcsot csak
> titkosítva adják át; az F3b-2-ből hátra van a folyamatváltás minden kijelentkezéskor és a helyi
> tár törlése a teljes kilépéskor, utána a szinkron-motor (F3b-3) jön (6.6). Az F4 előtt a to-do
> is E2EE-t kap (9.). Az **élesítés a
> HTTPS-en múlik** (l. lent), de a HTTPS ingyenes, nem a fizetős domainen. A repó angol
> README-je ugyanezt az állapotot mutatja: a kettő együtt mozog.

## 1. Fenyegetésmodell - mit ad hozzá, mit NEM

**Amit a mai állapot már fed** (nem itt oldjuk meg): a *kikapcsolt* gépről ellopott
lemez (LUKS), a hálózati lehallgatás (a HTTPS után), az XSS (CSP + HttpOnly token), a
kliens lemezén fekvő piszkozat (piszkozat-titkosítás).

**Amit az E2EE tesz hozzá:** a **futó szerver** és a **szerver-oldali szivárgás** (DB-dump,
VPS-szolgáltató memória-hozzáférése) ellen véd. Ezután a szerver csak **titkosított blobot
+ nyílt metaadatot** lát.

**Amit az E2EE NEM fed, és ki kell mondani:**
- **Metaadat-szivárgás** - a szerver látja a szekciónkénti elemszámot, a sorrend-pozíciókat,
  a borítékok méretét, a `seq`-et (az írások SORRENDJÉT és SZÁMÁT), és a sírkövekből a
  legutóbbi legfeljebb 1000 törlés tényét (l. 4. szakasz). Az elemenkénti IDŐ az F3a óta nincs
  az adatbázisban: az `_id` véletlen (6.3/D6), az `updatedAt` kivezetve (6.3/D7) - a futó
  szerver az írások idejét persze látja. Ez durva mintázat, soha nem tartalom, de mintázat.
- **Jelszóvesztés = TELJES adatvesztés.** Nincs helyreállító kulcs (a user döntése,
  2026-09-18). A jelszó az egyetlen út a mesterkulcshoz - ha elveszik, a tartalom
  visszafejthetetlen. ⚠ A **termék indulása előtt újra kell nézni** (fizető ügyfélnél ez
  support-katasztrófa és lemorzsolódás).
- **Kliens-oldali kompromittálás** (XSS, rosszindulatú kiterjesztés) - az XSS a
  memóriában élő mesterkulcsot úgyis látja. Ezért kötelező a HTTPS (kód-integritás) és a
  szigorú CSP (már él).
- **A készülék saját lemez-írásai és szolgáltatásai.** A cél az, hogy a titkosítás a
  védtelen készüléken is teljes legyen, ne csak a lemeztitkosítottakon. Ezért amit a böngésző
  a mi tudtunk nélkül lemezre ír vagy kiküld, és amit egy lap kikapcsolhat, azt kikapcsoljuk,
  a kényelem rovására is (a user elve, 2026-10-23: „a biztonság az elsődleges", „ne küldjünk
  semmilyen adatot harmadik félnek"):
  - **munkamenet-visszaállítás**: a Chrome a mezők tartalmát nyíltan a profil `Sessions`
    mappájába írja, a kitörölt szöveget is - és a szem-ikonnal láthatóvá tett JELSZÓT is (MÉRVE,
    Chrome) → minden form `autocomplete="off"`, a belépési és a feloldó is. A jelszókezelőt
    ez nem zavarja (a Chrome jelszómezőn szándékosan figyelmen kívül hagyja), a mezők pedig
    megmondják neki, melyik a név, a meglévő és az új jelszó: a form `off`-ja erősebb ezeknél a
    jelzéseknél (MÉRVE), az új jelszónál pedig a jelszókezelő erős jelszót ajánlhat;
  - **Android-billentyűzet**: szójavaslat és autokorrekció → a mezők saját `autocomplete` és
    `autocorrect="off"` attribútuma (a form attribútumát a Chrome ehhez nem nézi);
  - **helyesírás-ellenőrzés** (a bővített változata a szöveget a Google-nak küldi),
    **fordítás** (a lap szövegét küldené), **írássegéd** → az egész appra kikapcsolva
    (`index.html`: `spellcheck`, `translate`, `writingsuggestions` és a `notranslate`-meta).

  Ami weblapból NEM kapcsolható ki, az a készülék védelmén múlik:
  - **swap és hibernálás**: a kilapozott memória - benne a kulcs és a megjelenített tartalom -
    titkosítatlan lemezen olvasható, és a felszabadított hely sem törlődik. Böngésző-API nincs
    rá (natív appban is csak kis pufferek rögzíthetők). A védelem az operációs rendszer
    titkosított swapje: macOS-en mindig; az AOSP a zram háttér-fájlját bootonként új kulccsal
    titkosítja (a gyártói változatokat nem ellenőriztük); Windowson a BitLocker vagy az
    eszköztitkosítás; Linuxon a LUKS vagy a zram. Az app a maga részéről nem ír titkot tartós
    tárba, és tétlenségnél zár (6.5);
  - **a billentyűzet tanulása** (személyes szótár, akár felhős szinkronnal): lapból nem
    tiltható; natív burokban a `IME_FLAG_NO_PERSONALIZED_LEARNING` igen (NATIV-APP.md);
  - **képernyőkép, feladatváltó-pillanatkép, lap-bélyegkép**: az Android az app-váltó képét,
    a Chromium a saját tervdokumentuma és közösségi jelentések szerint a lapváltó bélyegképét is
    lemezre írhatja, privát módban is - a megjelenített, visszafejtett tartalom KÉPÉT. Tiltani csak
    natív app tudja (`FLAG_SECURE`, NATIV-APP.md); a weblap annyit tehet, hogy elrejtéskor azonnal
    kitakarja a tartalmat (6.3), így a később készülő kép már a takarót mutatja. Root nélkül is
    ellenőrizhető, szemmel: amit az app-váltó és a Chrome lapráccsa mutat, az a pillanatkép.
    Asztalon a Windows Recall képernyőképeiből a felhasználó zárhatja ki az oldalt (a
    szűrőlistájával); weblap tudomásunk szerint nem kérheti ki magát;
  - **az alvó gép memóriája**: alvás alatt semmilyen kód nem fut, a kulcsot tehát csak ELŐTTE
    lehet eldobni (6.3: a lap elrejtésekor és - ahol a böngésző jelzi - a képernyőzárkor); ahol
    egyik jelzés sem jön, a kulcs az alvás alatt a memóriában marad. A végső védelem az operációs
    rendszeré (hibernálás titkosított lemezre, memóriatitkosítás), natív appban az OS
    alvás-eseménye (NATIV-APP.md);
  - **a vágólap**: ami az appból kimásolódik, a rendszer vágólapjára (és a billentyűzet vagy az
    operációs rendszer vágólap-előzményébe, akár felhős szinkronjába) kerül, a titkosításunkon
    kívül;
  - **a böngészési előzmények**: a böngésző minden meglátogatott címet a profiljába ír, azt is,
    amit az app oldalbetöltés nélkül vált (MÉRVE, Chrome, friss profil: a `pushState`-tel
    nyitott `/quotes/update/<id>` és `/to-dos/category/<név>` bekerült a History adatbázisba); a
    Chromium alapból 90 napig őrzi, és a Chrome-szinkron, ha be van kapcsolva, a Google-hoz is
    elviszi. A címekben a szekció neve, a to-do kategóriák és színek neve, valamint a megnyitott
    elemek azonosítója áll, a tartalom nem. Lapból nem tiltható; a privát ablak nem ír előzményt;
  - a Chrome **AI-alapú előzmény-keresése**, ha a felhasználó bekapcsolja, a látott oldalak
    szövegéből részleteket tárol a profilban; lap-szintű tiltását nem találtuk, és titkosítani
    sem lehet előle, mert a végpont maga a böngésző: amit a felhasználó olvas, azt a böngésző
    rajzolja ki (a vászonra rajzolás vagy az összekevert betűtípus nem titkosítás, és a
    képernyőolvasót, a másolást és a keresést rontaná el);
  - a felhasználó saját választásai: bővítmények, jelszókezelő-szinkron, felhős billentyűzet,
    összeomlás-jelentések.

  Amit maga az app hagy NYÍLTAN a lemezen (a localStorage-ban): az utolsó megnyitott szekció
  útját (`lastSection`, hogy a gyökér oda nyíljon), és amíg egy sikertelen mentés piszkozata él,
  a piszkozat kulcsát, ami a szekció nevét és az elem azonosítóját tartalmazza
  (`notes-draft:quotes:<id>`; maga a piszkozat titkosított). Ezek ugyanazt árulják el, mint a
  fenti előzmények, csak a törlésüket nem követik.

## 2. Élesítés-előfeltétel: HTTPS (ingyen), NEM a fizetős domain

Az E2EE HTTP-n **díszlet**: egy aktív MITM nem a titkosítást töri, hanem **kicseréli a
titkosító JS-t**, és az kiküldi neki a kulcsot/nyílt szöveget. Ezért a HTTPS (biztonságos
kontextus) az élesítés kemény feltétele.

**De a HTTPS ingyen megvan a fizetős domain előtt:** ingyenes aldomain
(deSEC.io `*.dedyn.io` vagy DuckDNS) + Let's Encrypt **DNS-01** kihívással. A DNS-01 csak
azt bizonyítja, hogy miénk a név (ideiglenes TXT-rekord), **portot nem nyit**; az `A`
rekord a szerver WireGuard-címére mutat, tehát az elérés VPN-only marad, a böngésző
mégis biztonságos kontextust lát. **A fizetős, márkás domain a termék legvégső lépése.**

**Eldöntve (2026-10-21): ingyenes aldomain + Let's Encrypt DNS-01.** A másik ingyenes
út, egy saját tanúsítvány-kiadó IP-címre szóló tanúsítvánnyal, domain nélkül: a titkosításban
nem erősebb (mindkettő ugyanaz a TLS), a gyökerét minden eszközre telepíteni kellene, a kulcsa
névkorlát nélkül bármely oldal hamisítására alkalmas az eszközeinken, és nem vezet tovább sem
egy későbbi fizetős domainre, sem a netre. A DNS-szolgáltató így megbízott fél lesz: CAA-rekord
(csak a Let's Encrypt adhat ki), a tanúsítvány-naplók figyelése és szűkített API-token fogja.

## 3. Kulcs-hierarchia - a terv szíve

Három szint, a bevett minta (Proton, Standard Notes). Ez oldja fel a passkey-ütközést és
teszi olcsóvá a hitelesítés-cserét.

| Szint | Mi ez | Hol él | Ki látja |
|------|-------|--------|----------|
| **MK** (master key) | 32 bájt véletlen; ezzel titkosul MINDEN tartalom | csak a kliens memóriájában, feloldás után | soha senki más |
| **KEK** (key-encryption key) | `HKDF(S, "kek")`, ahol `S = Argon2id(jelszó, salt)` | pillanatnyilag a kliensen | senki |
| **hitelesítő kulcs** | `HKDF(S, "auth")` - a KEK-től független HKDF-cél | a kliens számolja, belépéskor küldi | a szerver: ezt és a lassú hash-ét, a jelszót és a KEK-et soha |
| **wrapped-MK** | `AES-256-GCM(KEK, MK)` | a szerveren, a user-rekordban | a szerver - de csak a *becsomagolt* alakot, és csak friss hitelesítés után adja ki |

A KEK és a hitelesítő kulcs szétválasztása F4-ELŐFELTÉTEL (11.).

**Fogalmak:**
- **KDF** - jelszóból (kitalálható) csinál kulcsot úgy, hogy lassú és memória-igényes
  legyen. Ez az **Argon2id** (a KLIENSEN, WASM-mel - `hash-wasm`). Ez más, mint a
  szerveroldali argon2id-hash: az a hitelesítő kulcsot ellenőrzi, ez kulcsot származtat.
- **HKDF** - egy erős titokból több, egymástól független kulcsot csinál (a „cél" címkéje
  szerint). Itt az Argon2id-kimenetből a KEK-et és a hitelesítő kulcsot: az egyikből a másik nem
  számolható, ezért a szerver, amelyik a hitelesítő kulcsot látja, a KEK-hez nem jut hozzá.
- **AEAD** - titkosítás, ami hitelesít is (a `decrypt` hibát dob, ha a ciphertexthez
  nyúltak). Ez az **AES-256-GCM**, a `@noble/ciphers`-ből - MÁR a bundle-ben a
  piszkozat-menetből, tehát a tartalom-titkosítás nem hoz új függőséget, csak a KDF.

**Regisztráció:** a kliens generál egy véletlen MK-t és egy saltot, a jelszóból Argon2id-vel
`S`-t, abból HKDF-fel a KEK-et és a hitelesítő kulcsot számolja, és a szervernek a
`wrapped-MK`-t, a saltot, az Argon2-paramétereket és a hitelesítő kulcsot küldi. A szerver az
MK-t, a jelszót és a KEK-et soha nem látja. A jelszó erősségét (hossz, kis- és nagybetű, szám,
a névvel való egyezés, a 10 000 soros gyakori-jelszó-lista) ezért a KLIENS ellenőrzi: a szerver
nem látja a jelszót, tehát kikényszeríteni sem tudja - egy módosított kliens csak a saját fiókját
gyengítheti. A lista 94 KB, csak a regisztrációs oldal tölti be.

**Belépés (feloldás):** a kliens előbb elkéri a név saltját és Argon2-paramétereit
(előbelépés). Ismeretlen névre is STABIL álsót kap (a név HMAC-je egy szerver-titokkal),
azonos alakú válasszal és időzítéssel, különben a válasz elárulná, létezik-e a fiók; a végpont
publikus, tehát korlátozott. A só és a paraméterek önmagukban nem adnak próbálgatási
lehetőséget: nincs mihez mérni a tippet. A kliens `S`-t, a KEK-et és a hitelesítő kulcsot
számolja, a hitelesítő kulcsot elküldi; a szerver ellenőrzi (IP- és fiók-korláttal), és CSAK
EKKOR adja vissza a `wrapped-MK`-t. A kliens kicsomagolja az MK-t, és **memóriában tartja**
(modul-szintű változó, mint ma a piszkozat-kulcs).

**Kulcsanyag csak friss hitelesítés után.** A `wrapped-MK`-t és a saltot a szerver csak egy
MOST ellenőrzött hitelesítés válaszaként adja ki (hitelesítő kulcs, később passkey-aláírás), egy
puszta sütire soha: a „ki van belépve" válasz (`/me`) csak a nevet és egy „be van iratkozva"
jelzőt ad. Különben aki egy élő munkamenetű gépet megszerez, a becsomagolt MK-t egyetlen
kéréssel hazavihetné, és a saját gépén, korlát nélkül próbálgathatna jelszót (offline
kitalálás); így csak a szerveren át, korlátozva próbálkozhat. A zár-képernyő ezért a szerver felé
menő belépés (a nevet a munkamenetből tudja, csak a jelszót kéri), nem helyi kicsomagolás. Őre
egy teszt: süti-alapú válasz soha nem ad kulcsanyagot.

**Miért old ez fel mindent:**
- **Passkey** (később): egy MÁSODIK `wrapped-MK`, a WebAuthn
  PRF-titokból származtatott KEK-kel. Ugyanaz az MK, párhuzamos becsomagolás - nincs
  újratitkosítás. Ezért marad az MK-indirekció akkor is, ha most nincs jelszóváltás.
- **Jelszóváltás** (ma nincs, de ha lesz): csak az MK-t csomagoljuk újra az új KEK-kel, a
  **tartalmat nem** kell újratitkosítani.

## 4. Boríték-séma - a drágán visszavonható döntés

Ezt az éles, már titkosított adaton migrálni drága → most kell eldönteni, amíg a DB kicsi.
Elv: **a lehető legkevesebb maradjon nyílt, de ne törjön funkció, és ne csináljunk
fölösleges bonyolítást.**

**Séma (idézet-példa; a többi szekció analóg) - a megvalósult alak (F3a, 2026-10-20):**

```
{
  _id,          // NYÍLT - 12 véletlen bájt, a kliens adja (D6); sem időt, sem tartalmat nem árul
  user,         // NYÍLT - tulajdon (a többbérlős szűrők ezen mennek)
  order,        // NYÍLT - ritka sorszám (D1), a sorrend
  seq,          // NYÍLT - a szekció változás-számlálója az elem utolsó írásakor (D7, 6.4)
  ciphertext,   // "e2ee1.<IV, 12 B>.<titkos rész + 16 B GCM-címke>" (base64) - TITKOS:
                //   { quote, author, fontSize, createdAt, category/genre, taskOrder… }
}
```

A szekció NEM mező, hanem a gyűjtemény (szekciónként külön tábla); a GCM IV-je a boríték
része, nem külön oszlop; az `updatedAt` kivezetve (D7). A szerver a borítékot íráskor SZIGORÚAN
ellenőrzi (formátum, kanonikus base64, pontos IV-hossz, legalább egy címkényi titkos rész -
`backend/src/e2ee/envelope.js`), de nem értelmezi. **Mellette:** a sírkő-gyűjtemény (`{user,
section, itemId, seq}`, tartalom nélkül, szekciónként legfeljebb 1000), és a felhasználón a
szinkron állapota (számláló, sírkő-padló, generáció, a félbemaradt törlések naplója) - 6.4.

**Miért pont ez a nyílt halmaz - build-drága vs. működés-drága szűrővel** (a user elve,
2026-09-18: ha csak elkészítésben drága elrejteni, de működésben nem, akkor rejtsük el):

- **`createdAt` → a blobba** (elrejtése INGYEN, csak megjelenítés kell hozzá). Nem marad
  nyílt oszlop. ⚠ De az ObjectId-alakú `_id` első 4 bájtja ma ugyanezt az időt hordozza -
  amíg a 6.3/D6 nincs kész, a `createdAt` elrejtése csak látszólagos.
- **`fontSize`, `category`/`genre`, `taskOrder`, minden tartalmi/megjelenítési mező → a
  blobba.** A `genre`/`category` eddig szerver-oldali szűrő volt (`/movies/comedy`) - ez a
  kliensre költözik a keresés-menettel (F3), ott úgyis dekódolt halmazon szűrünk.
- **`updatedAt` → NYÍLT, mert MŰKÖDÉS-drága elrejteni.** A delta-szinkron („mi változott X
  óta") ezen áll; elrejtve minden szinkron a TELJES halmazt letöltené (mobilon, 10k
  elemnél fájó). Ez nem kényelmi k, hanem funkcionális kényszer.
- **Szekciónkénti elemszám → NYÍLT, mert build ÉS működés-drága elrejteni.** Elrejtéséhez
  a szekció-per-collection architektúrát kellene feladni (közös tábla, titkosított
  szekció-címke) VAGY dummy-sorokkal padolni - az utóbbi örökre hízik és szinkronizál.
  Aránytalan.
- **`order` → NYÍLT, alacsony érzékenység.** Elrejtése olcsó build volna, de a kliens
  úgyis helyben rendez, a privátsági nyereség ~0, cserébe kell egy másik nyílt
  lapozás-horgony → fölösleges bonyolítás. Marad nyílt.

**Elfogadott, a fenyegetésmodellben PUBLIKÁLANDÓ szivárgás:** szekciónkénti elemszám +
`order`-pozíciók + a `seq` (az írások sorrendje és száma) + a boríték mérete + a legutóbbi
legfeljebb 1000 törlés ténye (sírkő). Durva mintázat (mennyit, milyen sorrendben), **soha nem
tartalom**. (Az eredeti terv az `updatedAt`-et is ide sorolta - a `seq` után nem kellett, D7.)

**Két kriptó-részlet, teszttel őrizve:**
- **Egyedi nonce** minden titkosításnál (`crypto.getRandomValues`, 96 bit). GCM-nél az IV
  ismétlődése katasztrófa (kiszivárogtatja a hitelesítő kulcsot) - a piszkozat-menetben
  már van rá teszt-minta.
- **AAD (additional authenticated data): `section` + `_id`.** Ez a helyéhez köti a
  ciphertextet: a szerver nem cserélheti ki két elem blobját (swap-támadás) anélkül, hogy a
  `decrypt` el ne hasalna. E2EE-nél a szerver ELLENSÉGES - ezt teszt bizonyítja.
  **A `user` KIMARADT az AAD-ból** (2026-09-22, a bekötés hozta felszínre): a kliens a saját
  Mongo user-id-jét nem ismeri (a szerver szándékosan sosem küldi ki, least-disclosure), és
  nincs is rá szükség - a user-hez-kötést a **per-user mesterkulcs** adja (más felhasználó a
  saját MK-jával eleve nem fejti meg a blobot, a GCM-címke bukik). A same-user és a szekció-
  swapet az `_id` és a `section` fogja; a `user` így redundáns volt ÉS rekonstruálhatatlan.

## 5. Feloldás-életciklus és a RELOAD-probléma (fontos)

A HttpOnly-token menet (kész, `a4774fc`) óta a JS nem tart tartós titkot: a
munkamenetet a szerver-oldali süti tartja, a kliens a piszkozat-kulcsot ma RELOAD után a
szerverről újra-lekéri. **E2EE-nél a szerver az MK-t nem ismeri**, tehát reload / új lap
után az MK eltűnik a memóriából, és **nem pótolható a szerverről** → a felhasználónak
**újra be kell írnia a jelszót a feloldáshoz**.

Ez egy új állapotot hoz: a süti szerint „belépve", de a tartalom „zárolt" (nincs MK) →
kell egy **lock-képernyő**. Ez az E2EE inherens ára a jelenlegi modellben.

**Eldöntve és kész** (`feat(frontend): lock the app after reload and adopt the key across
tabs`): reloadkor **re-prompt** a lock-képernyőn, DE ha egy másik lap már fel van oldva, az új
lap a `BroadcastChannel`-en jelszó nélkül átveszi a kulcsot - a kulcs végig csak memóriában
utazik (a lapok között titkosítva, 6.6 F3b-2), és minden lap bezárása után újra jelszó kell. A `sessionStorage`-ba tett MK elvetve
(laponként külön él, és a tartós tárolás elvét is lazítaná). Az F4-től a lock-képernyő a szerver
felé lép be (3., 11.).

## 6. Keresés, szűrés és szinkron a kliensen (F3 - az élesítés előfeltétele)

Az E2EE megöli a szerveroldali keresést és szűrést (`readSearch`, `readSearchMode`,
`readAuthors`, a genre/category-szűrés): a szerver titkosított blobot lát. Ezek a kliensre
költöznek. **Az élesítés előfeltétele** - a user kérte, hogy „a többi funkció is
működjön": az E2EE-t nem kapcsoljuk be, amíg ez nincs kész.

> **Állapot (2026-10-22):** az **F3-0 KÉSZ** (ritka sorszám + szekciónkénti változás-számláló,
> 6.6); az **F3a kódja KÉSZ** (`seq` minden íráson, sírkő, generáció, `/quotes/sync` - 6.4, 6.6;
> commitolva); az **F3b terve egyeztetve**, az első lépése (F3b-0) kész (6.6); a többi TERV
> három mérési körrel (M0a, M0b, M0c - 6.2). **Eldöntve (✅):**
> ékezet-érzékeny részszöveg-keresés, mint eddig; delta = felhasználónkénti `seq` + sírkő
> + zár alatti szinkron-olvasás + elemszám-riasztó + lap-átfedés (részletek: 6.4); **D1**
> ritka sorszám; **D2** szókincs-index (Web Workerben építve); **D3** O3 + O6, a helyi tár
> életciklusával (6.5); **D4** ablakozás; **D5** JSON + natív base64, tömörítés nélkül
> (a hálózati mérés után újranézve, 6.2 G; a natív dekódolás kész); **D6** véletlen `_id`;
> **D7** `updatedAt` → `seq`; **D8** `persist()` egyszer; + az automatikus zárolás az F4
> elé. A telefonos alapkör és a hálózati szakasz lefutott (6.2 F, G); a maradék: 6.7.
> **Hatókör:** a quotes (ma az egyetlen titkosított szekció) + egy szekció-független
> szinkron-motor, amire a to-do/film E2EE-je később ráül; a 6.3/D1 sorrend-modell MINDEN
> szekciót érint.

### 6.1 Mit kell visszahozni

A `10bb9f0` (`feat(quotes): store quote content end-to-end encrypted`) törölte, a git-
történetből (`10bb9f0~1`) visszahozható, de a forrása a SZERVER helyett a helyi halmaz lesz:

- **navbar-kereső** (`Navbar/quoteSearch`, `quoteSearchState`) a mód-döntéssel: szerző-mód
  (`/quotes/:author`) csak ha `A ∧ ¬S` (A = pontosan egyező szerző, S = a kifejezés
  részletként szerepel egy idézet SZÖVEGÉBEN), különben szöveg-mód (`/quotes/search/:term`);
  `Anonymous` → a névtelenek; Escape ürít; a mező az URL-t tükrözi;
- **szerző-szűrt nézet** a piros akcentus-móddal, **találati nézet**, szerző-LINK a kártyán;
- **szerző-autocomplete** (ghost text, a legutóbb használt szerző - a `createdAt` a blobban
  van, tehát kliens-oldalon ez is megvan);
- húzás szűrt nézetben is.

A SZEMANTIKÁT a törölt backend-tesztek (`readSearch.test.js`, `readSearchMode.test.js`,
`readAuthors.test.js`) rögzítik: részszöveg, kis/nagybetű-független, ékezet-érzékeny, a
kifejezés szélei levágva, a szövegben VAGY a szerzőben. Ezek az esetek a kliens tesztjeibe
költöznek - a viselkedés a régi szerződésből jön vissza, nem emlékezetből.

### 6.2 Mérések (M0a + M0b)

**Felállás.** Determinisztikus próbaadat (a mérőszkriptek a repón kívül élnek), magyaros
szókinccsel, ami **Heaps-törvényt** követ: tő × toldalék, tehát a különböző szóalakok száma
a korpusszal nő, mint egy agglutináló nyelvnél (az M0a fix, 6000 szavas szókincse ezt
alulbecsülte, pedig a token-indexek mérete épp ezen múlik). Három alak: **könyvjelző**
(~130 karakter), **idézet** (p90 ≈ 900 karakter + szerző), **jegyzet** (~2 300 karakter,
bekezdésekkel); 10 000-100 000 elem. Helyszínek:
- **Pi 4, Node 22** - nincs AES-utasítás, tehát a WebCrypto itt pesszimista;
- **Chrome 151, asztali Ryzen 7**, fojtás nélkül (1×) és **4× CPU-fojtással** (≈ közép-
  kategóriás telefon; a WebCrypto és az IndexedDB nem fojtódik, tehát ott optimista);
- **FerretDB v2.7, eldobható adatbázis** (`f3bench_m0b`, a mérés végén törölve; az élő
  adatbázishoz és a `notes.service`-hez nem nyúlt);
- **valódi telefon:** M0c, a mérőlap kész (6.7).

**A) Adatmennyiség (MB)**

| | könyvjelző 50k | idézet 10k | idézet 50k | idézet 100k | jegyzet 10k | jegyzet 50k |
|---|---|---|---|---|---|---|
| nyílt szöveg | 6,6 | 4,7 | 23,4 | 46,7 | 23,1 | 114,5 |
| dróton: JSON + base64 (gzip-pel) | 16,2 (9,9) | 7,7 (5,4) | 38,7 (26,9) | 77,4 (53,9) | 32,4 (24,0) | 162 (120) |
| helyi tartalom-vödrök | 11,3 | 5,8 | 28,8 | 57,5 | 24,1 | 119,6 |
| szókincs-index: nyers / tömörített | 5,2 / 3,4 | 3,5 / 2,4 | 14,5 / 8,8 | 26,9 / 15,6 | 12,9 / 8,0 | 52,3 / 28,4 |
| manifest (azonosító, sorszám, `seq`, vödör) | 2,1 | 0,4 | 2,1 | 4,2 | 0,4 | 2,1 |
| különböző szóalak | 155 e | 117 e | 352 e | 549 e | 358 e | 950 e |

**B) Szerver - FerretDB a Pi-n, idézet-alak**

| | 10 000 elem | 50 000 elem |
|---|---|---|
| a MAI lista-végpont (`find().sort("order")`) | 2,1 s | **14,2 s** |
| **sorszám-eltolás: beszúrás az 1. helyre (= a MAI alapértelmezett létrehozás)** | **12,3 s** | **61,7 s** |
| **törlés a lista elejéről · mozgatás a végéről az elejére** | **13,4 · 13,4 s** | **57,6 · 58,9 s** |
| delta egy eltolás után: sorok · teljes / csak-sorszám | 10 000 · 8,4 / 0,6 MB | 50 000 · 42 / 2,9 MB |
| teljes szinkron, `(seq,_id) >` kulcs-lapozás (`$or`), 1000-es lapok | 3,1 s | 33,1 s |
| teljes szinkron, `seq >` + rendezés + limit (index-tippel is) | - | 29,3 s |
| **teljes szinkron, korlátos `seq`-ablak (1000), rendezés a Node-ban** | - | **10,4 s** |
| kis delta (1-10 sor) · elemszám (`countDocuments`) | 12 ms · 40 ms | 17-24 ms · 99 ms |
| egy írás a zár alatt: számláló `$inc` + az elem írása | 23 + 19 ms | 25 + 20 ms |

A rendezett alakoknál a FerretDB (DocumentDB) a `{user, seq}` indexet használja, de utána
**rendez** (az index sorrendje nem a BSON-rendezésé) - laponként a teljes maradékot, ezért
négyzetes. A korlátos ablak lineáris (~0,2 ms/elem).

**C) Kliens-lánc - Chrome 1× / 4×, idézet-alak**

| | 10 000 | 30 000 | 50 000 |
|---|---|---|---|
| első szinkron: tételes visszafejtés, WebCrypto | 0,23 / 0,82 s | 0,79 / 2,5 s | 1,35 / 3,6 s |
| ugyanez @noble-lel (a mai szinkron út) | 0,51 / 2,0 s | 1,5 / 5,9 s | - |
| szókincs-index építése (EGYSZER eszközönként) | 0,22 / 1,1 s | 0,65 / 3,4 s | 1,3 / 7,1 s |
| **hideg indítás: tételes borítékok (O1)** | 0,25 / 0,71 s | 0,71 / 2,4 s | 1,3 / 3,9 s |
| **hideg indítás: minden vödör visszafejtve** | 0,05 / 0,21 s | 0,17 / 0,66 s | 0,38 / 1,24 s |
| **hideg indítás: index + manifest + 1 vödör** | 0,03 / 0,11 s | 0,13 / 0,27 s | 0,17 / 0,45 s |
| delta: 1 tartalom-változás (1 vödör + manifest írva) | 12 / 98 ms | 21 / 66 ms | 67 / 87 ms |
| IndexedDB-használat (a három alak együtt) | 24 MB | 58 MB | 93 MB |

Jegyzet-alakkal (4×): 10k → „minden vödör" 1,1 s, index 0,37 s; **30k → 3,1 s és 1,4 GB
heap**, index 0,91 s. Könyvjelző 50k (4×): 0,76 s vs 0,22 s.

**D) Keresés - a legrosszabb kifejezés ideje; pontosság**

| | idézet 50k, Pi | idézet 50k, Chrome 4× | jegyzet 30k, Chrome 4× | jegyzet 50k, Pi |
|---|---|---|---|---|
| pásztázás (minden nyílt szöveg a memóriában) | 71 ms | 64 ms | 132 ms | 196 ms |
| szókincs-index, ≥ 3 karakter / „a" | 24 / 78 ms | 19 / 65 ms | 38 / 136 ms | 65 / 217 ms |
| egyezik a pásztázással? | **minden** halmazon, minden kifejezésre (szóközép, több szó, ékezet) | igen | igen | igen |

- **MiniSearch** (token, előtag): idézet 30k-n 12,8 s építés, 200 MB heap, 5,0 s
  visszatöltés, az „a" 1,25 s - és a szóközépi „ság" **0 találat a valódi 15 266 helyett**.
- **Trigram-index:** a nyílt szöveg 2,6-szorosa, MINDIG nyílt szöveges utóellenőrzés kell
  (a trigram-egyezés nem részszöveg-egyezés); idézet 30k-n 11 s / 92 MB heap.
- **FlexSearch, Fuse.js:** az M0a szerint drágább és/vagy szóközépre vak.
- **A szókincs-index delta-rétege:** 1 / 100 / 1000 változás 0,6 / 11 / 130 ms (idézet
  50k, Pi), a lekérdezés +2-5 ms-ot lassul tőle.

**E) Renderelés - a VALÓDI kártyarács (dnd-kit + QuoteCard, visszafejtés a renderben)**

| kártya | első festés 1× / 4× | húzás indulása 1× / 4× | JS-heap | DOM-elem |
|---|---|---|---|---|
| 1 000 | 0,49 / 2,0 s | 0,38 / 1,4 s | 20 MB | 6 200 |
| 2 000 | 0,98 / 3,7 s | 0,90 / 3,1 s | 42 MB | 12 500 |
| 5 000 | 2,4 / 10 s | 2,7 / 12 s | 119 MB | 31 000 |
| 10 000 | 5,3 / 38 s | 8,0 / 34 s | 359 MB | 62 000 |
| 20 000 | 13 / 83 s | 26 / 108 s | 1 046 MB | 123 000 |
| **ablakozva (60 kártya a DOM-ban)** | **0,04 / 0,12 s** | **0,02 / 0,18 s** | - | 300 |

Visszafejtés nélkül (előre visszafejtett szöveggel) a festés ~20-40%-kal rövidebb: a nagy
ár maga a DOM és a dnd-kit, nem a kriptó.

**Célkészülék (a user elve, 2026-10-01):** a MEGJELENÍTÉST elsősorban a user telefonjára
tervezzük (Android, Chrome; 424×942 CSS-pixeles nézet), de MÁS eszközön is jól kell működnie - a
teljesítmény-kereteket ezért a gyengébb eszközökön is ellenőrizzük - valódi gyengébb
telefon NEM kell, elég az utánzás (Chrome CPU-fojtás; a 4× ≈ középkategória). A célkészülék
mérése tehát felső korlát, nem cél. (Az elv a CLAUDE.md „Célkészülék" szakaszában is áll.)

**F) Valódi telefon (M0c) - a célkészülék (felső kategóriás Android, Chrome): az alapkör
2026-10-01-jén, az 50 000 idézet és a 10 000 jegyzet 2026-12-02-án**

| | idézet 10k | idézet 30k | idézet 50k | jegyzet 10k |
|---|---|---|---|---|
| első szinkron: tételes visszafejtés (WebCrypto / @noble) | 0,58 / 0,63 s | 1,55 s / - | 8,1 s (l. lent) / - | 0,48 s / - |
| szókincs-index építése | 0,36 s | 1,09 s | 2,2 s | 1,9 s |
| hideg indítás: tételes / minden vödör / index | 0,28 / 0,06 / 0,03 s | 1,54 / 0,20 / 0,08 s | 1,54 / 0,43 / 0,09 s | 1,14 / 0,38 / 0,08 s |
| keresés, legrosszabb: pásztázás / index | 4,4 / 5,7 ms | 13 / 13 ms | 23 / 18 ms | 15 / 21 ms |
| IndexedDB-írás: vödrök / tételes | 0,05 / 1,2 s | 0,20 / 3,6 s | 0,15 / 5,5 s | 0,07 / 1,4 s |

Renderelés: 1 000 kártya 0,48 s festés / 0,43 s húzás-indulás; 2 000: 1,2 / 0,70 s;
**5 000: 3,4 / 2,8 s; ablakozva 0,07 / 0,04 s.** Ez a telefon felső kategóriás: a 4×-es
fojtásnál jóval gyorsabb, a lánc lépései az asztali 1× 0,6-2,5-szörösei. A következtetéseken
nem változtat; a D2-nél viszont kimondandó, hogy EZEN a telefonon, idézet-alakkal 30 000-ig a
pásztázós indítás is gyors (0,2 s) - az index előnye a jegyzet-alaknál, 50 000 fölött, gyengébb
eszközön és a memóriában jelentkezik. (A `persist()`/kvóta a claude.ai-keretben nem mérvadó.)

**Az 50 000 idézet és a 10 000 jegyzet (2026-12-02)** ezt a képet erősíti: a pásztázós indítás
0,43, illetve 0,38 s, a legrosszabb keresés index nélkül is 25 ms alatt marad, az index építése
(2,2, illetve 1,9 s) pedig a Workerben (D2) a felületet nem akasztja. A valódi tár hideg
betöltése ugyanezen a telefonon 0,48 s (6.6 F3b-2): ez a „minden vödör" sor párja. **A tételes
visszafejtés 8,1 s-a nem a kriptó ára:** ugyanez a munka ugyanebben a futásban, a tételes hideg
indításban, IndexedDB-olvasással együtt 1,5 s volt. A valószínű ok a mérőlap memóriája abban a
pillanatban - a generált adat, a 42 MB-os drót-szöveg és a feldolgozott sorok egyszerre élnek, a
lap kupaca később is 436 MB -, de ez feltevés, nem mérés. A valódi szinkron laponként dolgozik,
és a lapot utána eldobja; a valódi első szinkront az F3b-5 méri, a kupac csúcsával együtt.

**G) Hálózat - az első szinkron átviteli formái (M0c, 2026-10-05)**

Adatbázis nélküli mérő-szerver a Pi-n (a mérőszkriptek a repón kívül élnek): 50 000 idézet
valós méretű, véletlen bájtos borítékkal (a méret a valódi tartalom-JSON-é + 16 bájt GCM-
címke), véletlen `_id`-vel (D6) és ritka `order`-rel; 1000 elemes oldalak (6.4), 50 kérés
egymás után, ahogy a kliens kérné. Négy forma, körönként váltakozó sorrendben, 3 körben:
- `json` - a mai terv: JSON, a boríték base64-szövegként (`"e2ee1.<iv>.<ct>"`);
- `bin` - teljesen bináris keret: elemenként fix mezők (`_id`, `seq`, `order`, IV, hossz) +
  a nyers titkos bájtok;
- `hyb` - JSON-fej (`_id`, `seq`, `order`, hossz) + a nyers bájtok egymás után; a szerkezetet
  így továbbra is séma (valibot) ellenőrzi, csak a base64 esik ki;
- `json+gz` - a `json` menet közbeni gzippel (6-os szint, folyamként, mint az Express
  `compression`-je);
- és `bin+db`: a `bin`, oldalanként 208 ms szerver-várakozással (= a FerretDB-olvasás mért
  ideje, B tábla: 10,4 s / 50k).

A kliens a letöltést (fetch → bájtok) és a feldolgozást külön méri; a base64-et az app VALÓDI
`base64ToBytes`-ával és a natív `Uint8Array.fromBase64`-gyel is (a Chrome 151 és 153 tudja).

| | json | bin | hyb | json+gz |
|---|---|---|---|---|
| dróton (MB) | 42,2 | **30,0** (−29%) | **32,0** (−24%) | 30,2 (−28%) |
| a Pi CPU-ja kérésenként (1000 elem) | 15 ms | 15 ms | 15 ms | **117 ms** |
| gzip 1 / 6 / 9 után (MB, letöltés nélkül) | 30,3 / 30,2 / 30,2 | 29,8 (×0,99) | 29,8 (×0,93) | - |

A gzip a base64-szövegen ~28%-ot nyer, vagyis nagyjából a base64 +33%-os többletét veszi
vissza - ugyanazt, amit a bináris keretezés CPU nélkül ad; a bináris formán semmit nem nyer,
a hibriden 7%-ot. A gzip ára a Pi-n folyamként ~120 ms/MB nyers adat (egyben, `gzipSync`-kel
73-82 ms/MB), 50 000 idézetnél ~5 s CPU szinkrononként. (A JSON-méret azért nagyobb, mint az
A tábla 38,7 MB-ja, mert ott a boríték a tartalom egy szűkebb alakjából méreteződött;
itt a valódi tartalom-JSON-ból, `createdAt`-tel és `fontSize`-zal, és a ritka `order`
hosszabb.)

*Telefon (a célkészülék, Chrome 153), otthoni Wi-Fi - medián 3 körből, másodpercben:*

| | json | bin | hyb | json+gz | bin+db |
|---|---|---|---|---|---|
| teljes (letöltés + feldolgozás) | 4,49 | 2,03 | 1,98 | 9,61 | 15,31 |
| ebből letöltés | 2,23 | 1,93 | 1,85 | 6,19 | 15,25 |
| feldolgozás, az app akkori base64-ével | **2,10** | 0,04 | 0,10 | 3,32 | 0,03 |
| ugyanez natív `fromBase64`-gyel | 0,25 | - | - | 0,44 | - |
| a leghosszabb lap a főszálon (ms) | 60 | 2 | 4 | 90 | 2 |

*A feldolgozás gyengébb eszközön - laptop (Ryzen 7, Chrome 151, fej nélkül), 1× / 4×
CPU-fojtás, medián 3 körből:* json az app akkori base64-ével **1,81 / 7,49 s** (ebből a base64
1,75 / 7,29 s; a JSON.parse 0,02 / 0,06 s, a valibot 0,01 / 0,05 s), natív `fromBase64`-gyel
0,16 / 0,66 s; `bin` 0,011 / 0,044 s; `hyb` 0,033 / 0,11 s. A leghosszabb lap a főszálon 4×-en:
json (app) 186 ms, `bin` 4 ms, `hyb` 4 ms.

Megfigyelések:
- **A JSON-út kliens-költségét az app akkori base64-dekódolója adta** (`Uint8Array.from(atob(…),
  cb)`, karakterenként egy függvényhívás), nem a `JSON.parse`: a natívnál 12-18× lassabb, 4×-en
  50 000 idézetnél 7,3 s, laponként ~190 ms akadással. **Azóta natív (D5):** ugyanez a
  mérőlap a valódi `base64.ts`-sel, 4×-en a JSON-út feldolgozása **7,5 s → 0,6 s**, a
  leghosszabb lap a főszálon **186 → 23 ms** (laptop, Chrome 151, fej nélkül, medián 3 körből).
- **A gzip gyors hálón háromszor lassít** (Wi-Fin a letöltés 6,2 s a 2,2 helyett): ott a Pi
  tömörítő CPU-ja a szűk keresztmetszet. A telefonon a lassan csorgó lapok feldolgozása is
  ~1,5× lassabb volt (json+gz 3,32 s a json 2,10 s-ével szemben, ugyanazon az adaton) - a
  valószínű ok a mobil CPU frekvencia-szabályozása a lapok közti szünetekben; nem bizonyított.
- **A lapok közti szünet a telefonon nem csak hozzáadódik:** a `bin+db` 15,3 s, a várt
  2,0 + 10,4 = 12,4 s helyett (+2,9 s, laponként ~60 ms). A szerver naplója szerint a
  telefon kapcsolatán a három `bin+db` futásban 409 / 104 / 120 TCP-újraküldés volt, minden más
  futásban 0-2, és a torlódási ablak a futás végén 45-69 szegmensre esett (máskor 180-650). A
  laptopon ugyanez tisztán összeadódik (12,0 s ≈ 1,5 + 10,4 s), újraküldés nélkül. A valószínű
  ok a telefon Wi-Fi-energiatakarékossága a ~200 ms-os csendekben; nem bizonyított.
- A futások alatt a Pi más forgalmat is kiszolgált (a user döntése: a valós állapotot mérjük); a
  Wi-Fis úton ez nem számít, mert a forgalom nem megy át az otthoni feltöltésen.

*Mobilnet + WireGuard: nem mértük* (a user döntése, mobiladat). Az otthoni feltöltés felső
korlátot ad a sebességre; ebből SZÁMOLVA, nem mérve: már a puszta letöltés is a Wi-Fis futás
sokszorosa, és a bájtszámmal arányos (json > `hyb` > `bin`, l. a fenti tábla). Ehhez képest
a kliens és a szerver költsége kicsi (az app
akkori base64-e volt a kivétel: 4×-en 7,5 s, azóta 0,6 s); a 10,4 s DB-idő hozzáadódik, ha a
protokoll nem rejti el (azóta eldöntve, hogy elrejti: lap-átfedés, 6.4).

**Amit a mérés mond:**
1. **A mai sorszámozás nem bírja a skálát - az E2EE-től függetlenül.** Egy eltolás minden
   érintett dokumentumot újraír, a FerretDB ~1,2 ms-ot kér dokumentumonként: 10 000
   elemnél **minden alapértelmezett létrehozás 12 s**, 50 000-nél **egy perc** - a per-user
   zár alatt, tehát a felhasználó minden más írása is addig vár. A delta-szinkronban
   ugyanez N „változott" sort jelent minden más eszköznek. → D1.
2. **A „mindent kirajzol" lista már 1-2 ezer kártyánál lassú** (4×: 2 s festés, 1,4 s, mire
   egy húzás elindul), 10 000 fölött használhatatlan. → D4.
3. **A tételes borítékok helyi tárolása a hideg indítást 3-9×-esére lassítja** a vödrökhöz
   képest. → D3 (O2/O3).
4. **A szókincs-index EGZAKT** (11 halmazon, minden kifejezésre ugyanazt adja, mint a
   pásztázás), a hideg indítást a „mindent visszafejt" úthoz képest ~3×-osára gyorsítja,
   és nem kell hozzá a teljes nyílt szöveg a memóriában. → D2.
5. **A szerver-olvasás a FerretDB-n ~0,2 ms/elem, de csak korlátos ablakkal:** az első teljes
   szinkron 50 000 idézetnél ~10 s szerveridő (egyszeri, folytatható); a delták ms-osak.
   A mai lista-végpont 50 000-nél 14 s - ez is megszűnik.
6. **Átvitel (G): a bájt számít, nem a CPU.** A lassú (VPN-es) úton már a puszta letöltés is
   több tíz másodperc, a kliens és a szerver feldolgozása ehhez képest tized másodpercek. A gzip a
   base64-szövegen csak a base64-többletet veszi vissza, ~120 ms/MB Pi-CPU áráért, és gyors
   hálón háromszor lassít; ugyanezt a bináris keretezés CPU nélkül adja (`bin` −29%, `hyb`
   −24%). A kliensen a JSON-út költségét az app akkori base64-dekódolója adta (4×: 7,3 s /
   50k), nem a `JSON.parse` (0,06 s); natív dekódolással 0,6 s. → D5.
7. **A lapok közti szerver-szünet a telefonon nem csak hozzáadódik** (Wi-Fin laponként
   ~60 ms, TCP-újraküldésekkel; G). Lassú, nagy késleltetésű úton ennél többre számítunk, de
   ott nem mértük. → ✅ lap-átfedés (eldöntve 2026-10-05, 6.4): a következő lap kérése az előző
   letöltése alatt indul, így se üres szünet, se a ~10 s adatbázis-idő nem marad a kritikus úton.

### 6.3 Döntési pontok

**✅ D1 - Sorrend-modell (ÚJ, a mérés hozta; MINDEN szekció) - ELDÖNTVE 2026-10-01.**
*A döntés: RITKA (hézagos) egész sorszám, amit a SZERVER számol* - a user feltételével:
**az áthelyezés minden mai útja megmarad** (húzás; a szerkesztő sorszám-léptetője; húzás
szűrt/találati nézetben a célkártya GLOBÁLIS helyére; a lista eleje/vége), és ezek
mindegyikére teszt kell. Az `order` biztonságos
egész marad (Number, ugyanaz az index), de 2^16 (65 536) távolságra indulnak az elemek.
Beszúrás két szomszéd közé = a felezőpont; a lista elejére/végére = ±2^16 a széltől; törlés =
nincs eltolás. Ha két szomszéd közt elfogy a hely (ugyanoda 16 beszúrás után), a szerver egy
kis ablakot újraoszt - ritka, és sorrend-megtartó írási sorrenddel, hogy egy félbeszakadás
se rontsa el a rendezettséget. A kliens nem számot küld, hanem a szomszédokat
(`{after: id | null, before: id | null}`); a szerver a per-user zár alatt számol (a horgony
pont-olvasása után a valódi szomszédot korlátos ablakban keresi - l. lent). A felületen látható pozíció (a szerkesztő sorszám-léptetője) SZÁRMAZTATOTT: a kliens
a rendezett listából számolja. Holtverseny (két eszköz ugyanoda) esetén a rendezés kulcsa
`(order, _id)`. Hatás: egy írás = 1 dokumentum (mérve 20 ms), a delta 1 sor, és az
`ordering.js` eltoló+visszavevő algebrája (`shiftFor*`, `undoShiftFor*`, `shiftThenWrite`)
a közös útból KIESIK - a nem-atomi többdokumentumos írás csak az újraosztásban marad. A
meglévő adat átállása egyszeri, a RANGBÓL: `(rang+1) · 2^16`. A `check-ordering` invariánsa „1..N hézag
nélkül"-ről „szigorúan rendezett `(order, _id)`"-re vált.
- **✅ MEGVALÓSÍTVA (F3-0, 2026-10-02)** - három commit: `feat(backend): count changes per
  section and back up when they move`, `feat: place items between neighbours with sparse
  ordering`, `feat(backend): spread existing orders into gaps`. A tervhez képesti
  PONTOSÍTÁSOK (mind a user feltételéből vagy a mérésből):
  - *A valódi szomszédot a szerver keresi meg* - nem „két pont-olvasás”. Az egyoldalú kérés
    jelentése „közvetlenül X mellé”: a HÚZÁS csak a célkártyát küldi (lefelé `after`, felfelé
    `before`), mert szűrt/találati nézetben a kliens a globális szomszédot nem ismeri; a
    SZERKESZTŐ mindkét szomszédot küldi (a rendezett azonosító-listából - új végpont:
    `/to-dos/order`, `/quotes/order`; az idézetnél F3b-ig átmeneti). A szerver a horgony
    pont-olvasása után egy KORLÁTOS ABLAKBAN keresi a szomszédot (a `sort + limit` a FerretDB-n
    Sort-csomópont, 50k-n ~0,5 s); az első ablak 64·2^16 széles, mert az ára alig függ a
    szélességtől. Így elavult nézetből sem keletkezik holtverseny. Eltűnt (törölt) vagy idegen
    szomszéd = hiányzó: a másik dönt, mindkettő híján a kérés iránya (volt `after` → a lista
    vége, különben az eleje). A pozíció miatt mentés nem bukik el.
  - *Az átállítás a rangból számol* (`scripts/spread-ordering.js`, alapból száraz, `--write`):
    egy második futtatás ugyanazt a rangot, tehát ugyanazt az értéket kapja, és nem ír semmit.
  - *Mérve (FerretDB a Pi-n, idézet-alakkal, a teljes kérés; mediánok 10k / 50k elemen, a
    véglegesített kóddal):* létrehozás/húzás/léptető 45-49 / 46-61 ms (a legnagyobb mért érték
    171 ms; egy korábbi futásban az első beszúrás egyszer 1,8 s volt - nem ismétlődött, az oka
    nincs kivizsgálva); a sűrű sorszámozásnál az első helyre beszúrás 12 s / 60 s volt.
    Helyben hagyó húzás 19 / 19 ms; törlés 26 / 22 ms; elavult horgony (rendezett lekérdezés)
    0,11 / 0,40 s; a szerkesztő azonosító-listája 0,42 / 2,1 s; az átállítás 10 / 53 s. A
    véletlen műveletsor (beszúrás, húzás, léptető, törlés, elavult horgony,
    újraosztást kényszerítő beszúrás) valódi FerretDB-n minden lépés után a szándék szerinti
    sorrendet adta.
- *Alternatíva:* **tört-rang szövegként** (fractional indexing): soha nincs újraosztás, de a
  kulcs hossza nő, és a FerretDB szöveg-rendezését (bájtsorrend?) előbb mérni kell.
- *Kompromisszum, az árával:* sűrű sorszám marad, a delta csak-sorszám sorokat küld (50k-n
  2,9 MB 42 helyett) - **a szerver percnyi eltolását nem oldja meg**, tehát a skála-
  követelménnyel összeegyeztethetetlen.

**✅ D2 - Keresés - ELDÖNTVE 2026-10-01.**
*A döntés: SZÓKINCS-INDEX, titkosítva perzisztálva, eszközönként EGYSZER építve.* (Fogalom:
*inverz index* - szóból mutat a dokumentumokra, mint egy könyv tárgymutatója. A „szókincs-
pásztázó" változatnál a szóalakok egyetlen szövegben állnak, és a RÉSZSZÓT a szókincsben
keressük, nem a dokumentumokban.) Az elválasztó nélküli kifejezés pontosan akkor szerepel egy
dokumentumban, ha valamelyik szavában benne van - erre az index EGZAKT, ellenőrzés nélkül; a
szóközt/írásjelet tartalmazó kifejezésnél a futamok metszete JELÖLT-halmaz, amit a
visszafejtett szövegen ellenőrzünk. A szerző nem kerül az indexbe: a manifest hordozza (a
szerző-szűrés, a javaslat, a mód-döntés `A`-ja és a szöveg-mód szerző-részszó ága innen jön,
az `S` csak a szöveg-indexből - a mai szemantika így pontos). Építés az első teljes szinkron
után, **Web Workerben** (eldöntve 2026-10-01, a „máson is jól működjön" elv miatt: 4×-es
fojtással az építés 50 000 idézetnél 7 s, 30 000 jegyzetnél 18 s - a főszálon darabolva is
akadna a felület). A Worker látja a WebCryptót, a DOM-ot nem; a `new Worker` a Trusted Types
miatt egy policyt kap, ami CSAK a saját, bundle-ölt worker-fájlunkat engedi. Az építő függvény
tiszta függvény marad (a Workertől függetlenül tesztelhető). Változáskor DELTA-RÉTEG (a fenti
mérés), időnként TÖMÖRÍTÉS - ugyancsak a Workerben.
Amíg az index nincs kész (első szinkron), a kereső „betöltés" állapotban áll: részleges
halmazon NEM keresünk (hamis „nincs találat" volna).
- *Egyszerűbb kompromisszum, az árával:* **pásztázás index nélkül** - egzakt, 0,2 kB, de
  MINDEN munkamenet a teljes tartalom visszafejtésével indul (4×: 1,24 s idézet 50k-n;
  jegyzet 30k-n 3,1 s és 1,4 GB heap), és az egész nyílt szöveg a memóriában ül. A skálával
  lineárisan romlik; jegyzet-alaknál telefonon elfogadhatatlan.
- *Elvetve, mérve:* token-index (MiniSearch/FlexSearch - szóközépre vak, drága), trigram
  (2,6× méret, mindig utóellenőrzés).

**✅ D3 - Helyi tár - ELDÖNTVE 2026-10-01: O3 + O6.** A teljes opció-lista a
fenyegetésmodellel: **6.5**. *A döntés: O3 + O6* - titkosított vödrök + manifest + index, HKDF-fel az MK-ból származtatott
helyi kulcsokkal, és egy szerver-oldali eszköz-titokkal a HKDF sójában, ami kijelentkezéskor
törlődik (a lemezen maradó maradvány attól fogva kriptográfiailag halott).
**Életciklus - pontosítva 2026-10-05 (a user döntése):** a 15 perces tétlenség csak az MK-t
dobja el, a helyi tár és az eszköz-titok MARAD (visszatéréskor jelszó, utána csak a delta
jön le); a kézi kijelentkezés MINDENHONNAN kiléptet, és minden eszköz-titkot töröl; az az
eszköz, amelyik **7 napig** nem lép be, magától elveszti az eszköz-titkát. Indoklás, ár: 6.5.

**✅ D4 - Lista-renderelés: ABLAKOZÁS (virtualizálás) - ELDÖNTVE 2026-10-01.**
*A döntés:* sor-alapú ablakozás dinamikus magasság-méréssel (a rács 1-4 oszlopos, a kártyák
eltérő magasak), egy fej nélküli könyvtárral (pl. `@tanstack/react-virtual` - a bundle-hatás
az implementációnál mérendő, a valibot-minta szerint). A húzott kártya akkor is a DOM-ban
marad, ha kigördül (`rangeExtractor`), és `DragOverlay`-ben úszik; a távoli áthelyezés útja
a szerkesztő sorszám-léptetője. A kártya továbbra is a renderben fejt vissza: a mért
különbségből ~0,16 ms/kártya (4×: ~0,7 ms), 60 kártyánál ~10 ms (4×: ~40 ms); a látható
vödröket előre visszafejtjük. ⚠ jsdom-ban nincs elrendezés: a rács-tesztek mért méretet adnak,
és fej nélküli Chrome-os ellenőrzés kell.
- *Kompromisszum, az árával:* „továbbiak" (az első néhány száz kártya, görgetésre hozzáfűzve) -
  egyszerűbb, de mélyre görgetve visszahozza a fenti költséget, és a dnd-kit minden
  kirajzolt kártyát végigmér.

**✅ D5 - Átviteli formátum - ÚJRANÉZVE ÉS ELDÖNTVE 2026-10-05 (a 6.2 G mérés után).**
*A döntés: JSON + base64, tömörítés nélkül; a kliens a base64-et a böngésző NATÍV
`Uint8Array.fromBase64`-ével dekódolja, tartalék úttal* (elkészült: a
`frontend/src/e2ee/base64.ts` + `nativeBase64.d.ts`, teszttel és mutáció-próbával). A user
szempontjai sorrendben: **a biztonság az első** („a biztonságból ne adjunk lejjebb"), a
sebesség a második.
- *Miért ez:* a legkisebb új felület. Nincs saját keretező kód, a szerver a borítékot nem
  értelmezi, csak továbbadja, és a GCM által NEM védett szerkezeti mezőket (`seq`, `order`,
  kurzor) a böngésző JSON-értelmezője + a valibot-séma olvassa. Olvasható, és
  visszafordítható: az átviteli formát semmi nem tárolja (az adatbázis szövegként őrzi a
  borítékot, a mentések nem függenek tőle), a szervert és a klienst együtt telepítjük.
- *Az ára, kimondva:* a hibrid formához (JSON-fej + nyers bájtok) képest +32% bájt az első
  teljes szinkronnál - 50 000 idézetnél 42,2 MB a 32,0 helyett; a lassú úton ez ~32%-kal
  hosszabb letöltés (számolva). A napi delta-szinkronban nincs különbség.
- *Szigorú boríték-ellenőrzés íráskor* (a D5 része, az F3a-ban): ma a szerver bármilyen nem
  üres, legfeljebb 1 MB-os szöveget eltárol `ciphertext`-ként (`validateQuote.js`) - a
  CLAUDE.md 9. szabálya („az engedélyezett mezőnév nem ellenőrzött érték") szerint a
  formátumot is meg kell kötni (`e2ee1`, base64-ábécé, 12 bájtos IV, legalább 16 bájtos
  titkos rész).
- *Elvetve, mérve:*
  - **gzip** - annyi bájtot nyer, mint a bináris keret, de ~120 ms/MB Pi-CPU-ba kerül (egy
    kérés ára ~8×: egy belépett támadónak ennyivel olcsóbb leterhelni a gépet), gyors hálón
    háromszor lassít, és a tömörítés a válasz méretét a tartalomtól teszi függővé (CRIME/
    BREACH-család; itt nem kihasználható, de új, külön végiggondolandó felület);
  - **teljesen bináris keret** (`bin`, −29%) - a hitelesítetlen szerkezeti mezőket saját,
    kézzel írt dekóder olvasná: egy elcsúszás ott NÉMA (rossz kurzor → kimaradt változás),
    és minden új mező formátumváltás;
  - **hibrid** (`hyb`, −24%) - biztonságban egyenértékű lett volna (a szeletelés minden
    elcsúszását a GCM hangosan elkapja), de saját keretet és a szerveren boríték-
    értelmezést hoz; a user a legkisebb felületet választotta.
- *Újranézni, ha* az első teljes szinkron a gyakorlatban lassúnak bizonyul (a hibrid kódolója
  és szeletelője a mérőkódban megvan, a repón kívül).
- *Előzmény:* 2026-10-01-én „most JSON + base64, tömörítés nélkül; a VPN-es mérés után
  újranézzük". A mobilnetes mérés elmaradt (6.7), mert a döntéshez nem kellett: az otthoni
  feltöltés felső korlátja alsó korlátot ad a letöltés idejére, és a lassú úton a bájt dönt.

**✅ D6 - Az `_id` ma a létrehozás idejét hordozza (ÚJ lelet) - ELDÖNTVE 2026-10-01:
véletlen azonosító MINDEN szekcióban** (egy generátor, nincs szekciónkénti kivétel).
A kliens ObjectId-alakú azonosítót gyárt (`objectId.ts`), aminek az első 4 bájtja a
másodperc-időbélyeg - vagyis a szerver (és a DB-dump, a napi mentés) MINDEN elem létrehozási
idejét látja, hiába került a `createdAt` a blobba (4. szakasz). *Ajánlás:* E2EE-szekciókban
12 véletlen bájt (az alak ObjectId marad, a validátorok átengedik; a kulcs-lapozás `_id`-t
csak holtverseny-feloldónak használ). Ára: egy függvény + teszt; a meglévő elemek az F4-
migrációban úgyis újra születnek.

**✅ D7 - Az `updatedAt` kivezetése (a `seq` után nem kell) - ELDÖNTVE 2026-10-01.**
A delta a `seq`-en áll, az `updatedAt` utolsó dolga a napi mentés „volt-e módosítás"
döntése (`daily-export.js`). *Ajánlás:* a döntés a `seq`-re vált (a legutóbb mentett `seq`
óta volt-e írás - a Pi óra nélküli, ez óra-független is), és az E2EE-szekciókból az
`updatedAt` kikerül: a DB-dumpból/mentésből eltűnik az elemenkénti szerkesztési idő (a futó
szerver az írások idejét persze látja). A felhasználónkénti számláló és a mentés-döntés
váltása ezért már az **F3-0-ban** jön, a ritka sorszámmal EGYÜTT (a dokumentumonkénti `seq`
és a sírkő az F3a-ban). ⚠ A váltás KÖTELEZŐ, ha a D1 megvalósul: a mai
`updatedAt`-alapú döntés nem lát olyan törlést, ami senkit nem tol el (kódból levezetve: ma a
lista utolsó elemének törlése; ritka sorszámozással MINDEN törlés) - a mentés ilyenkor kimarad,
és a következő mentésig a törölt elemet őrzi.
- **✅ AZ ELSŐ FELE KÉSZ (F3-0, 2026-10-02):** a számláló felhasználónként ÉS szekciónként él
  (`users.changes.<szekció>`, a user döntése 2026-10-01: így a mentés továbbra is szekciónként
  dönt, a 30-as retenció szemantikája nem változik). Minden írás - a törlés és az újraosztás is -
  az írás ELŐTT és UTÁN is léptet (előtte: a második léptetés bukása ellen; utána: a mentés
  közben célba érő írás ellen). A mentés a számlálót a lementés ELŐTT olvassa, és a legutóbb
  mentett értéket a mentés-könyvtár `.export-state` fájljában őrzi (atomi csere, 0600).

**✅ D8 - Kiürítés és `persist()` - ELDÖNTVE 2026-10-01.** A helyi tár gyorsítótár, nem
forrás (6.5). *A döntés:* a `navigator.storage.persist()` EGYSZER, az első teljes szinkron után (a Chrome nem kérdez,
a heurisztikája dönt; a Firefox egyszer rákérdez); elutasításnál nem kérdezünk újra, és a
működés nem függ tőle (kiürítés = folytatható újraszinkron). A claude.ai-keretben ez nem
mérhető (partícionált tár) - hogy a Chrome megadja-e, az élő HTTPS-originen derül ki.

**✅ Kapcsolódó, F3-on KÍVÜL - az F4 (élesítés) ELŐFELTÉTELE (eldöntve 2026-10-01):
automatikus zárolás, a KIJELENTKEZÉSI IDŐHÖZ kötve** (a user javaslata): nincs külön szám,
EGY óra marad - a 15 perces tétlenségi kijelentkezés (`IDLE_LOGOUT_MS`, ami a token
élettartamával egyezik). A tétlenségi ág - az F3b-0 óta böngésző-szintű, és csak helyben zár
(6.6) - a függő mentések lefutása után eldobja az MK-t; a helyi tár és az eszköz-titok ilyenkor
MARAD (életciklus: 6.5, O6). Rejtett lapon a 15 perces ellenőrzésre nem lehet építeni: a
háttérbe tett lapon a böngésző az időzítőket ritkítja, telefonon a lapot le is fagyaszthatja
(dokumentált viselkedés), egy alvó gépen pedig semmi nem fut.

**A döntés (a user, 2026-10-25): SZIGORÚ zárolás.** Az elv: a kulcsot nem a lejáratkor dobjuk
el (akkor a lap már nem futhat), hanem az utolsó pillanatban, amikor még biztosan fut:
1. **A lap elrejtésekor** (`visibilitychange: hidden`) azonnal, türelmi idő nélkül, minden
   böngészőben ugyanúgy: a függő mentés és a titkosított piszkozat elkészül (a lap ekkor még
   teljesen él), a kulcsbájtok nullázódnak, a megjelenített tartalom kitakarva (az app-váltó
   pillanatképe miatt, 1.), majd újratöltés - az az egyetlen eszköz, amivel egy lap a teljes
   JS-memóriáját eldobja, a visszafejtett tartalmat is.
2. **A képernyőzárra is**, ahol a böngésző jelzi: Idle Detection API (`IdleDetector`,
   `screenState: "locked"`; Chromium, egyszeri engedély, a Permissions-Policy-ben
   `idle-detection=(self)`). Nem mindenhol jön ilyen jelzés, és a lap elrejtése sem minden
   platformon követi a képernyőzárat: ahol egyik sem jön, a kulcs az alvás alatt a memóriában
   marad (1.); natív appban az OS eseménye fedi (NATIV-APP.md).
3. **`pagehide`-ra** (a vissza-előre gyorsítótárba kerülő lap) ugyanígy.
4. **Visszatéréskor** (`pageshow`, `resume`, `visible`) a tartalom ELŐTT fut le a szabály.

A LÁTHATÓ lapra a 15 perces tétlenségi szabály marad. Egy rejtett lapnak egy látható, feloldott
lap jelszó nélkül visszaadhatja az MK-t (BroadcastChannel, titkosítva). Ha az appnak egyetlen látható lapja
sincs, a munkamenet is helyben lezárul (a süti közös, ezért csak ekkor): a zárolt állapotnak
munkamenet sem kell, a visszaút a szerver felé menő belépés (3.), és a tolvaj a sütivel törölni
sem tud. *Az ára, kimondva:* telefonon minden app-váltás és képernyőzár után feloldás kell;
asztalon a másik LAPRA váltás zárol, a másik ALKALMAZÁSBA váltás nem (az ablak látható marad);
zárolás nélküli másolgatáshoz osztott képernyő vagy külön ablak. Ha a használatban túl szigorú,
türelmi idővel lazítható - akkor alvás alatt és a jelzés nélkül felfüggesztő böngészőkben a
kulcs a visszatérésig marad.

**Biometrikus feloldás (6.5 O5) - a jelszó MELLETT, nem helyette** (a user döntése,
2026-10-25): passkey + WebAuthn PRF, de jelszó kell, ha az utolsó HASZNÁLAT óta legalább 5 óra
eltelt (egy éjszakát megfog, egy 2 órás letételt nem; az „utolsó jelszó óta" mérés egy hosszú
aktív napon is kérne); közte ujjlenyomat. Mellékhaszna: a jelszót így rendszeresen beírod, nem
felejted el - helyreállító kulcs nincs. A kulcsanyagot a szerver itt is csak a passkey-aláírás
ellenőrzése után adja ki (3.); hogy az 5 órás szabályt a kliens vagy a szerver tartja (az
utóbbinak időbélyeget kellene tárolnia), a megvalósításkor dől el.

### 6.4 ✅ A delta-szinkron protokollja (eldöntve; a mérés diktálta részletek is jóváhagyva 2026-10-01)

- **`seq`:** felhasználónkénti, SZEKCIÓNKÉNTI számláló (`users.changes.<szekció>` - az F3-0
  óta él, l. D7; a szinkron úgyis szekciónkénti), minden írás (create/update/delete,
  átsorolás, újraosztás) a per-user zár (`serializePerUser`) ALATT `$inc`-kel kap értéket,
  amit az érintett dokumentum(ok)ra ír (`writeItem` mellé, ugyanabba az invariáns-modulba).
  Többdokumentumos írásnál (D1 újraosztás) minden dokumentum SAJÁT értéket kap (`$inc: K`) -
  így a kurzor egyetlen szám, és a lapozás egyszerű marad. (Ez a D1 ritka sorszámozásával
  olcsó; sűrű sorszámmal egy eltolás N dokumentumot írna, egyenként.)
- **Sírkő:** törléskor `{user, section, itemId, seq}`, tartalom nélkül, KÜLÖN gyűjteményben
  (`exportName = null`, indokkal; véletlen `_id`). A kliens a sírkövet csak akkor alkalmazza,
  ha újabb, mint a nála lévő elem `seq`-je; a késve érkező, már törölt azonosítójú create-
  ismétlést a szerver a sírkőből ismeri fel, és nem hozza létre újra (a létrehozás megtörtént,
  a törlés is - különben a törölt elem „feltámadna").
  - **✅ Korlát (a user döntése, 2026-10-05: „elég max 1000”):** fiókonként és szekciónként
    legfeljebb 1000 sírkő; fölötte a legrégebbiek törlődnek 900-ig, és a legnagyobb törölt
    `seq` a **padló** (`users.syncFloors.<szekció>`, `$max`-szal, a vágás ELŐTT írva). A padló
    alatti kurzor teljes újraszinkront kap - egy eszköz, ami 1000 törlésnél régebben járt
    utoljára, nem tudhatja, mi tűnt el. MÉRVE (FerretDB, 1000 sírkőnél): a törlés medián 41 ms
    (sírkő nélkül 37), a vágás csúcsa 147 ms.
  - **✅ Két írás → szándék-napló:** a törlés két írás (elem el, sírkő be), a FerretDB v2.7
    pedig NEM ad tranzakciót (MÉRVE: a `commitTransaction` ismeretlen parancs, az írások
    azonnal beíródnak, az abort semmit nem vesz vissza). Ezért a törlés előbb a
    felhasználóra írja a szándékot (`pendingDeletes`, a számláló léptetésével EGY írásban),
    és egy félbemaradt törlést a következő írás - vagy a szinkron, a lap építése ELŐTT -
    friss `seq`-kel befejez. Nélküle egy összeomlás után az elem eltűnne, sírkő nélkül: a
    többi eszköz örökre megtartaná.
- **Olvasás a zár alatt**, KORLÁTOS `seq`-ablakokban (a mérés szerint a FerretDB a rendezett
  `seq >` alakot négyzetesen szolgálja ki); a szerver az ablakokat addig lapozza, amíg ~1000
  rekord vagy ~1 MB össze nem jön (de legalább egy rekord), és memóriában rendez. Az ablak
  alkalmazkodik (a talált sűrűséghez: üres ablaknál legfeljebb nyolcszorosára nő, sűrűben
  szűkül), mert a számláló az évek alatt jóval túlnő az elemszámon. **A memória korlátos:**
  előbb csak a „fejek” jönnek (`seq` + a dokumentum mérete, `$bsonSize` - a FerretDB v2.7
  támogatja, MÉRVE), ebből készül a lap terve, és csak a kiválasztott tartomány borítékai
  töltődnek be - enélkül 1000 db 1 MB-os boríték egy gigabájtot húzna a memóriába.
  **A zár csak a lap ÉPÍTÉSÉIG tart**, a küldésig nem (különben a lap-átfedés elveszne); a
  záron belül a szerveren egyszerre legfeljebb 2 szinkron-olvasás fut (lent, e).
  **Válasz (megvalósítva, `controllers/sync.js`):** `{cursor, reset, items: [{_id, ciphertext,
  order, seq}], deleted: [{_id, seq}], done, count?}` - a mezők KÉZZEL felsorolva, a tulajdonos
  soha nem megy ki. ⚠ **JAVÍTVA (2026-10-05): a sírkövek LAPONKÉNT jönnek, ugyanabban a
  `seq`-ablakban, mint az elemek** - az eredeti „a záró lap hozza a sírköveket” szabály egy
  folytatott szinkronnál sírköveket veszített volna (a félbeszakadás előtti lapok tartományának
  törlései soha nem érkeztek volna meg). Minden lap a `(kurzor, új kurzor]` tartományt teljesen
  lefedi; a záró lap (`done`) hozza az elemszámot. A `reset` OKA nem megy ki (least
  disclosure), a naplóba igen.
- **✅ Kurzor és generáció (a user döntése, 2026-10-05: „A”):** a kurzor átlátszatlan szöveg,
  `<generáció>.<seq>` - a generáció felhasználónként ÉS szekciónként 16 véletlen bájt
  (`users.syncGenerations`). Teljes újraszinkront (`reset`) kap a kurzor, ha (1) `null` (új
  eszköz), (2) más generációjú, (3) a számláló FÖLÖTT áll - ez visszaesett adatbázis: a
  generáció forog, a napló kap egy bejegyzést -, vagy (4) a sírkő-padló alatt áll. A
  visszaesést a **számláló-vízjel** is észleli (`counterWatermark.js`: a legnagyobb látott
  érték szekciónként, a `STATE_DIR` alatti, az adatbázistól FÜGGETLEN fájlban): ha egy írás
  vagy egy szinkron a vízjel alatti számlálót lát, a generáció forog - akkor is, ha épp senki
  nem küld túl nagy kurzort. A hiányzó vagy sérült vízjel-fájl minden szekciót egyszer
  forgat. A kézi út egy visszaállítás után: `scripts/rotate-sync-generations.js` (→ a
  visszaállítási runbookba, F4). A kurzort a `validateSync` csak PONTOS alakban engedi át,
  a hiányzó kulcs 400 (a `null`-t ki kell mondani).
- **✅ Korlátok (a user döntése, 2026-10-05; mind tesztelve, mutáció-próbázva):**
  a) fiókonként legfeljebb **4 úton lévő** szinkron-kérés, fölötte azonnal 429 (`Retry-After`) -
  a zár előtti sort és vele a memóriát fogja; elöl áll, a túlcsorduló kérés a b) keretből
  sem fogy (teszt bizonyítja); b) a lap ≤ 1000 rekord / ~1 MB; c) **600 kérés / 10 perc /
  fiók** (egy lap medián 217-225 ms szerveridő - MÉRVE a kész végponton, 6.6 -, tehát tartósan
  legfeljebb egy olvasási sáv ~22%-a; a legnagyobb kvóta teljes szinkronja is belefér); e) a szerveren egyszerre legfeljebb **2**
  szinkron-olvasás, az összes fiókot együtt számolva, a fiók-záron BELÜL kérve (egy fiók
  legfeljebb egy helyet foglal), FIFO-sorban, a hely ÁTADÁSÁVAL (egy közben érkező kérés nem
  előzheti meg a várakozót). A d) (válasz-bájtkeret) az f) része: **kimenő bájt-keret minden
  végponton / WireGuard-társonkénti sávkorlát + fiókonkénti bájt-kvóta** - ez nem egy
  végpont dolga, hanem külön, átfogó kör.
- **Folytatható első szinkron:** a kliens minden átvett lap után a titkosított manifestbe írja
  a kurzort - egy félbeszakadt szinkron onnan folytatódik.
- **✅ Lap-átfedés (eldöntve 2026-10-05, a 6.2 G mérés után; a szerver-oldal KÉSZ, F3a):** a
  szerver a következő lap kurzorát a válasz `Sync-Next` fejlécében küldi (a záró lapon nincs;
  a fejlesztői CORS kiteszi: `exposedHeaders`, `corsOptions.js`); a `fetch` már a fejléceknél visszatér, így a kliens
  a következő lapot azonnal kéri, és annak adatbázis-olvasása az előző lap letöltése alatt
  fut. Egyszerre legfeljebb **2** kérés van úton - mélyebb átfedés nem hozna többet, mert a
  szerver egy felhasználó olvasásait úgyis a zár alatt sorosítja. A kliens a lapokat
  SORRENDBEN dolgozza fel és írja a manifestbe (a folytathatóság nem változik); hibánál a
  futó kérést megszakítja (`AbortController`). A fejléc a szerver válaszának része, tehát
  ugyanúgy séma szűri, mint a törzset; ha a törzs is hordozza a kurzort, a kettő egyezését a
  kliens ellenőrzi (kétoldali kötés). A kérés-korlátnak felhasználónként 2 egyidejű
  szinkron-kérést engednie kell. Versenyhelyzet-őr + teszt kell rá (CLAUDE.md, 3. pont).
  *Haszna (a mért részekből számolva):* gyors hálón az üres szünetek és a szünet-büntetés
  tűnik el (telefon, Wi-Fi: ~15-16 s → ~11 s), lassú úton a ~10 s adatbázis-idő,
  formától függetlenül. *Elvetve (a user döntése):* **szerver-oldali
  előolvasó gyorsítótár** (állapotot tart, és minden írásnál érvényteleníteni kell - a néma
  hibák forrása) és **egyetlen, hosszan folyó válasz** (a hibát a folyamon belül kellene
  jelezni, mert a 200-as állapot már kiment).
- **Elemszám-riasztó:** ha a helyi tükör a delta után más elemszámot mutat, az protokoll-hiba
  → a SZEKCIÓ teljes újraszinkronja (mark-and-sweep, 6.6 F3b-3) + szerződés-hiba a naplóba (nem
  néma eltérés); amit az újraszinkron nem hoz vissza, az nem törlődik, hanem helyi karanténba kerül
  (a user döntése, 2026-11-05: „nekem ne törölje a saját adataimat" - l. 6.5).
- **Több lap:** egyszerre egy lap szinkronizál szekciónként (Web Locks API), a többi a
  `BroadcastChannel`-ből értesül.
- A régi `POST /quotes` lista-végpont ezzel fölöslegessé válik → UGYANABBAN a lépésben
  törlendő. A `readForEdit` marad (a szerkesztő friss, hiteles betöltése).

### 6.5 Helyi tár - opciók a fenyegetésmodellen végigvezetve

Fenyegetések: **(T1)** ellopott eszköz (lemezkép; telefonon a „feloldás utáni" állapot is);
**(T2)** forenzikus maradvány - a böngésző tárolója LevelDB (Chrome) / SQLite (Firefox,
Safari); **MÉRVE (Chrome 151):** egy IndexedDB-érték FELÜLÍRT és TÖRÖLT változata is szó
szerint ott maradt a LevelDB-naplóban a böngésző bezárása után; a tömörítés után a
felszabadított blokkokban él tovább, SSD-n a kopás-kiegyenlítés miatt a felülírás sem törlés;
**(T3)** XSS a mi originünkön; **(T4)** rosszindulatú böngésző-kiterjesztés; **(T5)** másik
OS-fiók ugyanazon a gépen (rendszergazda is).

| opció | T1: mi látszik a lemezen | T2: maradvány | T3/T4 | T5 | hideg indítás (4×, idézet 50k) |
|---|---|---|---|---|---|
| **O0** csak memória | semmi | semmi (a swap kivétel, l. 1.) | mint mindenhol: feloldott állapotban az MK a memóriában | semmi | minden munkamenet teljes letöltés: 39 MB + ~10 s szerveridő |
| **O1** a szerver borítékai tételesen | darabszám, méretek, `_id`-k (bennük a létrehozás ideje, D6), sorrend, `seq` | régi borítékok, az MK-val ÖRÖKKÉ nyithatók | mint O0 | = T1 | 3,9 s |
| **O2** vödrök + manifest, HKDF(MK) | vödör-szám, összméret, írás ideje | régi vödrök, az MK-val örökké nyithatók | mint O0 | = T1 | 1,24 s |
| **O3** = O2 + titkosított index | = O2 | = O2 | mint O0 | = T1 | 0,45 s |
| **O4** eszközhöz kötött, nem kinyerhető `CryptoKey` az IndexedDB-ben (jelszó nélküli nyitás) | **minden** - MÉRVE: a JS-ből nem exportálható kulcs nyers bájtjai ott vannak a LevelDB-naplóban (a „nem kinyerhető" csak a JS-API-nak szól) | minden | XSS a ZÁROLT tárat is olvassa | rendszergazda mindent | jelszó nélkül nyit |
| **O5** passkey / WebAuthn PRF (későbbi feloldás) | = O3 | = O3 | = O3 | = O3 | = O3 (biometria a jelszó mellett: 5 óra használatlanság után jelszó, 6.3) |
| **O6** = O3 + szerver-oldali eszköz-titok a HKDF sójában | = O3 | **kijelentkezés után kriptográfiailag halott** | = O3 | = O3 | = O3 (a titkot a feloldás után egy külön végpont hozza, 6.6 F3b-1) |
| **O7** tároló-csere (OPFS, Cache API, localStorage) | biztonságilag azonos a választott titkosítással | azonos | azonos | azonos | - |

Ami MINDEN opcióra igaz: **a lemezen semmi nem teszi lehetővé az offline jelszó-
próbálgatást** - a `wrappedMk` + só csak a szerveren él, a helyi kulcs pedig a 256 bites
MK-ból származik; ezt meg kell őrizni (helyi jelszó-ellenőrzőt SOHA). A T3/T4 ellen tároló-
választás nem véd: a védelem a CSP + Trusted Types (él), és **üzemeltetési szabály
(elfogadva 2026-10-01): a `notes` saját, bővítmények nélküli böngésző-profilban fusson.** A T1 telefonos „feloldás utáni"
változata ellen a memóriát az automatikus zárolás üríti (6.3 ⏭).

**Az ajánlott O3 + O6 részletei:**
- **Kulcs-származtatás:** HKDF-SHA-256 a natív WebCrypto-ból (auditált, nem saját):
  IKM = MK, só = az eszköz-titok (O6), info = `notes/local/v1/<cél>` - célonként külön kulcs
  (a szekció feje, az elem-adat, a szekció-címke, az index). Az adatbázis NEVE is származtatott
  (hexa), de a böngésző-sóból (6.6 F3b-2), nem az eszköz-titokból: a titok lekérése előtt kell, és
  egy titok-csere után is ugyanaz marad - különben a régi adatbázis árván maradna. A lemezen nem
  látszik a fióknév, két fiók egy böngészőben nem keveredik. (Fogalom: a *HKDF* egy
  erős kulcsból több, egymástól független alkulcsot csinál; nem lassú, mert a bemenete nem
  jelszó.)
- **Titkosítás:** AES-256-GCM, blobonként friss 96 bites IV (a véletlen-IV ütközés a várható
  írásszámnál elhanyagolható); **AAD = `notes-local|v1|<szekció>|<blob>|<blob-verzió>`**, a
  verziókat a szekció feje rögzíti → egy régi rekord visszacsempészése vagy két rekord
  felcserélése GCM-hibát ad.
- **Az eszköz-titok (O6):** 32 véletlen bájt eszközönként a szerveren (atomi születés, mint a
  `draftKey`-nél), a kliens eszköz-azonosítója alapján (fiókonként származtatott, 6.6 F3b-2;
  borsozva tárolva, F3b-1). Ha a szerver törli, a lemezen
  maradt maradvány az MK ismeretében sem nyitható. A szervernek a titok önmagában nem ad
  semmit (MK nélkül értéktelen). Új metaadat: a szerver tudja, hány eszköz-gyorsítótára van
  a felhasználónak, és - a 7 napos lejárathoz - eszközönként a titok lejárati NAPJÁT (nap
  pontossággal elég; a belépések pontos idejét nem kell tárolni), valamint egy bitet: használták-e
  az eszközt legalább két nappal az első napja után (a plafon ezzel választja szét a valódi
  eszközöket az egynapos privát lapoktól, 6.6 F3b-1).
  **Életciklus - pontosítva 2026-10-05 (a user döntése):**

  | esemény | MK (memória) | helyi tár + eszköz-titok | utána |
  |---|---|---|---|
  | 15 perc tétlenség | eldobva | **MARAD** | jelszó, majd csak a delta jön le |
  | kézi kijelentkezés = MINDENHONNAN | eldobva | minden eszközé törölve | teljes szinkron mindenhol |
  | az eszköz 7 napig nem lép be | - | az eszköz-titok magától lejár | teljes szinkron |

  *Miért marad a tétlenségnél:* a helyi tár teljes egészében titkosított, a kulcs a 256 bites
  MK-ból (+ az eszköz-titokból) származik, az MK pedig soha nincs a lemezen - kulcs nélkül
  semmi nem nyitható, és offline jelszó-próbálgatásra sincs mód (a `wrappedMk` csak a
  szerveren él). A törlés EGY forgatókönyv ellen véd: a lemezt most lemásolják, a jelszót
  KÉSŐBB megszerzik (pl. adathalászattal) - és mivel a böngésző a felülírt és a törölt
  értékeket is a lemezen hagyja (T2, mérve), a régi másolatban a közben törölt elemek is ott
  lehetnek. Ez ellen elég a kézi kijelentkezéskor és a 7 napos lejáratkor törölni; minden
  tétlenségnél törölve a teljes szinkron minden visszatéréskor lefutna (VPN-en, formától
  függetlenül, percnyi várakozás). *Az ár, kimondva:* ha a telefont tétlen állapotban
  ellopják, a tolvaj a 7 nap letelte előtt a jelszót is megszerzi, és közben senki nem
  jelentkezik ki, a régi másolat - a törölt elemek maradványaival - olvasható (a jelenlegi
  adatot a jelszóval a szerverről amúgy is megkapná).
  ✅ **A tétlenségi ág le van választva a globális kijelentkezésről (F3b-0, 6.6).** Korábban a
  tétlenség ugyanazt a `logout()`-ot hívta, mint a gomb (`contexts/auth.tsx`), az pedig a
  GLOBÁLIS `/logout`-ot (`tokenVersion`-növelés, `backend/src/controllers/Users/logout.js`).
  Hogy ez nem léptetett ki mindenhonnan, egy rejtett egybeesésen múlt (a token addigra
  lejárt, és a szerver 401-et adott) - több nyitott lapnál pedig az sem állt (mérve, 6.6
  F3b-0). Azóta a tétlenség csak helyben zár, így az eszköz-titkok törlése a `/logout`-ra
  kerülhet (F3b-1).
- ⚠ **A piszkozat NEM kapja meg az eszköz-titkot** (ELTÉRÉS-jelölt döntés lesz): a
  gyorsítótár a szerverről bármikor újraépül, a piszkozat viszont mentetlen munka, ami a
  kijelentkezést is túl kell élje (l. lent, 8.).
- **Kiürítés kezelése:** (1) hiányzó tár → teljes, folytatható újraszinkron; (2) helyi
  integritás-hiba (egy rekord GCM-je vagy sémája bukik, hiányzik egy rész) → CSAK a bukott rekord esik
  ki; a GCM-mel igazolt rekordok hitelesek (csak a kulcs birtokosa gyárthatja őket), ezért
  megerősítetlenként megmaradnak, és a szekció teljes újraszinkronja (mark-and-sweep) dönt róluk +
  jelentés (a user döntése, 2026-11-05; korábban: a teljes helyi adatbázis törlése - az egy sérült
  rekord miatt a szerveren sérült elemek utolsó ép helyi példányait is elvitte volna);
  (2b) **KARANTÉN:** automatikusan CSAK a sírkővel magyarázott törlés töröl (az a felhasználó
  szándéka). Ami egy teljes újraszinkron után sem jött vissza, vagy egy elemszám-eltérés mögött
  hiányzik, az helyben elrejtve, titkosítva 30 napig megmarad, és feltöltéssel visszaállítható; ha
  közben megérkezik a sírköve, azonnal törlődik. A 30 nap a napi mentések ablaka (szekciónként a 30
  legfrissebb fájl, ami legalább 30 napot fed): eddig a szerver napi állapota is visszahozható. Az
  ára: egy padló alatti, máshol törölt elem titkosítva ennyi ideig ezen az eszközön marad - a
  „kijelentkezés mindenhonnan" és a 7 napos eszköz-titok-lejárat ezt is olvashatatlanná teszi;
  (3) írhatatlan tár (tele kvóta, IndexedDB-hiba,
  elérhetetlen eszköz-titok) → memória-mód KAPU NÉLKÜL: csak egy extra réteg esik ki, és egy hiányzó
  extra réteg csendes lemondás, nem figyelmeztetés. A privát ablak NEM ilyen eset: MÉRVE (Chrome,
  2026-11-05) ott az IndexedDB teljesen működik, de csak a memóriában él - 120 MB írás és
  visszaolvasás rendben, a lemezre a mi originünkből 0 bejegyzés került (a normál profilban 7), a
  kvóta több GB -, közös a lapok között, és bezáráskor eltűnik; ott is a rendes tár fut; (4)
  `persist()`: D8.
- *Gyengébb opciók, ha valamiért kell:* O2 (index nélkül, a pásztázós D2-kompromisszummal) -
  a hideg indítás és a memória az ára; O3 O6 nélkül - a maradvány a jelszó/MK későbbi
  kompromittálódásakor olvasható marad.

### 6.6 Fázisok (mindegyik teszttel + mutáció-próbával)

- **M0c - telefonos mérés:** kész (az alapkör 2026-10-01, a hálózat 10-05, az 50 000 idézet és a
  10 000 jegyzet 12-02; 6.2 F és G); a mobilnetes futás opcionális (6.7).
- **✅ F3-0 - sorrend-modell (D1), MINDEN szekcióra - KÉSZ (2026-10-02),** három commitban
  (a részletek és a mérés: D1, D7). Minden kapu zöld volt commitonként; a mutáció-próbák
  (az 1. commitban 17, a 2.-ban 46, a 3.-ban 6) egy-egy ekvivalens mutánstól eltekintve mind
  a saját tesztjükön buktak. **ÉLESÍTÉSKOR (F4) a sorrend:** a `notes.service` leállítása →
  `check-ordering` → `spread-ordering` (száraz, majd `--write`) → `check-ordering` → az új kód
  indítása; utána a `/opt/backups/notes/daily/.export-state` törlése (az első futás így mindent
  lement) és annak ellenőrzése, hogy az írások léptetik a `users.changes`-t. ⚠ A napi mentés az
  időzítőből a MUNKAFA kódját futtatja, az élő app viszont a régit (2026-09-18 óta) - a
  számláló-alapú döntés mellett a régi app írásairól nem tud, tehát a napi mentés F4-ig
  gyakorlatilag szünetel (a heti `pg_dump` megy; a user döntése 2026-10-02: „élesítéstől
  működik”).
- **✅ F3a - backend-szinkron - KÉSZ (2026-10-20), commitolva (2026-10-21), NEM élesítve.** Hat
  lépés, mindegyik külön commitban, a teljes kapusorral és mutáció-próbával:
  (1) szigorú boríték íráskor, EGY értelmezővel (D5; `e2ee/envelope.js`); (2) véletlen `_id`
  (D6); (3) `seq` minden íráson + `{user, seq}` index, az `updatedAt` ki (D7 második fele -
  ELTÉRÉS: a to-dóból is, mert ott sincs olvasója); (4) sírkő + szándék-napló + feltámadás-őr
  (6.4); (5) generáció + számláló-vízjel (6.4); (6) `POST /quotes/sync` a korlátokkal (6.4).
  A régi `POST /quotes` lista törlése átkerült az F3b-be, az átállás commitjába (a user
  döntése). **Mérve valódi FerretDB-n** (2026-10-21; Pi 4B, FerretDB v2.7, a VALÓDI handler
  helyi HTTP-n át, hálózat nélkül; eldobható adatbázisban; két futás;
  az eredmény és a mérőszkript a repón
  kívül): 50 000 idézet teljes szinkronja **50 lap, 12,1-12,4 s, laponként medián 217-225 ms
  szerveridő** (az első, hideg lap 550-605 ms; a lap ~445 kB, a rekord-korlát köt); ritkás
  `seq`-térrel (számláló 500 000) 12,9-13,2 s - az ablak alkalmazkodik; 20 000 elem + 1000
  sírkő 3,8-4,0 s; a napi delta (100 módosítás + 20 törlés) egy lap, 141-143 ms; a naprakész
  kurzor 76-107 ms; 300 db ~200 kB-os boríték 75 lapon, a lap legfeljebb
  800 kB (a bájt-keret köt). A fej-, a boríték- és a sírkő-lekérdezés is indexet használ
  (`{user, seq}`, ill. `{user, section, seq}`; explain). Mind SZERVER-oldali szám: a kliens
  (dekódolás, helyi tár) az F3b-ben mérendő, telefonon és 4×-es fojtással; hálózaton a lap-
  átfedés a szerveridőt a letöltés mögé rejti, ott a bájt dönt (D5).
  **F4-teendők, amiket az F3a hozott:** a `spread-ordering` után `check-ordering --migrated`
  (a `seq` megléte és az `updatedAt` hiánya is ellenőrizve); a `notes.service` unitba
  `StateDirectory=` + `STATE_DIR` - a vízjel nélküle CSENDBEN kimarad (extra réteg, l.
  `watermark.js`), tehát az élesítés ellenőrzőlistáján kell szerepelnie; a
  `rotate-sync-generations.js` a visszaállítási runbookba (egy mentésből visszaállított
  adatbázis után).
- **🔶 F3b - kliens-szinkron + helyi tár - TERV EGYEZTETVE (2026-10-21); az F3b-0 és az F3b-1 kész, az F3b-2 folyamatban.**
  Hat lépés, mindegyik külön commitra szánva, teszttel és mutáció-próbával. A motor és a tár
  SZEKCIÓ-FÜGGETLEN: egy szekció-leíró paraméterezi (végpont, tartalom-séma, AAD-név), és a
  tesztjei két szekcióval futnak, hogy egy rejtett, csak az idézetre szabott feltevés ne
  csúszhasson be. Erre ül rá a to-do E2EE-je (9.), és minden további szekció - a user elve: ami
  szekciótól független, az közös; ahol a jelentés tényleg eltér, ott `ELTÉRÉS`-komment.
  - **✅ F3b-0 - a tétlenség BÖNGÉSZŐ-szintű, és csak helyben zár - KÉSZ (2026-10-22), NEM
    élesítve.** A hiba MÉRVE: a tétlenség-figyelés laponként élt, a token viszont közös süti -
    a reprodukáló teszt (`contexts/auth.test.tsx`, „Tétlenség több lappal": állapottartó
    pótlék-szerver 15 perces tokennel és fiók-verzióval) a régi kódon BUKOTT: a tétlen lap a
    másik lap által frissen tartott sütivel hívta a globális `/logout`-ot, és a telefon
    munkamenete elveszett. A kontroll (egy lap) zöld volt - ott a lejárt token 401-je mentett.
    A javítás két fele: (1) `browserActivity.ts` - a lapok `BroadcastChannel`-en szólnak a
    valódi bemenetről, legfeljebb 30 s-onként, két éllel (az első azonnal, a sorozat vége
    legkésőbb 30 s múlva - így a 15 perces döntés pontos). A bejövő időpont `unknown`: véges
    szám kell, és legfeljebb „most" számít (egy `NaN` különben végleg kikapcsolná a zárolást).
    A munkamenet indulása csak helyben indítja az órát - egy betöltés nem bizonyít jelenlétet,
    és a saját, tétlenség utáni újratöltésünk különben a többi lap óráját is visszaállítaná.
    (2) A `contexts/auth.tsx` tétlenségi ága (akkor `signOutAfterIdle`, ma `signOutLocally`) a
    kézi kijelentkezés közös részéből épül: mentések → piszkozat-kulcs + MK → helyi
    munkamenet-vég → újratöltés, `/logout` és „kiléptem"-jelzés NÉLKÜL (minden lap a közös
    órából maga dönt, és a saját mentéseit maga várja meg). A felület a BELÉPŐ képernyőre kerül
    (a user döntése): a token addigra lejárt - megújítás csak bemenetre jön -, a lock-képernyő
    tehát kétszer kérne jelszót, a be nem iratkozott fióknak pedig nincs is ilyen. A kézi
    kijelentkezés marad globális. A csatorna-nyitás (feature-detektálás + `unref`) harmadszor
    másolódott volna →
    `broadcastChannel.ts`. Mutáció-próba: 20 mutáns, 19 a saját tesztjén bukott, egy ekvivalens
    (a `typeof` az időponton - futáskor a `Number.isFinite` is kiszűri a nem-számot); a
    frontend-kapusor zöld (569 teszt). A háttérbe tett / lefagyasztott lap zárolása külön lépés
    (F4-előfeltétel, 11.). 2026-12-04 óta egy másik lap „kiléptem"-jelzése és a szerver 401-e
    is a (2) pont helyi lezárásán megy át. Addig az előbbi a függő mentés ELŐTT dobta el az
    MK-t, így egy nyitott szerkesztő mentetlen szövege piszkozat nélkül elveszett; az utóbbi
    csak a felületet váltotta át, a kulcsok a lapon maradtak. A 401-et kapó lap azóta a
    többinek is szól, az elutasított kérés indulásának idejével: az a lap, amelyik ennél később
    lépett be, nem zár le, mert a kérés még a régi sütivel ment (`sessionBroadcast.ts`).
    2026-12-08 óta a háttérbeli megújítás (`/refresh`) 401-e is: addig szándékosan néma volt,
    hogy egy háttérben érkező 401 ne léptessen ki, így egy halott munkamenetű lap a kulcsaival
    együtt nyitva maradt, amíg egy valódi kérése 401-et nem kapott. Aktivitás mellett a lap most
    legkésőbb öt perc alatt lezár; a megújítás minden más bukása továbbra is néma.
  - **✅ F3b-1 - eszköz-titok (backend, 6.5 O6) - KÉSZ (2026-10-22), NEM élesítve.**
    `POST /devices/secret {deviceId}` (`backend/src/deviceSecrets.js`), az auth mögött; a válasz
    a puszta titok (32 véletlen bájt base64-ben), új és meglévő titokra egyaránt 200. A titkok a
    felhasználó-dokumentum `deviceSecrets` térképén élnek (`{secret, expiresDay, returning}`; a
    titok **borsozva**, mint a `wrappedMk`), és a `/logout` UGYANABBAN az írásban törli mindet,
    amelyikben a `tokenVersion`-t növeli (tranzakció nincs). A lejárat a hívás napja + 7; a titok a
    lejárati NAPJÁN még él (UTC-nap). A tervhez képest hat kiegészítés, mind a kódból vagy mérésből:
    (1) **a kijelentkezés fordított versenye:** az auth a kérés ELEJÉN olvassa a munkamenet
    verzióját; ha egy másik eszköz kijelentkezése az olvasás és az írás közé esik, egy feltétel
    nélküli írás a már kitakarított térképbe írna vissza egy titkot, és az túlélné a
    „mindenhonnan"-t. Ezért minden olvasás és írás a verzióra feltételes (nem illeszkedik → 401);
    (2) **a mező nélküli régi fiók:** MÉRVE (FerretDB) a sima `{tokenVersion: 0}` szűrő nem
    illeszkedik arra a fiókra, amelyen a mező fizikailag hiányzik (a Mongoose ilyenkor 0-t mutat,
    az auth így látja), és ilyen fiók lehet - a naiv feltétel minden feloldáskor 401-et, azaz
    kiléptetést adott volna. A 0-s verzió feltétele ezért „0 vagy hiányzik";
    (3) **a plafonhoz zár kell:** fiókonként **8** eszköz (a user döntése); a döntés a teljes
    térképet olvassa, és csak utána ír, ezért a végpont a felhasználónkénti zár (`serializePerUser`)
    mögött áll. MÉRVE: zár nélkül két párhuzamos új eszköz a plafon alatt eggyel 10 futásból 9-10-
    szer túllépte (három mérés), a végponton át egyszer sem. A saját bejegyzés írása is feltételes
    (a látott titokra, illetve arra, hogy még nincs szöveges titok - ez a `draftKey`-minta atomi
    születése): MÉRVE, a feltétel nélküli belső `$set` egy közben törölt bejegyzést titok nélküli
    fél-bejegyzésként teremtene újra;
    (4) **a `deviceId` kanonikus alakja:** `^[A-Za-z0-9_-]{21}[AQgw]$`. A laza, csak 22
    karakteres alaknál MÉRVE 16 különböző szöveg dekódol ugyanarra a 16 bájtra, és map-kulcsként
    mind külön eszköz volna;
    (5) **kit szorít ki a plafon - a „visszatérő" szabály** (a user kérése: a privát lapok menjenek
    előbb). A privát lapot a szerver nem ismerheti fel, a viselkedése viszont elárulja: a tárolója
    bezáráskor megszűnik, egy későbbi napon soha nem tér vissza. Visszatérő az a bejegyzés, amelyik
    legalább 2 naptári nappal a születése után újra hív - ez több mint 24 órát garantál az első és
    a beszámított hívás között, óra tárolása nélkül (a szomszédos nap egy éjfélen átnyúló privát
    lapot is beszámítana). A plafon előbb az egynaposakat ejti (a legrégebben születettet), csak
    utánuk a visszatérőket (a legkorábban lejárót); egyenlő napnál a kisebb azonosító. Így a privát
    lapok, a friss tesztprofilok és egy ellopott tokennel egy nap alatt pörgetett születés-sor nem
    szoríthatnak ki valódi eszközt. Az egynapos bejegyzés lejáratát csak a visszatérése tolja ki
    (addig a születés napja + 7), tehát a születés napja külön mező nélkül is kiolvasható; az új
    metaadat egyetlen bit (6.5);
    (6) **az auth nem olvassa a térképet** (külön commit): a beengedő vetítés (`middleware/auth.js`
    `AUTH_FIELDS`) csak a nevet, a verziót és a beiratkozást tölti be. MÉRVE (2000 olvasás): egy
    teli, 16 bejegyzéses térkép az auth olvasását 4,11 ms-ról 4,93 ms-ra emelte; a vetítéssel
    4,14 ms (a kizáró `{deviceSecrets: 0}` 4,29 ms, és a jelszó-hasht is betöltené), a régi fiók
    0-s verziója a vetítéssel is megmarad. Összehasonlító teszt őrzi (teljes kontra vetített
    dokumentum: amit az auth a kérésre tesz, egyezzen).
    A lejártat és a hibás alakút a fiók bármely hívása törli; a kérés-korlát 60 / 10 perc / fiók,
    saját vödörben. A vissza nem térő eszközökét a **napi söprés** törli, az app SAJÁT folyamatában
    (indításkor, majd 24 óránként), nem külön időzítőből: egy külön folyamat más kódverziót
    futtathatna, mint amelyik a titkokat kiadja. A
    söprés bejegyzésenként feltételes (csak a még mindig lejártat törli), ezért zár nélkül is
    biztonságos. **Mérve** (Pi 4B, FerretDB v2.7, a valódi lánc helyi HTTP-n, eldobható
    adatbázisban; a mérőszkriptek a repón kívül): születés medián ~14 ms, kitolás ~13 ms,
    változatlan nap ~6 ms; egy bejegyzés 163 bájt (visszatérőként 175); a söprés ~330 fiókon
    (300-on egy-egy lejárt bejegyzéssel) 2,2 s. Mutáció-próba: 52 mutáns (a vetítés 6-ját is
    beleértve), mind a saját tesztjén bukott; a backend-kapusor zöld (733 teszt).
    (A 6.5 táblájának korábbi „a `/me` hozza" alakja azért nem volt járható, mert a `/me` a
    feloldás ELŐTT fut, amikor az eszköz-azonosító még nem számolható.) A kliens-oldali párja az
    F3b-2-ben jön: ott kerül a `frontendContract.test.js`-be az azonosító (16 bájt) és a titok
    (32 bájt) hossza; a végpont 401-e a munkamenet végét jelenti, a 429-e és a hálózati hibája
    memória-módot (6.5).
  - **F3b-2 - a helyi tár (O3 + O6), React nélkül.** Kulcsok HKDF-fel (natív WebCrypto) az
    MK-ból: *böngésző-só* (32 véletlen bájt a saját IndexedDB-adatbázisában, `notes-browser`; nem
    titok, de állandónak kell lennie: egy böngésző-szintű zár (Web Locks) alatt születik, hogy
    egyszerre nyíló lapok se szülhessenek kettőt, és `strict` tartóssággal íródik -
    `sync/browserSalt.ts`); *eszköz-azonosító*
    = HKDF(MK, böngésző-só) - fiókonként más ugyanabban a böngészőben, tehát a szerver nem tudja
    összekapcsolni a két fiókot, amelyik egy böngészőt használ (a böngészőnként egyetlen
    véletlen azonosító ezt elárulná); *adatbázis-név* ugyanígy (hexa, a fióknév nem látszik);
    *fej-, elem- és címke-kulcs* = HKDF(MK, só = eszköz-titok), célonként külön info: a fej-kulcs
    a szekció kis fejét titkosítja, az elem-kulcs mindent, ami elem-adatot hordoz (a részeket, a
    gyűjtő-rekordokat, a nagy elemek rekordjait), a címke-kulcs pedig HMAC-cal a szekció NEVE
    helyett álló címkét számolja - a lemezen a rekordok kulcsában így nem a szekció neve áll
    (`e2ee/localKeys.ts`; a nevek a C+ szerkezetéből, 2026-11-26). Egy nyílt
    **kulcs-ujjlenyomat** (külön HKDF-cél, az adatbázis meta-rekordjában) választja szét a két
    esetet, ami különben ugyanúgy nézne ki: eltér = az eszköz-titok cserélődött (kijelentkezés
    máshol, 7 nap) → csendes kiürítés + teljes szinkron; egyezik, de egy rekord GCM-je bukik =
    integritás-hiba → csak az a rekord esik ki, a többiről a szekció teljes újraszinkronja dönt,
    és jelentés készül (6.5, a kiürítés 2. pontja). Az ujjlenyomat nem ad új próbakövet (bármelyik
    titkosított rekord ugyanannyit árul el a kulcsról), és aki a lemezre ír, az átírásával csak
    egy jelentést nyelhet el - tartalmat nem csempészhet be. **Tárolás - a user döntése,
    2026-11-05 („C+"):** szekciónként
    256 **rész**, az azonosító hash-e szerint (ugyanaz a felosztás, mint a memóriabeli tükör
    részei, `sync/itemMap.ts`); egy rész a saját elemeinek metaadatát ÉS tartalmát hordozza, és egy
    lap pontosan azokat a részeket írja újra, amelyek változtak. Mellé szekciónként egy kis **fej**
    (kurzor, `complete`, a részek verziói, a CAS-token). Minden lap, ami nem zárja a futást (az első
    szinkron és az újrakezdési kör lapjai, és egy teljes tükrön a több lapos delta is), egy
    hozzáfűzött **gyűjtő-rekordba** ír; a részeket a futás záró lapja építi fel egyszer, és utána
    nem marad gyűjtő-rekord - így laponként folytatható, és nem írja újra lapról lapra az
    egészet. A nagy elem (kb.
    64 KB fölött) saját rekordot kap. AAD a 6.5 szerint, a verziókkal. Miért nem a korábbi terv
    (sűrű vödrök + egy manifest): az minden lapnál a TELJES manifestet írta volna újra (50 000
    elemnél MB-ok egy egyelemes deltánál is), a vödrei a létrehozás ideje szerint csoportosítottak
    (a lemezen látszott volna, régi vagy új elem változott), és a törlések miatt töredeztek
    (tömörítés kellett volna). **Egy lap = egy IndexedDB-tranzakció** (a fej és a változott részek
    együtt): egy összeomlás az előző, konzisztens állapotot hagyja. A `complete` nélkül egy félbeszakadt első szinkron
    részhalmaza teljes listának látszana. Egy TELJES, régebbi pillanatkép visszacsempészése
    helyben nem észlelhető, de ártalmatlan: a régebbi kurzorról a szerver többet küld.
    Írhatatlan tár → memória-mód, kapu nélkül. Teszt: egy közös tár-szerződés
    (`sync/storeContract.ts`) mindkét háttéren - a memória-tár jsdom-ban, az IndexedDB-tár valódi
    böngészőkben: Chromiumban, Firefoxban és WebKitben (böngésző-mód, `*.browser.test.ts`;
    `fake-indexeddb` nincs, a user döntése 2026-10-23; több motor, a user kérése 2026-11-26:
    „nemcsak nálam kell működnie").
    - **✅ A tiszta mag és a memória-tár - KÉSZ (2026-11-05), NEM élesítve.** `sync/mirror.ts`: a lap
      alkalmazása kriptó és tár nélkül (folytonosság-őr, ismétlődő azonosító, sorszám-szabály elemre
      és sírkőre, sérült elem az utolsó ép példánnyal, újrakezdés „mark-and-sweep"-pel - l. F3b-3 -,
      `complete`, elemszám); a kimenet ADAT (`Change` + az új tükör), a tár csak tárol.
      `sync/store.ts`: a felület, átlátszatlan verzióval, ami korszakot is hordoz - egy törlés előtti
      verzió a törlés után sem ír (ABA-őr). A tárból szekciónként egy TÍPUSOS kezelő kérhető
      (`SectionStore`, névenként egy): a szekció tükrét ez tartja, így a tartalom típusa nem vész el
      egy közös térképben (a TypeScript típusa futáskor nem létezik, a hívónak csak `as`-szal lehetne
      visszaadni), és a `commit` nem szélesíthető. A régi felületen egy ismeretlen alakú változás az
      idézet-szekcióba gond nélkül lefordult (fordító-próba, 2026-12-02); most a fordító elutasítja, és
      ezt fordítási teszt őrzi. `sync/memoryStore.ts` + `sync/storeContract.ts` (két szekcióval). **MÉRVE (a Pi-n, 50 000 elem, ~középkategóriás telefon):** egy sima `Map`
      lapról lapra másolása 64-172 ms, tehát egy egyelemes delta is ennyibe került volna. A tükör
      ezért szerkezetileg megosztott térképen él (`sync/itemMap.ts`: 256 rész az azonosító hash-e
      szerint, egy lap csak az érintett részeket másolja): 1-10 elemes delta 1-5 ms, üres delta 0 ms,
      az első teljes szinkron 50 lapon 1,2 s (lap-medián 20 ms); a ritka újrakezdés (50 000 elem
      jelölése, ill. söprése) ~200 ms. Az AAD-címke egy forrásból jön (`Quotes/quoteSection.ts`);
      arany boríték köti a szerveren tárolt alakhoz (a backend befagyasztott vektora,
      `quoteContent.test.ts`), szerződés-teszt a mentés-visszafejtő címkéjéhez
      (`frontendContract.test.js`: a mentésfájl neve = `Quotes.exportName`).
    - **✅ Az IndexedDB-tár - KÉSZ (2026-12-02), NEM élesítve.** `sync/idb.ts`: egy írás KÉSZ
      műveletlista (adat, nem callback) egyetlen tranzakcióban, a kriptó mind előtte - a tranzakció
      így nem záródhat be egy várakozás alatt -, feltétellel (CAS) egy rekord tokenjére; a kimenet
      sikeres, ütközés vagy elérhetetlen (a tele kvóta is), a programozói hiba hangos.
      `sync/indexedDbStore.ts`: a fenti C+ szerkezet, a rekordok kulcsában a szekció címkéjével. Egy
      írás feltétele a meta-rekord KORSZAKA (egy törlés újat ad) és a szekció fejének tokenje. A
      meta az ujjlenyomatot is hordozza, és a tár csak a saját kulcsainak adatbázisán dolgozik: egy
      régi kulcsú lap a más kulcsú rekordokat nem nézheti sérültnek, és nem „javíthatja ki" őket. A
      metát megnyitáskor a `prepareDatabase` készíti elő, zár nélkül, feltételes írással. Egy
      szekció első betöltése mindent ellenőriz (GCM, a fej verziói, séma); egy hibás rekord elemei
      kiesnek, a szekció a túlélőkből újraíródik kurzor nélkül, és a teljes újraszinkron dönt a
      többiről. A tár tükre változtathatatlan (mélyen fagyasztva), így a hívó sem írhatja át a
      tárolt elemet; a fagyasztás a betöltés legfeljebb 7%-a. **A gyűjtő-szabály MÉRVE:** öt lap ezer-ezer változással (egy
      másik eszközön végzett tömeges szerkesztés vagy import) laponként az egész tárat írta volna
      újra; a záró lapig gyűjtve 4× fojtással 8,2 s helyett 2,0 s. **MÉRVE (50 000 idézet, a valódi
      tár és kulcsok, 2026-12-01/02; a mérőszkriptek a repón kívül élnek):**

      | | telefon (célkészülék, Chrome) | laptop 1× / 4× (Chrome) | Pi 4: Chromium / Firefox / WebKit |
      |---|---|---|---|
      | első teljes szinkron, 50 lap (mag + tár, hálózat és borítékok nélkül) | 2,3 s | 1,6 / 4,6 s | 8,2 / 11,5 / 9,6 s |
      | hideg betöltés | 0,48 s (a Chrome újraindítása után 0,60 s) | 0,35 / 1,29 s | 2,8 / 3,3 / 3,0 s |
      | 1 elemes delta | 30 ms | 12 / 18 ms | 28 / 31 / 27 ms |
      | 1000 elemes delta, egy lapon | 0,46 s | 0,39 / 1,57 s | 3,5 / 4,8 / 3,9 s |
      | 5 lapos delta, laponként 1000 változással | 0,69 s | 0,63 / 2,0 s | 4,1 / 6,0 / 4,6 s |
      | újrakezdési kör | 3,9 s | 2,4 / 7,5 s | 12,5 / 16,5 / 15,6 s |

      A tükör 81 MB a JS-kupacban (Chromium). A Pi CPU-jában nincs AES-utasítás, ott a visszafejtés
      1,0-1,3 s a betöltésből (a telefonon 22 ms): a Pi a gyenge, AES-gyorsítás nélküli eszköz
      pesszimista mintája. A telefonon a betöltés felét maga az IndexedDB-olvasás adja (258 ms; a
      korábbi elrendezés 98 vödrének olvasása 139 ms volt). **Mitől - MÉRVE (2026-12-03):** ugyanannyi
      (~31 MB) véletlen bájtot különböző rekordszámmal olvasva Chromiumban a rekordok SZÁMA a költség,
      nem a bájtoké: 98 rekord a telefonon 110 ms, 256 rekord 250 ms (laptopon 1×-en 81 / 120 ms, a
      Pi-n 414 / 732 ms); Firefoxban és WebKitben (SQLite) a különbség legfeljebb 10%. A Chromium a
      64 KB fölötti értéket külön fájlba írja (a 256 rész ilyen), de nem a fájl a drága: a 64 KB
      alatti, az adatbázisba írt 512 és 1024 rekord sem gyorsabb a 256-nál (a laptopon és a Pi-n
      lassabb). A törölt gyűjtő-rekordok sírkövei és egy perc üresjárat (a háttér-tömörítésnek) nem
      számít, és a Chrome újraindítása után is ugyanez jön ki. Kevesebb, nagyobb rész gyorsabban
      olvasódna, de egy egyelemes változás nagyobb részt írna és olvasna újra: ez a C+ elrendezés
      kérdése, külön döntés. **A fejjel kezdő, kulcsonkénti hideg olvasás** Chromiumban és WebKitben
      gyorsabb (a Pi-n 28 / 35%-kal, a telefonon 37%-kal), Firefoxban viszont 68-81%-kal lassabb; az
      előre rögzített mérce szerint (a telefonon vagy 4×-en legalább 10%-kal gyorsabb, és egyik
      motoron sem lassabb 5%-nál többel - a user döntése, 2026-12-03) a hideg betöltés
      tartomány-olvasás marad. 10 000 idézet hideg betöltése 4×-en 0,33 s. A lemezen (a
      profil valódi fájlmérete; az élő adat 31,5 MB) a Chromium-profil 34-42 MB, a Firefox és a
      WebKit (SQLite) a felszabadult helyet nem adja vissza azonnal: 63-95 MB; a böngésző becslése
      (`navigator.storage.estimate()`) ettől eltér, WebKitben többszörösen. Az újrakezdési kör
      jelölő lapja (4×-en 1,9 s, és a lemezen +31,5 MB) az F3b-3-ban utasítássá válik, és nem másolja le a
      meglévő elemeket (a user döntése, 2026-12-01).
    - **✅ A nyitó - KÉSZ (2026-12-02), NEM élesítve.** `sync/openLocalStore.ts` köti össze a láncot:
      kapu (biztonságos kontextus, IndexedDB, Web Locks) → böngésző-só → eszköz-azonosító és
      adatbázis-név → eszköz-titok → helyi kulcsok (a titok bájtjai utána nullázva, hibánál is) →
      adatbázis → a meta előkészítése. A kimenet: lemezes tár (és hogy az előkészítés üresen
      kezdett-e: új adatbázis, kicserélt kulcsok vagy rossz alakú meta), memória-tár az okával
      (hiányzó képesség; elérhetetlen só, eszköz-titok vagy adatbázis; nyitás közben elvesztett
      kapcsolat), a munkamenet vége (a titok-végpont 401-e), vagy lemondás: a hívó jelére, vagy ha a
      mesterkulcs a levezetés közben eltűnt (a levezetést a kulcs modulja futtatja, a nyers kulcsot a
      nyitó sem látja; `masterKeySession.ts` `deriveFromMasterKey`). Az elvesztett kapcsolat
      jelzése csak egy már átadott tárra szól. Egy régebbi app-verzió az újabb formátumú adatbázist
      nem nyitja meg, tehát nem is írja: memória-módban fut. Az F3b-2 3. pontjának mutáció-próbái
      (a tranzakciós réteg, a só és a kulcsok, a tár, a fagyasztás, a nyitó a meta-ellenőrzéssel, a
      gyűjtő-szabály) összesen 118 mutánssal futottak. Hat ekvivalens volt (azonos viselkedés, vagy
      csak a sebesség, illetve a memória más), három pedig tesztrést mutatott, és ezekre teszt
      került: a só ki nem írt születése, egy gyűjtő-rekordban álló nagy-hivatkozás, és egy nagy elem
      séma-hibája, amit a tár rész-hibának jelenthetett volna. A többit a tesztek elkapták.
    - **✅ A részleges betöltés - KÉSZ (2026-12-03), NEM élesítve.** Az F3b-3 terve szerint egy
      szekciót egy lap szinkronizál, a többi „a szekció előrelépett" jelzésre a tárból olvas - eddig
      minden távoli változás után minden más lapban egy teljes betöltéssel (a telefonon ~0,6 s,
      4×-en ~1,2 s). Egy már betöltött szekció újratöltése ezért csak a változást olvassa
      (`sync/indexedDbStore.ts`). Előbb a meta-rekordot, a szekció kulcsait (érték nélkül) és a
      fejet: ha a fej BÁJTRA ugyanaz, mint amit a lap legutóbb ellenőrzött vagy írt, és a kulcsok a
      vártak, ugyanaz a tükör-objektum jön vissza, visszafejtés nélkül (a felület így nem rajzol
      újra). Nem a fej nyílt tokenje dönt: azt bárki visszaírhatná, aki a lemezre ír, és így egy
      változást elrejthetne egy másik lap elől. Különben a visszafejtett fej verzióiból kiderül, mely
      részek és gyűjtő-rekordok változtak; egy második olvasás csak azokat hozza (a fejjel együtt:
      ha az közben megint változott, elölről), ugyanúgy teljesen ellenőrizve, és a változatlan elemek
      a régi objektumok maradnak - csak az érintett kártya rajzolódik újra. Egy lezárult futás után a
      lap a saját gyűjtő-rekordjai által érintett részeket is újraépíti: azokban a tükre gyűjtött
      elemeket hordozott, a lemezen pedig a rész verziója akkor sem változik, ha előtte és utána sincs
      rekordja. Bármi váratlan (más korszak, ismeretlen, hiányzó vagy fölös rekord, hiba abban, amit
      olvasott) teljes betöltést indít, ami a szokott módon javít és jelent. Egy szekció első
      betöltése egy lapban mindig teljes; a zároláskor lezárt tár (`close`) feloldás után újranyílik,
      tehát újra teljesen tölt be. **A mérleg (a user döntése, 2026-12-03):** a változatlan rekordot a
      részleges út nem ellenőrzi újra. Egy lemezen átírt változatlan rész a következő teljes
      betöltésen derül ki, vagy egy saját írás a hiteles memóriabeli tartalommal jelentés nélkül
      felülírja. Rontott tartalom így sem kerül be, és elbújni csak a futó böngésző profiljába írva
      tud - az ilyen író a lap memóriáját is olvashatja (1., kliens-oldali kompromittálás). **Teszt:**
      a mérce mindenütt egy friss példány teljes betöltése egy másik lap írásai után (törlés, nagy
      elem, gyűjtő-rekordok és lezárásuk, újrakezdési kör, törlés és javítás egy másik lapon, írás a
      két olvasás között, a lemezre író esetei), és a lap utána helyesen ír tovább. A mutáció-próba 33
      mutánsából egy ekvivalens (a nyílt verzió vizsgálata csak korai kilépés: a verziót az AAD is
      köti), a többit a hozzá írt teszt fogja. **MÉRVE (50 000 idézet, a valódi tár, 2026-12-03; egy
      lap ír, egy másik újratölt; a mérőszkriptek a repón kívül élnek):**

      | | telefon (Chrome) | laptop 1× / 4× (Chrome) | Pi 4: Chromium / Firefox / WebKit |
      |---|---|---|---|
      | újratöltés, ha semmi nem változott | 2,6 ms | 1,3 / 2,2 ms | 7,6 / 53 / 9 ms |
      | egyelemes változás után | 9 ms | 4,4 / 12 ms | 30 / 118 / 32 ms |
      | tízelemes változás után | 28 ms | 16 / 59 ms | 123 / 257 / 130 ms |
      | ezerelemes változás után | 0,54 s | 0,35 / 1,39 s | 2,95 / 3,50 / 2,87 s |
      | a régi út: teljes betöltés ugyanott | 0,58 s | 0,31 / 1,17 s | 2,73 / 2,95 / 2,80 s |
      | több lapos delta, egy nem záró lap után | 27-35 ms | 14-16 / 53-63 ms | 86-96 / 197-230 / 74-91 ms |

      Ezer véletlen elem a 256 részből ~251-et érint: ott a részleges út a teljessel nagyjából
      egyforma (a telefonon 6%-kal gyorsabb, a laptopon 4×-en és Firefoxban 19%-kal lassabb - az
      elem-szintű összevetés ára, Firefoxban a kulcsonkénti olvasásé is). Ritka eset (tömeges
      szerkesztés, import, szerver-oldali újrakezdés), és ott is csak a változott ~1000 kártya
      rajzolódik újra. Firefoxban a Pi-n már a változatlan eset egyetlen rövid olvasása is ~50 ms.
    - **✅ A kulcsbájtok felülírása - KÉSZ (2026-12-04), NEM élesítve.** Egy elengedett bájttömb
      tartalma a memóriában marad, amíg a helyét valami más felül nem írja, a szemétgyűjtés után is
      (MÉRVE 2026-12-03, a Pi-n, Chromium 156-tal: a lap folyamatának memóriájában kerestük a kulcs
      bájtsorozatát; a hivatkozás elengedése után egy példánya megmaradt, a felülírás után egy sem).
      A kód ezért minden kulcsot felülír, amit elenged: a mesterkulcsot az eldobásakor és a
      cseréjekor, a másik laptól fölöslegesen kapottat, és a bukott regisztráció friss kulcsát
      (`masterKeySession.ts`); a KEK-et minden becsomagolás és kibontás után, rossz jelszónál is - a
      jelszóból származó kulcs a modulból ki sem jut, kifelé csak a két művelet megy
      (`e2ee/masterKey.ts`); a piszkozat-kulcs saját másolatát az eldobásakor és a cseréjekor
      (`draftCrypto.ts`), a válaszból dekódolt példányát pedig az átadás után, vagy ha egy már véget
      ért munkamenethez érkezik (`draftKeySession.ts`). Az eszköz-titkot a helyi tár nyitója már
      eddig is felülírta, a kulcsok levezetése után (`sync/openLocalStore.ts`). A felülírás új hibát
      nyithatna: aki egy kulcsra a felülírás után is hivatkozik, egy mindenki által ismert, csupa
      nulla kulccsal dolgozna. A közös titkosító primitív ezért ilyen kulccsal se nem titkosít, se
      nem fejt vissza (`e2ee/aead.ts`), a másik laptól kapott kulcsot pedig a lap csak 32 bájtosan
      és nem csupa nullán veszi át. A felülírás a saját tömbjeinkre hat: nem éri el a szövegeket
      (egy JavaScript-szöveg nem írható felül: a jelszó, a kulcsok base64 alakja, a visszafejtett
      tartalom), sem a könyvtárak és a böngésző saját másolatait (például az Argon2 WASM-memóriáját;
      a lapok közti üzenetekben a kulcs azóta csak titkosítva jár, l. lent). A mutáció-próba 21
      mutánsát a hozzá írt teszt fogta meg; egyet (a dekódolási hiba elkapásának kivételét) először
      csak a futás végi kezeletlen hiba jelezte, ezért a tesztje azóta maga figyeli az ilyen hibát.
    - **✅ A kulcs a lapok között csak titkosítva jár - KÉSZ (2026-12-09), NEM élesítve.** A lapok
      közti csatorna (`BroadcastChannel`) üzenete a böngésző fő folyamatán megy át: ez a böngésző
      bezárásáig él, és amit őriz, azt egy lap nem tudja felülírni. MÉRVE (2026-12-08, a Pi-n, Chromium
      156-tal, a böngésző folyamatainak memóriáját végigolvasva): a korábban nyersen küldött kulcs
      közvetlenül az átadás után 3 futásból 3-szor ott volt a fő folyamatban (base64-szövegként 3-ból
      2-szer), és nyers bájtként két futásban akkor is megmaradt, amikor a lapok a saját másolatukat
      már felülírták. A csatornán ezért csak titkosított kulcs jár (`e2ee/keyHandover.ts`, az ECIES
      néven ismert minta szerint): a zárolt lap egyszer használatos P-256 kulcspárral kér, a feloldott
      lap a saját, szintén egyszer használatos kulcspárjával ECDH-t számol, a közös titokból
      HKDF-SHA-256-tal AES-GCM-kulcsot vezet le, és azzal adja át a mesterkulcsot; feloldáskor csak
      annyit jelez, hogy van kulcsa, és a zárolt lapok erre kérnek. A levezetés a beiratkozás
      becsomagolt kulcsához is kötött, így egy lap csak a saját fiókja kulcsát veszi át. Kijelentkezve
      egy lap nem kér és nem vesz át semmit (a korábbi úton a feloldáskor szétküldött kulcsot a
      kijelentkezett lap is átvette). Az új úton 2×3 futásban (ismert és véletlen kulcsokkal) sem a fő,
      sem a hálózati, sem a GPU-folyamatban nem volt se mesterkulcs, se egyszer használatos titok; egy
      átadás a Pi-n 15-18 ms, a lock-képernyő előtti 300 ms-os várakozás töredéke. **A másik lap
      nyilvános kulcsát a kód maga ellenőrzi** (pont-e a görbén; SEC 1, NIST SP 800-56A): MÉRVE
      (2026-12-09) a Chromium és a Firefox a görbén kívüli pontot az importnál elutasítja, a WebKit (a
      Playwright linuxos buildje) nem, és a (0, 0) „pontra" 50 titkos kulcsból 18-szor csupa nulla,
      bárki által kiszámolható közös titkot adott. A tesztek a protokollt egy független
      implementációval és a Node kriptójával számolt arany vektorral mérik, mindhárom motorban.
      A mutáció-próba 54 mutánsából 50-et a hozzá írt teszt fogott meg; a pont-ellenőrzés elhagyását a
      jsdom-teszt (az import elé tett kémmel, mert a Node a rossz pontot maga is elutasítja) és a
      böngésző-teszt a WebKitben külön-külön is jelzi. Egyet (a függő kérés nélküli újrakérést) először
      csak a futás végi kezeletlen hiba jelezte, ezért az átadás tesztjei azóta az eseménykezelő
      kivételét is figyelik. A maradék négy viselkedésben azonos: a két koordináta null-vizsgálata (a
      TypeScript nem engedné elhagyni, futás közben a hiba ugyanúgy elutasítást ad), a bájt-mezők
      `ArrayBuffer.isView`-vizsgálata (típusőr: a típuscímke vizsgálata ugyanazt kizárja), és az
      `app.tsx`-ben a zárolt beiratkozás „nincs kulcs" feltétele (helyben zároló út nincs: a kulcsot
      csak a kijelentkezés dobja el, a beiratkozással együtt).
  - **F3b-3 - a szinkron-motor.** `fetch` - az axios csak a teljes törzs után tér vissza, a
    lap-átfedéshez viszont a fejléc kell előbb; a 401-, időtúllépés- és szerződés-hiba-szabályok
    közös segédből, hogy ne csússzanak el a `handleAxios`-tól. Legfeljebb 2 úton lévő kérés,
    sorrendi feldolgozás, hibánál `AbortController`. Valibot-séma + a fejléc-törzs kötés
    (`done` ⇔ van `count` és nincs `Sync-Next`; különben a fejléc pontosan a törzs `cursor`-a) -
    eltérésnél a lap nem kerül be. A sírkő csak a nála régebbi helyi elemet törli; `reset`
    bármelyik lapon jöhet (a lap egy friss teljes szinkron első lapja), és a tükör **„mark-and-
    sweep"** szerint frissül (a user döntése, 2026-11-05; kész, `sync/mirror.ts`): a meglévő elemek
    megerősítetlenek lesznek, az újra hozottak a seq-üktől FÜGGETLENÜL felülírnak (egy visszaállított
    adatbázis számlálója kisebb is lehet), és a kör záró lapja kisöpri, amit nem hozott újra. Így a
    sérült elem utolsó ép helyi példánya az újrakezdést is túléli, és a lista közben nem ürül ki; a
    biztonságon nem változtat (a lemezen a törölt bájt úgyis megmarad, a valódi törlés az eszköz-titoké,
    6.5). Elemszám-riasztó minden `done` lapnál. **Eldöntve (a user, 2026-11-05):** (1)
    elemszám-eltérésnél a SZEKCIÓ indul újra (kurzor nélkül, mark-and-sweep-pel), és amit a kör nem
    hoz vissza, az karanténba kerül (6.5) - a többi szekció és a sérült elemek ép példányai maradnak;
    (2) memória-módban a tár laponként külön él, tehát ott minden lap maga szinkronizál (a csatorna-
    jelzés ott csak „szinkronizálj" indító); elérhetetlen eszköz-titoknál a lap a háttérben
    újrapróbálja, és megérkezéskor a rendes tárra vált. (3) A padló alatti, máshol törölt elem a kör
    végéig látszik - elfogadva (a meglévő sírkövek a saját lapjukkal érkeznek). (4) **Visszagörgetés-
    észlelés:** minden tartalom egy mindig növekvő `rev`-et hordoz a TITKOSÍTOTT részben (mentéskor
    +1); ha a szerver egy elemnek kisebb `rev`-ű változatát adja, mint amit az eszköz már látott, a
    tükör a helyi, újabb példányt tartja meg, megjelöli, és jelent - így a szerver egy régebbi, de ép
    borítékot sem csempészhet vissza észrevétlenül (és egy mentésből visszaállított adatbázis után a
    mentés óta készült helyi változatok sem vesznek el). **Vészfék: legfeljebb EGY
    automatikus teljes újraszinkron 24 órán belül** (a user döntése, 2026-10-21). Csak egy nem üres
    tükör teljes újraszinkronja számít (szerver-`reset`, riasztó, integritás-hiba); a várt
    esetek (kijelentkezés máshol, 7 nap távollét) nem. A második nem indul el magától: „A lista
    most nem érhető el." + Újra (a kézi út mindig nyitva) + jelentés; az állapota újratöltést is
    túlél. Indok: a ritka jogos második eset ára egy kattintás, a lazább határé egy újabb teljes
    letöltés (50 000 idézetnél ~42 MB, 6.2 G) és a hiba késői észlelése. **Web Locks:**
    szekciónként egy lap szinkronizál, a többi `BroadcastChannel`-en csak annyit kap: „a szekció
    előrelépett" (tartalom nem megy át). **Mikor:** induláskor/feloldáskor, minden saját írás (a
    törlés is) után, lap-visszatéréskor, másik lap jelzésére, és látható lapon percenként;
    rejtett lapon soha. A háttér-szinkron nem villan: üres deltánál a tár ugyanazt a
    pillanatképet adja (nincs újrarajzolás - teszt render-számlálóval), változáskor csak az
    érintett kártya frissül; húzás és nyitott szerkesztő alatt a távoli változás vár. ⚠ A
    háttér-szinkron nem keltheti az AKTIVITÁS látszatát: az F3b-0 óta a tétlenség
    böngésző-szintű, tehát egy hamis bemenet-esemény MINDEN lapot nyitva tartana. A tétlenség
    órája ezért csak valódi bemenetre lép, a szinkron okozta esemény nem számít - teszt + fej
    nélküli Chrome.
    Visszafejtés a főszálon, WebCrypto-val (4×-en ~2,4× gyorsabb a @noble-nél, 6.2 C; ugyanaz a
    formátum két implementációval → kereszt-teszt); ha egy lap feldolgozása 4×-en 50 ms fölött
    tart, az F3c Workerébe költözik. `persist()` egyszer, az első teljes szinkron után (D8).
  - **Hibás boríték** (egy elem nem fejthető vissza, vagy a tartalma nem illik a sémára): a
    szinkron nem áll meg, és nem indul újraszinkron (ugyanazt kapnánk). A két eset szétválik: ha
    a GCM bukik, a boríték nem a mi kulcsunkkal, nem ehhez a helyhez készült - sérülés, kliens-
    hiba, vagy aki az adatbázisba közvetlenül ír (az API a rossz alakot íráskor elutasítja); ha
    a GCM rendben, de a séma nem, azt a mi kódunk írta (verzió-eltérés). Az **utolsó ép helyi
    példány megmarad** (a hibás verzió nem írja felül, csak megjelöli). A kártya a saját helyén
    áll; ha van ép példány, azt mutatja, jelölve („a szerveren sérült - ez az utolsó ép
    változata ezen az eszközön"), ha nincs, kimondja, hogy a tartalom senki számára nem
    olvasható. Törlés csak a szerkesztőből, kimondott szöveggel. Későbbi tétel (11.):
    visszaállítás a helyi ép példányból.
  - **Jelentés - debugolható, a nyílt tartalom nélkül.** Külön, HITELESÍTETT végpont (a publikus
    `/client-error` szűk marad, mert bárki hívhatja), fiókonkénti korláttal, szigorú
    validátorral (CLAUDE.md 8.). Mezők: a hiba fajtája (GCM / JSON / séma / elemszám /
    fejléc≠törzs / vészfék / helyi integritás), szekció, elem `_id`, művelet (szinkron /
    szerkesztő), séma-hibánál a mező útja + az elvárt és a kapott TÍPUS, build-azonosító,
    eszköz-azonosító; a szerver hozzáteszi a felhasználót, az elem `seq`-jét, a boríték méretét
    és SHA-256-ját (a napi mentésekben visszakereshető, mikor volt még ép). SOHA: nyílt tartalom,
    kulcs, és a valibot-hiba `received`/`input`/`message` mezője - azokban a NYÍLT érték áll.
    Elemenként egyszer oldalbetöltésenként.
  - **F3b-4 - átállás: a quotes a tükörből.** A lista teljes tükörnél azonnal rajzol (utána jön a
    delta); első szinkronnál karika, a letöltött elemszámmal; frissítési hibánál meglévő
    tükörrel a lista marad, alatta „A lista frissítése nem sikerült." + Újra, tükör nélkül a mai
    `LoadFailedNotice`. A kártya kész tartalmat kap. A szerkesztő sorszám-léptetője és a
    szomszédok a tükörből jönnek (nem teljes tükörnél a szerkesztő vár); a `readForEdit` marad.
    Mentés és törlés után a felület MEGVÁRJA a deltát (időkorláttal), és csak utána navigál; ha
    a delta épp nem jön, a szerver által visszaigazolt törlés helyben rejtve marad a sírkőig. A
    húzás optimista, a deltáig tartva, bukásnál vissza (versenyhelyzet-őr + teszt). A
    kijelentkezés a helyi adatbázist az MK eldobása ELŐTT törli (helyet szabadít - a biztonságot
    az eszköz-titok törlése adja). TÖRLŐDIK: a `POST /quotes` lista és a `/quotes/order`
    (backend, `endpoints.ts`, tesztek). A kliens rendezése `(order, _id)` = a szerveré:
    szerződés-teszt. A „403 = már törölve" (a törölt elemre a tulajdon-ellenőrzés 403-at ad) a
    `DeleteAndModal`-ban már megvan - ide teszt kerül.
  - **F3b-5 - mérés + lezárás.** Telefonon és 4×-es fojtással: az első teljes szinkron 50 000
    idézettel (idő, a leghosszabb főszál-feladat, IndexedDB-méret), hideg indítás, delta, és a
    `persist()` válasza éles HTTPS-originen. Mellé a függő mérés: a szinkron globális olvasási
    plafonja (6.4 e).
  - **Biztonságos kontextus:** a WebCrypto, a Web Locks és a `persist()` csak HTTPS-en vagy
    `localhost`-on él, ezért az E2EE-szekció biztonságos kontextust KÖVETEL (kapu - HTTP-n az
    E2EE úgyis díszlet, 2.). A fejlesztői ellenőrzés fej nélküli Chrome-mal, `localhost`-on megy.
- **F3c - keresés:** szókincs-index Web Workerben (építés, delta-réteg, tömörítés), a mód-döntés
  (`A ∧ ¬S`), szerző-szűrés és -javaslat - a törölt backend-tesztek eseteivel.
- **F3d - felület:** ablakozott rács + húzás (D4), a 6.1 listája visszahozva; a betöltő
  effektek versenyhelyzet-őrrel ÉS teszttel (CLAUDE.md 3. pont).
- **F3e - lezárás:** a CLAUDE.md skálakövetelmény-pontjának MEGOLDÁSA átírva (szerveroldali
  lapozás/keresés → helyi index + ablakos szinkron), memóriák, ez a szakasz rövidítve.

### 6.7 Telefonos mérés (M0c)

**Kész:** az alapkör a user telefonján (6.2 F) és a hálózati szakasz otthoni Wi-Fin, a
telefonon és 4×-es fojtással (6.2 G, 2026-10-05) - ebből a D5 újranézve. **A mobilnet +
WireGuard mérés elmaradt** (a user döntése: mobiladat, ~420 MB lett volna); a D5-höz nem
kellett, mert az otthoni feltöltés felső korlátja alsó korlátot ad az időre. Ami így nem
ismert: a valódi úton mért pontos idő, és hogy a lapok közti szünet mennyibe kerül mobilneten
(a lap-átfedés ezt formától függetlenül elrejti). Ha egyszer adódik, idegen Wi-Fin (mobiladat
nélkül) egy ~50 MB-os célzott futás pontosíthatja - nem feltétele semminek. **Az 50 000 idézet
és a 10 000 jegyzet is lefutott** (2026-12-02; 6.2 F). Gyengébb eszközre
utánzással mérünk, valódi gyengébb telefon nem kell.

Privát mérőlap a claude.ai-on (a link a projekt memóriájában; HTTPS kell hozzá, mert a
WebCrypto és a tárhely-API-k csak biztonságos kontextusban élnek - a Pi-n ez még nincs).
Ugyanazt méri, mint a C) és az E) tábla (kitalált adaton), és az eredményt a lap saját
tárolójába menti. A hálózati szakaszt egy adatbázis nélküli mérő-szerver adja a Pi-n (saját
lappal, a repón kívül; 6.2 G). ⚠ A mérőlap a claude.ai keretében fut: a tárhely ott
harmadik-féltől származó (partícionált), tehát a `persist()`/kvóta-válasza nem mérvadó az
élő appra.

## 7. Mentés app nélkül is olvasható (kemény követelmény)

E2EE mellett a szerver nem tud nyílt exportot adni (nincs kulcsa). Szállítandó:
1. **Önálló `backend/scripts/decrypt-export.js`** - nyers Node; bemenet: mentés-fájl +
   kulcs, kimenet: nyílt JSON/CSV. Se böngésző, se szerver, se app.
2. A napi export a laptopon, a lehúzó szkriptben fejtődik vissza (ott a kulcs úgyis van)
   → a titkosított lemezen nyílt JSON fekszik, ahogy a követelmény kéri.
3. **Kör-teszt:** titkosított mentés → szkript → ugyanaz a tartalom. Enélkül a „vissza
   lehet állítani" hit, nem tény.

⚠ Feszültség a „nincs helyreállító kulcs" döntéssel: a `decrypt-export.js`-nek is kell
kulcs. Mivel nincs külön helyreállító kulcs, ez a **jelszóból származtatott KEK →
wrapped-MK → MK** úton megy (a szkript is Argon2id-t futtat a megadott jelszóval). Tehát a
mentés visszafejtéséhez a jelszó kell - összhangban a „jelszó az egyetlen út" döntéssel.

## 8. A piszkozat-titkosítás beolvad

A piszkozat-kulcs az E2EE-vel az MK-ból származik (HKDF-fel egy al-kulcs), nem a szerver
adja, így a szerver nem ismeri. A `draftCrypto.ts` AES-GCM-je marad, csak a kulcs forrása
változik.

## 9. Fázisok és sorrend

- **F1 - kriptó-mag** (most, élesítés nélkül): kulcs-hierarchia (MK/KEK/wrapped-MK),
  Argon2id-WASM a kliensen, regisztráció/belépés/feloldás átírása, lock-képernyő,
  boríték-séma a modelleken, AEAD + AAD + egyedi nonce. Mérés külön, loopback
  Express-példányon (a `notes.service`-hez nem nyúlunk).
- **F2 - mentés-visszafejtő** (`decrypt-export.js`) + kör-teszt.
- **F3 - kliens-index + keresés/szűrés + chunk/delta szinkron** (az élesítés előfeltétele;
  terv és mérések a 6. szakaszban). Előtte **F3-0: a sorrend-modell** (6.3/D1) - ✅ KÉSZ
  (2026-10-02), az E2EE-től függetlenül is kellett, mert a sűrű sorszámozás a skálán a
  létrehozást sem bírta.
- **A to-do E2EE-je - az F4 ELŐTT** (a user döntése, 2026-10-21). Ugyanarra a motorra és tárra
  ül (6.6 F3b); a to-do szerver-oldali szűrései és számításai - a kategória- és a színszűrés
  (`/to-dos/category`, `/to-dos/color`), a kategória-lista (`/to-dos/categories`) és a
  `percentage` számítása - a kliensre, a tükörre költöznek. Indok: egy migráció és egy
  globális kiléptetés kettő helyett, a mentés formátuma egyszer változik, és az app csak akkor
  állít E2EE-t, amikor minden szekciója titkosítva áll. Ára: az élesítés később jön.
- **HTTPS** - ingyenes aldomain + Let's Encrypt DNS-01 (eldöntve, 2.; bármikor,
  párhuzamosan).
- **F4 - élesítés:** F1 + F3 + a to-do E2EE + HTTPS + a **hitelesítő kulcs és a kulcsanyag-kapu**
  (3.) + az **automatikus zárolás** TELJES alakja
  (6.3 - a háttérbe tett és a lefagyasztott lapra is, l. 11.) megléte után;
  globális kiléptetés + a saját (kicsi) adat migrációja: tiszta újraregisztráció VAGY egyszeri
  kliens-oldali migráció.

## 10. Tesztstratégia

- **Kör-teszt:** titkosít → szerverre ment → visszaolvas → dekódol → ugyanaz.
- **Nonce-egyediség:** két egymás utáni titkosítás IV-je eltér (mutáció-próbával).
- **AAD-swap elutasítás:** más `_id`/`user` alá tett blob dekódolása HIBÁT dob.
- **Rossz jelszó:** a wrapped-MK kicsomagolása hibát dob, nem ad ki fél-adatot.
- **A szerver-vakság szerződés-tesztje:** a `/login`/`/refresh`/lista-válaszokban NINCS
  nyílt tartalmi mező (alakra illesztve, nem mezőnévre) - a mai `session.test.js` mintája.
- Minden új `if`/kapu MUTÁCIÓ-PRÓBÁVAL (a pontos tesztje bukjon a kivételére).

## 11. Nyitott / mérendő kérdések

- ⏭ **Visszaállítás a napi mentésekből, felhasználónként és szekciónként** (a user döntése,
  2026-11-05; az F4 után): a kliens a saját elemeinek borítékait kéri le a napi mentésekből
  (hitelesített végpont, csak a saját sorai, korláttal), a legújabbtól visszafelé próbálja, és az
  első GCM- és séma-szerint épet tölti vissza. Az „ép" kérdést csak a kulcs birtokosa döntheti el,
  ezért a szerver csak kiszolgál, nem ítél.

- ⬜ Argon2id-paraméterek a KLIENSEN (memória/iteráció) - a szerveroldalitól eltér, mert a
  leggyengébb kliens-eszközön (régi telefon) is elviselhető kell legyen; MÉRENDŐ.
- ⬜ Bundle-hatás: `hash-wasm` mérete (a valibot/@noble mérés-mintája szerint).
- ⬜ Migráció F4-nél: újraregisztráció vs. kliens-oldali migráció.
- ⬜ **F4-ELŐFELTÉTEL - a hitelesítő kulcs** (3.; a user döntése, 2026-10-25): a KEK és a
  hitelesítő kulcs szétválasztása HKDF-fel, az előbelépés álsóval és korláttal, a jelszó-erősség
  ellenőrzése a kliensen. A KEK új levezetése a `decrypt-export.js`-t és a golden-vektort is
  érinti (új arany vektor kell). A fenti migrációs kérdés ezzel együtt dől el.
- ⬜ **F4-ELŐFELTÉTEL - a kulcsanyag-kapu** (3.; a user döntése, 2026-10-25): a `/me` csak a
  nevet és egy „be van iratkozva" jelzőt ad, a zár-képernyő pedig a szerver felé lép be. Őre:
  teszt, hogy süti-alapú válasz soha nem ad kulcsanyagot.
- ⬜ Termék előtt újranézni: helyreállító kulcs hiánya (jelszóvesztés = teljes adatvesztés).
- ⬜ **F4-ELŐFELTÉTEL - a szigorú zárolás** (6.3; a user döntései 2026-10-21, -23 és -25): a lap
  elrejtésekor azonnal (mentés + piszkozat → kulcsnullázás → kitakarás → újratöltés), a
  képernyőzárra az Idle Detection API-val, `pagehide`-ra ugyanígy, visszatéréskor a szabály a
  tartalom előtt, és a munkamenet helyi lezárása, ha az appnak nincs látható lapja (a süti
  közös, ezért a lapoknak egyeztetniük kell). Ez váltja ki a 2026-10-23-i „15 perc után zár a
  rejtett lap" szabályt és a `freeze`-re épülő változatot (a Chrome csak rejtett lapot fagyaszt,
  azt pedig a szigorú mód már zárolta). Az F3b-0 óta a tétlenség a lapok KÖZÖS órájával dolgozik:
  egy visszatérő lap nézete elavult lehet, a döntés előtt a többi lap állását meg kell kérdezni.
  Mérendő: a kitakarás a telefon app-váltójában és a Chrome lapráccsában (szemmel, root
  nélkül), és hogy a lapok közti csatorna üzenetei egy elrejtés és visszatérés körül milyen
  sorrendben érkeznek.
- ✅ F3: a telefonos mérés kész - az 50 000 idézet és a 10 000 jegyzet 2026-12-02-én (6.2 F); a
  D5 újranézve (2026-10-05); a mobilnetes hálózati mérés opcionális (6.7).
- ⏭ Később (a user kérése, 2026-10-21): **visszaállítás a helyi ép példányból** - ha egy elem
  borítékja a szerveren sérült, az F3b tükre megőrzi az utolsó ép helyi példányt (6.6 F3b); egy
  gomb ezt mentené vissza friss borítékkal, ugyanazzal az `_id`-vel.
- ⬜ **Aláírt, verziózott szinkron-manifest** (a szinkron frissességének és teljességének
  ellenőrzése): a GCM az egyes elemeket hitelesíti (a borítékot a helyéhez köti: AAD =
  `section|_id`), a kliens kulcsával aláírt, verziózott manifest (hash-lánccal) az elemek halmazát
  és frissességét is. Így a kliens ellenőrizni tudja, hogy a szerver MINDEN elemet és a
  LEGFRISSEBB változatot adja-e: egy elhallgatott változás, egy régebbi boríték visszaadása vagy
  egy törölt elem visszatérése felismerhető. A szinkron-generáció és a számláló-vízjel (6.4) a
  véletlen visszaesésre való, a manifest a szándékosra is.
- ✅ F3a (MEGOLDVA 2026-10-20): egy adatbázis-visszaállítás után a szekció-számláló
  visszaeshet a kliens szinkron-kurzora alá. A kurzor generációt hordoz; a visszaesést a
  kurzor (a számláló fölött áll) és a számláló-vízjel (íráskor és olvasáskor) észleli, és a
  generáció forog → teljes újraszinkron; kézi út: `rotate-sync-generations.js` (6.4).
