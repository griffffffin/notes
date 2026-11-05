#!/bin/bash
# Az app életjelének ellenőrzése: percenként megkérdezi a /health végpontot,
# baj esetén naplóz, e-mailt küld, és (ritkítva) újraindítja a service-t.
#
# MIÉRT KELL, ha a notes.service-ben ott a Restart=always?
# Mert a systemd csak azt látja, FUT-e a folyamat. Azt nem, hogy "fut, de nem
# válaszol" (befagyott esemény-ciklus) vagy "fut, de az adatbázist nem éri el".
# Ezekben az esetekben a Restart=always néma marad, miközben az app
# használhatatlan - épp ezt a rést tömi be ez a szkript.
#
# ŐSZINTE KORLÁT: az újraindítás CSAK akkor gyógyít, ha a baj magában az app
# folyamatában van. Ha a FerretDB vagy a Postgres áll, az újraindítás nem
# segít semmin. Ezért van hűtési idő: inkább hangosan naplózunk, mint hogy
# percenként újraindítgassunk valamit, ami nem attól romlott el.
#
# AZ ÖSSZEOMLÁS IS AZ Ő DOLGA (2026-11-05). Korábban a nem `active` szolgáltatásnál szó
# nélkül kilépett, és egy újraindulási hurok rövid futásait a türelmi idő miatt kihagyta -
# vagyis összeomlásról, hurokról és `failed` állapotról SOHA nem ment levél (2026-09-06-án
# 6,4 perc alatt 169 újraindulás volt, levél nélkül). Most előbb a systemd állapotát nézi:
# összeomlásnál EGY levelet küld incidensenként, és szándékosan NEM indít újra kézzel - a
# systemd fokozatosan ritkítva próbálkozik (notes.service: RestartSteps), és egy kézi
# újraindítás ezt a ritkítást nullázná. Stabil működés után pedig a systemd újraindítás-
# számlálóját nullázza, hogy a következő incidens ismét 1 másodperccel induljon.
#
# A kimenet a journalba megy (a systemd a service stdout-ját odairányítja):
#   journalctl -u notes-health.service

set -uo pipefail

SERVICE="notes.service"
HEALTH_URL="http://127.0.0.1:3001/health"
CURL_TIMEOUT=10

# Két újraindítás között ennyit várunk. Rövidebb idő alatt úgysem derülne ki,
# segített-e; egy tartós külső hibánál (álló adatbázis) pedig percenkénti
# újraindítás-ciklusba kergetne, ami csak a naplót szemeteli.
RESTART_COOLDOWN=600

# Frissen indult appot nem vizsgálunk: az Express felállása, a .env beolvasása és
# az adatbázis-kapcsolat együtt néhány másodperc, ez alatt a /health még nem felel.
# A timer OnBootSec=2min-je csak a BOOT utáni indulást fedi le - egy kézi
# újraindítást (nálunk minden élesítés az) nem, tehát a percenkénti próba simán
# beleeshet az indulásba. Enélkül a szonda egy egészséges, épp induló appot ver
# agyon egy fölösleges újraindítással, és riasztó levelet is küld róla; ez 2026-08-01
# és 08-02 folyamán valóban megtörtént. Ára: egy tényleg induláskor elhaló app
# felfedezése egy körrel (egy perccel) később derül ki - ezt megéri.
START_GRACE=60

# A /run tmpfs: rebootkor ürül, tehát újraindulás után az első hiba azonnal
# kaphat újraindítást, és az értesítés is újraindul tiszta lappal.
# A tesztek (backend/scripts/healthCheck.test.js) egy ideiglenes könyvtárat adnak meg; élesben a
# unit ezt nem állítja, tehát /run.
STATE_DIR="${NOTES_HEALTH_STATE_DIR:-/run}"
LAST_RESTART_FILE="$STATE_DIR/notes-health.last-restart"
# A systemd újraindítás-számlálójának (NRestarts) a legutóbbi körben látott értéke: ha azóta nőtt,
# a systemd magától újraindította az appot - összeomlás volt.
RESTARTS_FILE="$STATE_DIR/notes-health.restarts"
# Ennek a LÉTEZÉSE jelzi, hogy a mostani hibáról MÁR küldtünk levelet. Enélkül
# percenként érkezne ugyanaz az üzenet, amíg a baj tart - egy éjszaka alatt
# több száz levél, amitől a következő valódi riasztás elveszne a zajban.
NOTIFIED_FILE="$STATE_DIR/notes-health.notified"

# Ennyi zavartalan futás után nullázzuk a systemd újraindítás-számlálóját (reset-failed - MÉRVE
# 2026-11-05: futó szolgáltatásnál is nulláz, és utána a következő összeomlás újra RestartSec-kel
# indul). A számláló magától csak kézi indításkor nullázódik: enélkül a hónapok alatt összegyűlt
# ritka összeomlások után egy újabb már a ritkítás végéről (5 perc) indulna, nem 1 másodpercről.
STABLE_AFTER=3600

# Az SMTP-adatok egy gitignore-olt env-fájlból jönnek (600-as jogok, a
# titkosított köteten) - verziókezelésbe soha nem kerülnek. A fájl a szkript
# mellett keresendő; ha hiányzik, a szkript a levélküldésen kívül mindent
# ugyanúgy elvégez (naplóz, újraindít), csak szól, hogy nem tud értesíteni.
ENV_FILE="$(dirname "$(readlink -f "$0")")/health.env"
if [ -r "$ENV_FILE" ]; then
    # shellcheck disable=SC1090
    set -a; . "$ENV_FILE"; set +a
fi

log() { echo "$@"; }

# A levélküldő (send_mail) a KÖZÖS mail-lib.sh-ból jön - egy forrás, hogy a
# curl-SMTP logika ne csússzon el az error-digest.sh-étól (l. mail-lib.sh).
# Ha a lib hiányzik, NEM esünk el: a szkript fő dolga (naplózás + újraindítás)
# e nélkül is elvégzi, csak levelet nem küld. A mail-lib a szkript mellett van
# (/usr/local/sbin/mail-lib.sh), ugyanúgy, mint a health.env.
MAIL_LIB="$(dirname "$(readlink -f "$0")")/mail-lib.sh"
if [ -r "$MAIL_LIB" ]; then
    # shellcheck disable=SC1090
    . "$MAIL_LIB"
else
    log "Nincs mail-lib.sh ($MAIL_LIB) - a levélküldést kihagyom."
    send_mail() { return 1; }
fi

# EGY LEVÉL INCIDENSENKÉNT: a jelzőfájl megléte jelenti, hogy a mostani bajról már szóltunk. A
# jelzőt CSAK sikeres küldés után tesszük ki: ha a levél most nem ment el (pl. nincs net), a
# következő perc újrapróbálja - különben némán elveszne a riasztás. Az incidenst a „rendben van"
# levél zárja (lent, az egészséges ág).
notify_incident() {  # notify_incident <tárgy> <törzs>
    if [ -e "$NOTIFIED_FILE" ]; then
        return 0
    fi
    if send_mail "$1" "$2"; then
        touch "$NOTIFIED_FILE"
        log "Értesítő levél elküldve."
    else
        log "Az értesítő levél NEM ment el; a következő körben újrapróbálom."
    fi
}

# A LEVÉL TARTALMA: állapot, darabszám és parancsok - napló-sort SOHA nem teszünk bele. A levél egy
# külső levelezőn megy át; egy hibaüzenet (útvonal, belső részlet) ott már a gépen kívül volna. A
# részlet a naplóban van, a levél csak megmondja, hol keresd.
crash_help="Amit érdemes megnézni:
  journalctl -u notes.service -n 100
  systemctl status notes.service ferretdb.service 'postgresql@*'
Ha az okot elhárítottad, és nem akarsz a következő próbáig várni:
  sudo systemctl restart notes.service"

# A SZOLGÁLTATÁS ÁLLAPOTA a systemd szerint - ez dönt elsőként. Kulcs szerint olvassuk: a
# `systemctl show` a kért tulajdonságokat a SAJÁT sorrendjében írja ki.
active_state=""; sub_state=""; n_restarts=""
while IFS='=' read -r key value; do
    case "$key" in
        ActiveState) active_state=$value ;;
        SubState)    sub_state=$value ;;
        NRestarts)   n_restarts=$value ;;
    esac
done < <(systemctl show "$SERVICE" -p ActiveState -p SubState -p NRestarts 2>/dev/null)
case "$n_restarts" in ''|*[!0-9]*) n_restarts=0 ;; esac
seen_restarts=$(cat "$RESTARTS_FILE" 2>/dev/null || echo 0)
case "$seen_restarts" in ''|*[!0-9]*) seen_restarts=0 ;; esac
remember_restarts() { echo "$n_restarts" > "$RESTARTS_FILE"; }
# A számláló kézi indításkor és a reset-failed-nél nullázódik: ha kisebb annál, amit legutóbb
# láttunk, az újrakezdés, nem összeomlás - és innentől ettől az értéktől számolunk. A tárolt értéket
# AZONNAL igazítjuk: a régi, nagyobb szám különben a következő összeomlásokat elrejtené, amíg a
# számláló újra fölé nem nő (a teszt ezt méri).
if [ "$n_restarts" -lt "$seen_restarts" ]; then
    seen_restarts=$n_restarts
    remember_restarts
fi
crashes=$((n_restarts - seen_restarts))

case "$active_state" in
    inactive)
        # Szándékosan áll (pl. karbantartáshoz kézzel leállították): nem a mi dolgunk elindítani,
        # amit valaki tudatosan leállított. Összeomlás után a systemd NEM ide teszi (Restart=always
        # mellett „activating (auto-restart)" jön), tehát ez tényleg a kézi leállítás.
        remember_restarts
        exit 0 ;;
    failed)
        log "BAJ: a(z) ${SERVICE} 'failed' állapotban áll - a systemd nem indítja újra."
        notify_incident "Notes: az app leállt (failed)" \
"$(date '+%Y-%m-%d %H:%M:%S') - a(z) ${SERVICE} 'failed' állapotban áll: a systemd NEM indítja újra (automatikus újraindítások eddig: ${n_restarts}).

Gép: $(hostname)

${crash_help}
Ha a unit így sem indul el:
  sudo systemctl reset-failed notes.service && sudo systemctl start notes.service

Erről a hibáról ez az EGYETLEN levél; a következőt akkor kapod, ha az app újra válaszol."
        remember_restarts
        exit 0 ;;
    activating)
        # Induló app: vagy egy kézi indítás (ilyenkor várunk, mint a türelmi időben), vagy egy
        # összeomlás utáni újraindítás - azt a számláló vagy az „auto-restart" alállapot jelzi.
        if [ "$sub_state" = "auto-restart" ] || [ "$crashes" -gt 0 ]; then
            log "BAJ: a(z) ${SERVICE} összeomlott, a systemd újraindítja (${sub_state}, automatikus újraindítások: ${n_restarts})."
            notify_incident "Notes: az app összeomlott, a systemd újraindítja" \
"$(date '+%Y-%m-%d %H:%M:%S') - a(z) ${SERVICE} összeomlott, és a systemd automatikusan újraindítja (állapot: ${active_state}/${sub_state}, automatikus újraindítások: ${n_restarts}).

A systemd fokozatosan ritkítva próbálkozik (1 másodperctől legfeljebb 5 percenként), és MAGÁTÓL helyreáll, amint az ok megszűnik. Ez a szkript ilyenkor szándékosan NEM indítja újra kézzel: az a ritkítást nullázná.

Gép: $(hostname)

${crash_help}

Erről a hibáról ez az EGYETLEN levél; a következőt akkor kapod, ha az app újra válaszol."
            remember_restarts
        fi
        exit 0 ;;
    active)
        ;;
    *)
        # deactivating, reloading, vagy az állapot most nem olvasható: átmeneti, ezt a kört kihagyjuk.
        exit 0 ;;
esac

# Fut, de a legutóbbi kör óta a systemd magától újraindította: egy összeomlás, amit a Restart= a
# felhasználó elől elrejtett. Ha közben egy incidensről már szóltunk, annak a része - a „rendben
# van" levél zárja, külön levél nem kell.
if [ "$crashes" -gt 0 ]; then
    log "BAJ: a(z) ${SERVICE} ${crashes}x összeomlott a legutóbbi kör óta; a systemd újraindította, most fut."
    if [ -e "$NOTIFIED_FILE" ]; then
        remember_restarts
    elif send_mail "Notes: az app összeomlott, de a systemd újraindította" \
"$(date '+%Y-%m-%d %H:%M:%S') - a(z) ${SERVICE} a legutóbbi ellenőrzés óta ${crashes} alkalommal összeomlott; a systemd újraindította, és most fut (automatikus újraindítások összesen: ${n_restarts}).

Gép: $(hostname)

${crash_help}"; then
        remember_restarts
        log "Értesítő levél elküldve."
    else
        log "Az értesítő levél NEM ment el; a következő körben újrapróbálom."
    fi
fi

# Mióta fut az app? MONOTON órából számoljuk (a systemd ezt is közli), nem a
# fali óra időbélyegéből: az utóbbi óraátállításkor vagy NTP-ugráskor negatív
# vagy óriási kort adna, és a szonda vagy örökre hallgatna, vagy fölöslegesen
# újraindítana. A /proc/uptime ugyanannak a monoton órának a mai állása. (A tesztek egy saját
# fájlt adnak meg: egy frissen indult CI-gép üzemideje rövidebb lehet a vizsgált koroknál.)
UPTIME_FILE="${NOTES_HEALTH_UPTIME_FILE:-/proc/uptime}"
service_age() {
    started_us=$(systemctl show -p ActiveEnterTimestampMonotonic --value "$SERVICE" 2>/dev/null)
    # Ha a systemd nem tud indulási időt mondani (üres, 0 vagy nem szám), akkor a
    # türelmi idővel PONT egyenlő kort adunk vissza: az alábbi "-lt" így hamis
    # lesz, tehát inkább vizsgálunk. A türelmi idő kényelmi szolgáltatás - ha nem
    # tudjuk megalapozni, ne az életjel vesszen el miatta.
    case "$started_us" in
        ''|0|*[!0-9]*) echo "$START_GRACE"; return;;
    esac
    now_us=$(awk '{printf "%d", $1 * 1000000}' "$UPTIME_FILE")
    echo $(( (now_us - started_us) / 1000000 ))
}

age=$(service_age)
if [ "$age" -lt "$START_GRACE" ]; then
    log "Az app ${age}s-e indult (türelmi idő: ${START_GRACE}s) - ezt a kört kihagyom."
    exit 0
fi

code=$(curl -s -m "$CURL_TIMEOUT" -o /dev/null -w "%{http_code}" "$HEALTH_URL" 2>/dev/null)

# ---------------------------------------------------------------- egészséges
if [ "$code" = "200" ]; then
    # Ha az előző körben riasztottunk, most jelezzük, hogy rendbe jött.
    # Enélkül sosem tudnád meg, hogy vége a bajnak - csak azt, hogy volt.
    if [ -e "$NOTIFIED_FILE" ]; then
        log "Az app újra válaszol."
        if send_mail "Notes: az app újra rendben van" \
"$(date '+%Y-%m-%d %H:%M:%S') - a Notes app újra válaszol az életjelre.

Gép: $(hostname)
Végpont: $HEALTH_URL"; then
            rm -f "$NOTIFIED_FILE"
        else
            log "A helyreállás-értesítő nem ment el; a jelzőt meghagyom, később újrapróbálom."
        fi
    fi
    # STABIL MŰKÖDÉS UTÁN a systemd újraindítás-számlálója nullázódik, hogy a következő incidens
    # ismét 1 másodperccel induljon (l. STABLE_AFTER). Csak ha a korábbi összeomlásokról már
    # szóltunk (crashes = 0): egy el nem küldött levél nyomát nem töröljük el.
    if [ "$n_restarts" -gt 0 ] && [ "$crashes" -eq 0 ] && [ "$age" -ge "$STABLE_AFTER" ]; then
        if systemctl reset-failed "$SERVICE" 2>/dev/null; then
            echo 0 > "$RESTARTS_FILE"
            log "A(z) ${SERVICE} ${age}s óta stabil: az újraindítás-számlálót nulláztam (${n_restarts} -> 0)."
        fi
    fi
    exit 0
fi

# ------------------------------------------------------------------- baj van
if [ "$code" = "000" ] || [ -z "$code" ]; then
    reason="az életjel ${CURL_TIMEOUT}s alatt NEM válaszolt - a folyamat fut, de nem felel"
else
    reason="az életjel HTTP ${code}-t adott 200 helyett (az app fut, de valami nem stimmel)"
fi
log "BAJ: ${reason}."

now=$(date +%s)
last=$(cat "$LAST_RESTART_FILE" 2>/dev/null || echo 0)
elapsed=$((now - last))

if [ "$elapsed" -lt "$RESTART_COOLDOWN" ]; then
    restart_note="NEM indítottam újra: az előző újraindítás ${elapsed}s-e volt (hűtési idő: ${RESTART_COOLDOWN}s).
Ha ez ismétlődik, a hiba NEM az appban van."
    log "NEM indítom újra: az előző újraindítás ${elapsed}s-e volt (hűtési idő: ${RESTART_COOLDOWN}s)."
    log "Ha ez ismétlődik, a hiba NEM az appban van - nézd meg: systemctl status ferretdb.service 'postgresql@*'"
else
    echo "$now" > "$LAST_RESTART_FILE"
    log "Újraindítom a(z) ${SERVICE}-t."
    systemctl restart "$SERVICE"
    restart_note="Újraindítottam a(z) ${SERVICE}-t."
fi

notify_incident "Notes: az app nem válaszol" \
"$(date '+%Y-%m-%d %H:%M:%S') - ${reason}.

${restart_note}

Gép: $(hostname)
Végpont: $HEALTH_URL

Amit érdemes megnézni:
  systemctl status notes.service
  systemctl status ferretdb.service
  journalctl -u notes-health.service -n 50
  systemctl status 'postgresql@*'   (a FerretDB háttértára)

Erről a hibáról ez az EGYETLEN levél; a következőt akkor kapod, ha az app
újra válaszol."
