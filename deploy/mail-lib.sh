#!/bin/bash
# KÖZÖS LEVÉLKÜLDŐ - minden Notes-levél ezen megy át: az életjel (health-check.sh), a heti
# napló-összefoglaló (error-digest.sh), a hibalevél (unit-failure-mail.sh) és az IP-figyelő
# (wan-ip-watch.sh) is EZT sourceolja.
#
# MIÉRT KÜLÖN FÁJL. A curl-alapú SMTP-küldés több helyen kell; külön példányok NÉMÁN
# elcsúsznának (a "kézzel szinkronizált másolat" csapdája, CLAUDE.md). Egy forrás.
#
# KÉT FÜGGVÉNY: a load_mail_config betölti a levelezési adatokat, a send_mail küld. Futtatva a
# fájl semmit nem csinál.
#
# Telepítés (root tulajdon, mert root-ként futó szkriptek sourceolják - l.
# notes-health.service indoklása a nem-root által írható szkriptről):
#   sudo install -o root -g root -m 644 deploy/mail-lib.sh /usr/local/sbin/mail-lib.sh

# A diagnosztika a hívó log() függvényét használja, ha van; különben echo.
type log >/dev/null 2>&1 || log() { echo "$@"; }

# A LEVELEZÉSI ADATOK - ADATKÉNT betöltve, SOHA nem kódként.
#
# HONNAN. A systemd adja át: a unitban `ImportCredential=smtp`, a forrást
# csak a root olvashatja (root:root 600, a könyvtára root 700). A szolgáltatás csak a saját,
# írásvédett másolatát látja a $CREDENTIALS_DIRECTORY-ban. Ha a forrás hiányzik, a szolgáltatás
# ettől még elindul, csak levelet nem küld (MÉRVE: az ImportCredential= a hiányzót
# kihagyja, a LoadCredential= viszont a unitot is elbuktatná - az életjelnek levél nélkül is
# dolgoznia kell).
#
# EGY FORRÁS MINDEN RIASZTÁSHOZ (2026-11-05, a user döntése: minden riasztás ugyanarról a feladóról
# jön). A neve a tartalmát mondja (`smtp`), és EGY fájl: ha több másolata élne, egy jelszócsere után
# a másolatok NÉMÁN elcsúsznának (CLAUDE.md, „kézzel szinkronizált másolat"). A titkot ettől még
# csak az a szolgáltatás kapja meg, amelyiknek a unitja kéri.
#
# MIÉRT NEM `. fájl`. Régen a szkriptek a beállítást BETÖLTÖTTÉK (`set -a; . health.env`), vagyis
# shell-kódként végrehajtották - a fájl pedig (egy szimlink végén) az `ubuntu` felhasználóé volt.
# A rootként, percenként futó életjel így bármit lefuttatott volna, amit az `ubuntu` beleír: sudo-
# jelszó nélküli root-jog (MÉRVE, 2026-11-05). Ezért most: csak az alábbi kulcsokat olvassuk,
# KULCS=ÉRTÉK soronként, az értéket SZÓ SZERINT (nincs idézőjel-, $- vagy \-értelmezés; a #-sor
# és az üres sor kimarad). A kulcsot pontos egyezéssel vetjük össze, nem mintával. A változókat
# nem exportáljuk: a gyermekfolyamatok nem öröklik a jelszót (a curl az argumentumában kapja).
MAIL_CONFIG_KEYS="SMTP_SERVER SMTP_PORT SENDER_EMAIL SENDER_PASSWORD RECIPIENT_EMAIL"

load_mail_config() {  # load_mail_config [fájl] - alapból a systemd-től kapott smtp
    local file="${1:-}" line key allowed
    if [ -z "$file" ] && [ -n "${CREDENTIALS_DIRECTORY:-}" ]; then
        file="$CREDENTIALS_DIRECTORY/smtp"
    fi
    # Csendben: a hiányt a send_mail mondja ki, amikor tényleg küldeni kellene (az életjel
    # percenként fut - itt minden futás egy naplósort írna).
    [ -n "$file" ] && [ -r "$file" ] || return 1
    while IFS= read -r line || [ -n "$line" ]; do
        line="${line%$'\r'}"
        case "$line" in ''|'#'*) continue ;; esac
        key="${line%%=*}"
        [ "$key" = "$line" ] && continue
        for allowed in $MAIL_CONFIG_KEYS; do
            if [ "$key" = "$allowed" ]; then
                printf -v "$allowed" '%s' "${line#*=}"
            fi
        done
    done < "$file"
    return 0
}

# Egy levél. A hívó dolga eldönteni, KELL-e - ez a függvény csak küld.
send_mail() {
    local subject="$1" body="$2"

    if [ -z "${SMTP_SERVER:-}" ] || [ -z "${SENDER_EMAIL:-}" ] || \
       [ -z "${SENDER_PASSWORD:-}" ] || [ -z "${RECIPIENT_EMAIL:-}" ]; then
        log "Nem tudok levelet küldeni: hiányoznak az SMTP-adatok (a unit ImportCredential=smtp sora adja)."
        return 1
    fi

    # A 465 implicit TLS-t jelent (smtps://), a 587 STARTTLS-t (smtp:// + --ssl-reqd).
    local url
    if [ "${SMTP_PORT:-587}" = "465" ]; then
        url="smtps://${SMTP_SERVER}:${SMTP_PORT}"
    else
        url="smtp://${SMTP_SERVER}:${SMTP_PORT:-587}"
    fi

    # A Subject fejléc csak ASCII-t vihet nyersen, ezért az ékezetes tárgyat
    # RFC 2047 szerint base64-be csomagoljuk - enélkül a levelezők összetörnék.
    local encoded_subject
    encoded_subject="=?UTF-8?B?$(printf '%s' "$subject" | base64 -w0)?="

    {
        printf 'From: %s\r\n' "$SENDER_EMAIL"
        printf 'To: %s\r\n' "$RECIPIENT_EMAIL"
        printf 'Subject: %s\r\n' "$encoded_subject"
        printf 'Date: %s\r\n' "$(date -R)"
        printf 'Content-Type: text/plain; charset=UTF-8\r\n'
        printf '\r\n'
        printf '%s\r\n' "$body"
    } | curl -s --max-time 30 --url "$url" --ssl-reqd \
            --mail-from "$SENDER_EMAIL" --mail-rcpt "$RECIPIENT_EMAIL" \
            --user "${SENDER_EMAIL}:${SENDER_PASSWORD}" --upload-file - 2>/dev/null
}
