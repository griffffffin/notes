-- A PG_CRON FUTÁSI NAPLÓJÁNAK MEGŐRZÉSE: 90 NAP (a user döntése, 2026-11-05).
--
-- MIÉRT. A DocumentDB (a FerretDB háttértára) háttérfeladatai a pg_cronnal futnak: kettő 2 másodpercenként
-- (index-építés), kettő percenként (lejárat, kurzor-takarítás). A pg_cron minden futást egy sorban naplóz a
-- cron.job_run_details táblába, és magától soha nem töröl belőle: naponta ~87 ezer sorral
-- nő (MÉRVE 2026-11-05). A napló hibakereséshez hasznos (melyik háttérfeladat bukott el, mikor), ezért a
-- naplózást nem kapcsoljuk ki (cron.log_run), csak a 90 napnál régebbi sorait törli naponta egy saját
-- pg_cron-feladat. Ez megőrzési szabály: a gép maga hajtja végre (CLAUDE.md, „Törlést mindig a
-- user végez", 1. kivétel). A Notes adatához nem nyúl; a teljes mentés a napló ADATÁT amúgy sem viszi
-- (deploy/full-backup.sh).
--
-- MEGISMÉTELHETŐ: a nevesített feladatot a cron.schedule újraütemezéskor felülírja, nem duplikálja (pg_cron
-- 1.3 óta). A feladat a postgres adatbázis-felhasználó nevében fut, mert ő ütemezi.
-- AZ IDŐPONT UTC-BEN ÉRTENDŐ: a pg_cron az ütemezést nem a gép helyi idejében számolja
-- (MÉRVE 2026-11-07).
-- Futtatás (a postgres felhasználóként, mert a pg_cron táblái az övéi):
--   sudo -u postgres psql -d postgres -v ON_ERROR_STOP=1 -f /opt/notes/deploy/pg-cron-run-log-retention.sql
-- A tartalmát a backend/scripts/pgCronRetention.test.js őrzi: a feladat CSAK ebből a táblából, CSAK a 90
-- napnál régebbi sorokat törölheti.
SELECT cron.schedule(
    'notes_cron_run_log_retention',
    '17 3 * * *',
    $$DELETE FROM cron.job_run_details WHERE end_time < now() - interval '90 days'$$
);
