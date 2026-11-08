#!/bin/bash
# A PUBLIKUS IP FIGYELÉSE - a VPN egyetlen mozgó alkatrésze.
#
# Miért kell: a szolgáltatói cím DINAMIKUS (lakossági kábel-pool), a WireGuard
# kliens-konfigokban viszont egy KONKRÉT cím áll `Endpoint`-ként. Ha a cím
# megváltozik, a VPN NÉMÁN elhal: a kliens hibaüzenet nélkül próbálkozik tovább
# egy olyan címen, ahol már más van. Se hiba, se napló - csak "valamiért nem
# jövök be távolról".
#
# Miért NEM klasszikus DDNS: ahhoz fiók kellene egy külső szolgáltatónál, aki
# ezzel folyamatosan tudná, mikor és honnan változik az otthoni címünk. A
# projekt elve a minimális harmadik fél, ezért itt csak MEGFIGYELÜNK és
# ÉRTESÍTÜNK - a levélben ott az új cím, amivel a konfig egy perc alatt
# javítható, akár telefonról is. (Ha egyszer mégis kell valódi DDNS, a
# deSEC.io a legjobb jelölt: nonprofit, nyílt forrású, DNSSEC-es.)
#
# A LEKÉRDEZÉS DNS-SEL megy, nem HTTP-vel: egyetlen UDP-csomag, nincs
# User-Agent, nincs süti, nincs webnapló a másik oldalon - ez a legkisebb
# kitettségű módja annak, hogy egy gép megtudja a saját publikus címét.
set -u

# A systemd StateDirectory=-ből jön (/var/lib/private/notes-wan-ip); kézi futtatásnál a home.
STATE_FILE="${WAN_IP_STATE:-${STATE_DIRECTORY:-$HOME/.local/state}/wan-ip}"
RESOLVER="resolver1.opendns.com"

log() { echo "$@"; }

# A levélküldő a KÖZÖS mail-lib.sh (a szkript mellett: telepítve a /usr/local/sbin-ben, a repóban
# a deploy/-ban), a levelezési adatok a systemd-től jönnek (ImportCredential=notes-mail), ADATKÉNT
# betöltve - l. mail-lib.sh. (Régen itt a send_mail egy SZÁNDÉKOS másolata állt, saját
# env-betöltéssel; a közös lib óta ez egy második példány volt, ami némán elcsúszhatott volna -
# 2026-11-05-én megszűnt.)
MAIL_LIB="$(dirname "$(readlink -f "$0")")/mail-lib.sh"
if [ -r "$MAIL_LIB" ]; then
    # shellcheck disable=SC1090
    . "$MAIL_LIB"
    load_mail_config || true
else
    log "Nincs mail-lib.sh ($MAIL_LIB) - levelet nem tudok küldeni."
    send_mail() { return 1; }
fi

current="$(dig +short +time=5 +tries=2 myip.opendns.com "@$RESOLVER" 2>/dev/null | tail -1)"

# ELLENŐRIZZÜK AZ ALAKOT, nem csak azt, hogy jött-e valami. A `dig` hiba esetén
# üres sort, timeoutnál hibaszöveget is adhat - azt elmenteni és "változásnak"
# venni hamis riasztás lenne, ami után a következő valódit már nem hisszük el.
if ! printf '%s' "$current" | grep -qE '^([0-9]{1,3}\.){3}[0-9]{1,3}$'; then
    log "A publikus cím most nem volt lekérdezhető (válasz: '${current:-üres}') - nem hiba, csak kihagyjuk."
    exit 0
fi

mkdir -p "$(dirname "$STATE_FILE")"

if [ ! -f "$STATE_FILE" ]; then
    printf '%s\n' "$current" > "$STATE_FILE"
    log "Első futás: a publikus cím elmentve ($current). Értesítés nem kell."
    exit 0
fi

previous="$(cat "$STATE_FILE")"
if [ "$current" = "$previous" ]; then
    log "A publikus cím változatlan ($current)."
    exit 0
fi

log "A publikus cím MEGVÁLTOZOTT: $previous -> $current"

# AZ ÚJ CÍMET CSAK A SIKERES LEVÉL UTÁN jegyezzük meg. Fordítva (régen így volt) egy el nem ment
# levél után a változást már „láttuk": a következő futás változatlannak találta volna a címet, és a
# riasztás NÉMÁN elveszett volna. Így a következő óra újrapróbálja; a sikertelen futás hibával lép
# ki, így a unit bukottként látszik.
if send_mail "Notes: MEGVÁLTOZOTT a publikus IP-cím" \
"A Pi publikus címe megváltozott.

  Régi:  $previous
  Új:    $current

Amíg ezt nem vezeted át, a VPN KÍVÜLRŐL NEM ÉPÜL FEL - a kliens némán
próbálkozik tovább a régi címen.

Teendő a WireGuard-klienseken (laptop, telefon), az Endpoint sorban:

  Endpoint = $current:<port>   (a port nem változik)

Laptopon:  sudo sed -i 's/^Endpoint = .*:/Endpoint = $current:/' /etc/wireguard/wg0.conf
           sudo wg-quick down wg0 && sudo wg-quick up wg0
Telefonon: a WireGuard appban az alagút szerkesztése, az Endpoint mező átírása.

(Ez az üzenet a notes-wan-ip.timer óránkénti ellenőrzéséből származik.)"; then
    printf '%s\n' "$current" > "$STATE_FILE"
    log "Értesítés elküldve."
else
    log "Az értesítés NEM ment el - az új címet nem jegyzem meg, a következő futás újrapróbálja."
    exit 1
fi
