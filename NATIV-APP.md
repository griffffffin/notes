# Natív app - amit csak az tud

A notes webapp minden olyan böngésző-viselkedést kikapcsol, amelyet egy lap kikapcsolhat
(CLAUDE.md: „A böngésző saját mentései és szolgáltatásai"; a lista: `E2EE.md` 1.). Ez a dokumentum
azt gyűjti, ami weblapból NEM kapcsolható ki, de egy natív burokban igen: egy Android-appban,
amely a felületet egy saját WebView-ban futtatja (például Capacitorral). Ezek az érvek a natív
app mellett. Ahol a natív app sem segít, az is itt áll, hogy ne várjunk tőle többet, mint amit
adhat.

## 1. A billentyűzet tanulása

**A korlát.** Az Android-billentyűzet (Gboard és társai) a begépelt szavakat megtanulhatja: a
személyes szótárába veszi őket, és a beállításaitól függően felhőbe is szinkronizálhatja. Egy
titkosított jegyzet szövege így a billentyűzet adatai közé kerülhet, a mi titkosításunkon kívül.

**Amit a weblap meg tud tenni, és megtesz.** A mező saját `autocomplete="off"`-ja és
`autocorrect="off"`-ja (`frontend/src/privateFields.ts`). A Chrome ezekből számolja a
billentyűzetnek szóló jelzőket: az `autocomplete=off` → `TYPE_TEXT_FLAG_NO_SUGGESTIONS` (ne
javasoljon szavakat), az `autocorrect=off` → nincs `TYPE_TEXT_FLAG_AUTO_CORRECT` (ne javítson
automatikusan). A szem-ikonnal láthatóvá tett jelszómezőt a Chrome magától „látható jelszónak"
jelzi (`TYPE_TEXT_VARIATION_VISIBLE_PASSWORD`), azon a billentyűzet amúgy sem javasol.

**Amit a weblap NEM tud.** A „ne tanulj" jelzőt (`EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING`)
egyetlen lap-attribútum sem állítja: a Chromium `ImeUtils`-ában (a lap attribútumait Android-
jelzőkre fordító kód) nincs rá ág. A „ne javasolj" nem ugyanaz, mint a „ne tanulj": hogy a
billentyűzet a javaslatok nélkül is tanul-e, az a billentyűzeten múlik.

**Amit a natív app tud.** A saját WebView-ja beviteli kapcsolatát felülírhatja
(`WebView.onCreateInputConnection` felülírása: az ősosztály hívása után az
`outAttrs.imeOptions`-höz hozzáadja az `IME_FLAG_NO_PERSONALIZED_LEARNING`-et). Ez is kérés a
billentyűzet felé, nem kényszer, de a szabványos kérés, amit a billentyűzetek ismernek.

Források: [Chromium `ImeUtils.java`](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/content/public/android/java/src/org/chromium/content/browser/input/ImeUtils.java),
[Chromium `input_method_controller.cc`](https://chromium.googlesource.com/chromium/src/+/refs/heads/main/third_party/blink/renderer/core/editing/ime/input_method_controller.cc)
(ellenőrizve 2026-10-23).

## 2. Képernyőkép, feladatváltó-pillanatkép, lap-bélyegkép

**A korlát.** Az Android a háttérbe tett app utolsó képéről pillanatképet ment a feladatváltóhoz,
és a Chromium a lapváltóhoz is bélyegképet tárol a lapokról: a saját tervdokumentuma szerint a
memória mellett lemezen is, közösségi jelentések szerint privát módban is (a lemezen nem mértük,
root nélkül nem is mérhető). Mindkettő a megjelenített, visszafejtett tartalom képe.

**Amit a weblap tud.** Elrejtéskor azonnal kitakarja a tartalmat (`E2EE.md` 6.3),
így a később készülő kép már a takarót mutatja. A korábban készülő képet nem éri el, ezért ez
csökkentés, nem tiltás. Szemmel ellenőrizhető: amit az app-váltó és a Chrome lapráccsa mutat, az
a pillanatkép.

**Amit a natív app tud.** Androidon a `FLAG_SECURE` ablak-jelzővel a rendszer nem készít róla
képernyőképet, és a feladatváltóban sem mutatja a tartalmát. iOS-en a háttérbe lépéskor egy
takaró nézet kerül a tartalom fölé, mert a rendszer ekkor készíti a feladatváltó képét.

Források: [a Chromium ThumbnailCache tervezése](https://codereview.chromium.org/262543002/),
[Tor Browser: Android website snapshots](https://gitlab.torproject.org/tpo/applications/tor-browser/-/issues/43038)
(ellenőrizve 2026-10-25).

## 3. A böngésző saját tárolói és szolgáltatásai

Egy WebView-ban futó app nem a Chrome: várhatóan nincs benne a Chrome munkamenet-visszaállítása,
előzménye és szinkronja, fordító-ajánlata, AI-alapú előzmény-keresése és a lapváltó
bélyegképei - ezek a böngésző funkciói, nem a lapmotoré. **Nem mérve:** mielőtt erre építünk,
egy WebView-s próbaappon ugyanazzal a maradvány-méréssel kell ellenőrizni, mint a Chrome-ot
(`E2EE.md` 1.: a munkamenet-fájl mérése).

## 4. A képernyőzár és az alvás

**A korlát.** A kulcsot csak addig lehet eldobni, amíg a kód fut. Alvás alatt (lecsukott laptop)
semmi nem fut, és nem minden platform jelzi a lapnak a képernyőzárat: ahol nem, ott a kulcs az
alvás alatt a memóriában marad (`E2EE.md` 1.).

**Amit a weblap tud.** A lap elrejtésekor dob, és ahol a böngésző engedi, a
képernyőzárra is: az Idle Detection API (`IdleDetector`, Chromium, engedéllyel) jelzi a zárolást
(`E2EE.md` 6.3).

**Amit a natív app tud.** Megkapja az operációs rendszer zárolás- és alvás-eseményét, és a
kulcsot ELŐTTE eldobja: Androidon a képernyő kikapcsolásakor (`ACTION_SCREEN_OFF`), iOS-en a
védett adatok elérhetetlenné válásakor (`protectedDataWillBecomeUnavailable`); egy asztali
burokban az OS alvás- és zárolás-értesítésére (Electronban például a `powerMonitor` `suspend` és
`lock-screen` eseményére). Így dolgoznak az asztali jelszókezelők is.

## 5. Amiben a natív app sem segít: a swap

A kilapozott memória (swap, hibernálás) ellen a natív app sem véd teljesen: a `mlock` csak kis,
a saját folyamatában lévő puffereket rögzíthet (például egy kulcsot), a WebView-ban megjelenített
szöveget nem. A swap védelme az operációs rendszer titkosítása marad (`E2EE.md` 1.).
