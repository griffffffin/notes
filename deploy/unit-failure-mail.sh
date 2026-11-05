#!/bin/bash
# HIBALEVÉL EGY ELHASALT UNITRÓL - az OnFailure= indítja (notes-unit-failure-mail@.service).
#
# MIÉRT. A Pi fejetlen: egy elhasalt mentést eddig csak a napi állapotellenőrzés vett
# észre. Ez a levél a Pi-ről jön, amint egy mentés tartósan elhasalt.
#
# MIKOR. A systemd akkor indítja, amikor a figyelt unit HIBÁS (failed) állapotba kerül. Az
# újrapróbáló unitnál (a napi export: Restart=on-failure) ehhez RestartMode=direct is kell, különben
# MINDEN elhasalt próba után levél menne (MÉRVE: alapmódban 3 próba = 3 kezelő-futás,
# RestartMode=direct-tel 1, az utolsó próba után). A múló hiba, amit egy későbbi próba megold, így
# nem küld levelet; a tartós igen.
#
# A systemd a kiváltó futásról környezeti változókban szól (MÉRVE):
#   MONITOR_UNIT            a figyelt unit (pl. notes-export.service)
#   MONITOR_SERVICE_RESULT  exit-code, timeout, signal, core-dump, oom-kill, ...
#   MONITOR_EXIT_STATUS     a kilépési kód (pl. 1), jelnél a jel neve (pl. TERM)
#   MONITOR_INVOCATION_ID   az elhasalt futás azonosítója - ezzel a napló pontosan arra szűrhető
# Kézi indításnál (systemctl start notes-unit-failure-mail@proba) ezek hiányoznak: az PRÓBA-levél.
#
# ⚠ SEMMI ÉRZÉKENY A LEVÉLBE - a mail egy külső levelezőn (harmadik félen) megy át. A levél a unit nevét, a
# systemd saját eredmény-kategóriáját, a kilépési kódot és a teendő parancsokat viszi; a NAPLÓT
# SOHA (a hibaüzenet egy része kívülről jöhet, és útvonalat, azonosítót hordozhat). A részlet a
# journalban marad. A systemd-től kapott értékeket is alakra szűrjük, mielőtt a levélbe kerülnek.
#
# Telepítés: l. notes-unit-failure-mail@.service.

set -uo pipefail

log() { echo "$@"; }

# Csak a megengedett karakterek maradnak meg (a unit-név és a systemd-értékek alakja); a többi -
# sortörés, pontosvessző, perjel - kimarad, tehát a levélbe sem kerülhet.
only() {  # only <megengedett karakterek> <érték>
    printf '%s' "$2" | tr -cd "$1"
}

INSTANCE="$(only 'A-Za-z0-9@._:-' "${1:-}")"
UNIT="$(only 'A-Za-z0-9@._:-' "${MONITOR_UNIT:-}")"
[ -n "$UNIT" ] || UNIT="${INSTANCE:+$INSTANCE.service}"
if [ -z "$UNIT" ]; then
    log "Hiányzik a figyelt unit neve (a unit %i-je) - nem küldök levelet."
    exit 2
fi
RESULT="$(only 'a-z-' "${MONITOR_SERVICE_RESULT:-}")"
STATUS="$(only 'A-Za-z0-9' "${MONITOR_EXIT_STATUS:-}")"
INVOCATION="$(only '0-9a-f' "${MONITOR_INVOCATION_ID:-}")"
# Az azonosító pontosan 32 hexa-jegy; egy csonka (szűrés után maradt) azonosító használhatatlan
# napló-parancsot adna - akkor inkább a unitra szűrünk (l. lent).
[ "${#INVOCATION}" -eq 32 ] || INVOCATION=""

case "$UNIT" in
    notes-export.service)
        what="a napi mentés (JSON-export)"
        retry="A napi mentés a hibát magától újrapróbálta (l. a unit Restart= sorát); ez a levél az
utolsó próba után jött, tehát a hiba nem múlt el magától." ;;
    notes-backup.service)
        what="a napi teljes mentés (pg_dump)"
        retry="" ;;
    *)
        what="$UNIT"
        retry="" ;;
esac

case "$RESULT" in
    exit-code)       why="a program hibával lépett ki (kilépési kód: ${STATUS:-?})" ;;
    timeout)         why="túllépte az időkorlátot, a systemd leállította (TimeoutStartSec; jel: ${STATUS:-?})" ;;
    signal)          why="egy jelzés állította le (${STATUS:-?})" ;;
    core-dump)       why="összeomlott (core dump; jel: ${STATUS:-?})" ;;
    oom-kill)        why="elfogyott a memória, a kernel leállította (OOM)" ;;
    watchdog)        why="nem jelentkezett a watchdognak" ;;
    start-limit-hit) why="túl sok sikertelen indítás egymás után (StartLimit)" ;;
    resources)       why="el sem tudott indulni (hiányzó fájl, jogosultság vagy erőforrás)" ;;
    *)               why="a systemd eredménye: ${RESULT:-ismeretlen}" ;;
esac

when="$(date '+%Y-%m-%d %H:%M %Z')"

# A napló-parancs a PONTOS futásra szűr, ha a systemd megadta az azonosítóját. A két mező közül a
# szolgáltatás saját kimenete a _SYSTEMD_INVOCATION_ID-t kapja, a systemd unitról szóló sorai az
# INVOCATION_ID-t; a "+" a journalctl VAGY-kapcsolata.
if [ -n "$INVOCATION" ]; then
    journal_cmd="journalctl _SYSTEMD_INVOCATION_ID=$INVOCATION + INVOCATION_ID=$INVOCATION --no-pager"
else
    journal_cmd="journalctl -u $UNIT -n 50 --no-pager"
fi

if [ -z "$RESULT" ]; then
    subject="Notes: PRÓBA - hibalevél ($what)"
    body="Ez egy PRÓBA-levél: a hibalevél-küldőt kézzel indították, nem egy hiba váltotta ki.
Ha megkaptad, a Pi-ről jövő hibalevelek útja működik.

Időpont: $when"
else
    subject="Notes: hibával leállt - $what"
    # Ismert unitnál a megnevezés és a név is, ismeretlennél a név egyszer (a megnevezés maga a név).
    label="$what"
    [ "$what" = "$UNIT" ] || label="$what ($UNIT)"
    body="Hibával leállt: $label.
Az ok a systemd szerint: $why.
Időpont: $when"
    if [ -n "$retry" ]; then
        body="$body

$retry"
    fi
    body="$body

A részlet a Pi naplójában van (a levélbe szándékosan nem tesszük):
  $journal_cmd

A javítás után indítsd újra:
  sudo systemctl reset-failed $UNIT
  sudo systemctl start $UNIT"
fi

# A közös levélküldő a szkript mellett (/usr/local/sbin, root tulajdonban), a levelezési adatok a
# systemd-től (ImportCredential=notes-mail), ADATKÉNT betöltve - l. mail-lib.sh.
MAIL_LIB="$(dirname "$(readlink -f "$0")")/mail-lib.sh"
if [ ! -r "$MAIL_LIB" ]; then
    log "Nincs mail-lib.sh ($MAIL_LIB) - a hibalevél nem ment el ($UNIT)."
    exit 1
fi
# shellcheck disable=SC1090
. "$MAIL_LIB"
load_mail_config || true

# Ha a levél nem megy el, HIBÁVAL lépünk ki: a kezelő unitja így maga is bukottként látszik -
# a riasztás nem tűnhet el némán.
if send_mail "$subject" "$body"; then
    log "Hibalevél elküldve: $UNIT (${RESULT:-próba})."
else
    log "A hibalevél NEM ment el: $UNIT."
    exit 1
fi
