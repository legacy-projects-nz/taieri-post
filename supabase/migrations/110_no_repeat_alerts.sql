-- 15 Dec 2026: drivers get one notification per item, no repeats. The 5-minute repeat job is switched off.
select cron.unschedule('repeat-overdue-alerts') where exists (select 1 from cron.job where jobname = 'repeat-overdue-alerts');
