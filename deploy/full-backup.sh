#!/bin/bash
# NAPI TELJES MENTÉS (2026-11-05 óta naponta; előtte vasárnaponként): a FerretDB minden adata a
# postgres adatbázisban él, a pg_dump ennek hű, visszatölthető másolata. A notes-backup.timer hívja
# minden nap hajnali 1-kor, postgres userként (peer auth a unix socketen). Root-tulajdonú telepített
# másolatból fut: /usr/local/sbin/notes-full-backup.sh (l. deploy/notes-backup.service).
#
# MIÉRT NAPONTA, 30 NAPIG (a user döntése, 2026-11-05). A heti mentés katasztrófánál akár 7 napnyi
# változást vitt volna el mindenkinél (a napi JSON-export csak a tulajdonosét menti); naponta ez
# legfeljebb 1 nap. A 30 nap után a mentés magától törlődik - ez a user által eldöntött megőrzési
# szabály (CLAUDE.md, „Törlést mindig a user végez", 1. kivétel).
#
# Régi mentést csak akkor töröl, ha a friss mentés bizonyítottan ép.
set -euo pipefail
BACKUP_DIR=/opt/backups/notes/full
RETENTION_DAYS=30

# A FÁJLNÉV A LEZÁRT NAP DÁTUMA, mint a napi JSON-exportnál (l. backend/scripts/daily-export.js): a
# mentés éjfél után fut, és az addigi napot zárja le - a 11-06 01:00-kor készült dump a 11-05 végi
# állapot. A dátumot a NAPTÁR szerint vonjuk le (a mai nap DÉLBEN, mínusz egy nap), nem 24 órával: így
# az óraátállítás napján sem csúszhat két nappal korábbra. (Kézi futtatásnál is az előző nap neve -
# ugyanúgy, mint az exportnál.)
LABEL=$(date -d "$(date +%F) 12:00 1 day ago" +%F)
FILE="$BACKUP_DIR/postgres-$LABEL.sql.gz"
# MEGLÉVŐ MENTÉST NEM ÍRUNK FELÜL: ha ugyanarra a napra már van dump (pl. egy kézi futás után az
# éjszakai), az új az időpontjával a neve mellett születik. A felülírás egy mentés törlése volna, azt
# pedig csak a megőrzési szabály teheti (CLAUDE.md, „Törlést mindig a user végez").
if [ -e "$FILE" ]; then
    FILE="$BACKUP_DIR/postgres-$LABEL-$(date +%H%M%S).sql.gz"
fi
PARTIAL="$FILE.partial"

# 0640: a dump a teljes adatbázist tartalmazza, ezért világra olvashatóvá SOHA nem
# tesszük - a csoport viszont olvashatja. A $BACKUP_DIR setgid bitet visel (2750,
# l. deploy/setup-backup-permissions.sh), így az itt születő fájlok nem a postgres
# csoportját öröklik, hanem az olvasó-csoportot: ettől válik a mentés a belépő user
# (és rajta át egy külső gépre másolás) számára elérhetővé, sudo nélkül.
umask 027

# A FÉLKÉSZ FÁJL a futás saját ideiglenes fájlja: ha bármi elszáll, eltakarítjuk, hogy egy hiányos
# dump ne maradjon a könyvtárban (CLAUDE.md, „Törlést mindig a user végez", 2. kivétel).
trap 'rm -f "$PARTIAL"' EXIT

# pipefail: ha a pg_dump hibával áll le, az egész lánc hibás. KORÁBBAN (sh, pipefail nélkül) a gzip
# sikere ezt elfedte: egy félbeszakadt dump is ép gzip-fájl lett, és a mentés jónak számított.
#
# A PG_CRON FUTÁSI NAPLÓJÁNAK ADATA KIMARAD (a tábla szerkezete benne marad). A DocumentDB háttérfeladatai
# (index-építés 2 másodpercenként, lejárat és kurzor-takarítás percenként) a pg_cronnal futnak, és minden
# futás egy sort ír a cron.job_run_details táblába. MÉRVE 2026-11-05: a heti dump szinte egészét ez a
# tábla adta, a Notes adata csak töredékét. Ez a napló nem a Notes adata, hanem az adatbázis belső üzemi
# naplója: visszatöltve semmit nem állít helyre (egy visszaállított gépen a régi futások listája csak
# félrevezetne). A felhasználók adatához ez nem nyúl - a mentés továbbra is MINDEN Notes-adatot visz.
pg_dump -d postgres --exclude-table-data=cron.job_run_details | gzip > "$PARTIAL"

# Ép a mentés? (1) a gzip ép, (2) nem gyanúsan apró, (3) a pg_dump a VÉGÉIG eljutott: a sima
# formátumú dump az utolsó soraiban lezáró megjegyzést ír. A (3) nélkül egy félbeszakadt dump is
# átmenne az (1)-en.
if ! gzip -t "$PARTIAL" || [ "$(stat -c%s "$PARTIAL")" -le 1024 ] \
   || ! gzip -dc "$PARTIAL" | tail -n 5 | grep -q "PostgreSQL database dump complete"; then
    echo "FIGYELEM: a friss mentés üres, sérült vagy hiányos - nem tartom meg, a retenciós törlés kimarad." >&2
    exit 1
fi
chmod 640 "$PARTIAL"
mv "$PARTIAL" "$FILE"
trap - EXIT

find "$BACKUP_DIR" -maxdepth 1 -name "postgres-*.sql.gz" -mtime +"$RETENTION_DAYS" -delete
echo "Napi teljes mentés kész: $FILE"
