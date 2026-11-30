-- Remove only the bounded Preview probe and its temporary Vault entry.
DO $stop$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='staycrew_stage3_preview' AND rolcanlogin) THEN
    RAISE EXCEPTION 'Expected the isolated synthetic Preview database';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='staycrew-stage3-scheduler-probe') THEN
    PERFORM cron.unschedule('staycrew-stage3-scheduler-probe');
  END IF;
  DELETE FROM vault.secrets WHERE name='staycrew_stage3_scheduler_probe';
END;
$stop$;
