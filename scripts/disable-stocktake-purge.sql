-- Run as postgres in the StayCrew project only, as a separately approved
-- release action. Removes the hourly Stocktake clean-up schedule. It never
-- sends an HTTP request and never touches stored images or application rows.
BEGIN;
DO $disable$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'staycrew-stocktake-purge') THEN
    PERFORM cron.unschedule('staycrew-stocktake-purge');
  END IF;
END;
$disable$;
COMMIT;

SELECT jobid, jobname, schedule, active FROM cron.job
WHERE jobname = 'staycrew-stocktake-purge';
