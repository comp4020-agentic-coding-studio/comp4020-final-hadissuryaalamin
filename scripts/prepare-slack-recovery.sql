-- Run only after extension/permission checks and Vault setup have passed.
-- Creates an INACTIVE job; no HTTP request is sent by this transaction.
BEGIN;
DO $setup$
DECLARE
  new_job bigint;
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='staycrew-slack-recovery') THEN
    RAISE EXCEPTION 'Recovery job already exists; inspect it before any change';
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name='staycrew_production_cron_secret') <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one named recovery secret in Vault';
  END IF;
  SELECT cron.schedule('staycrew-slack-recovery','* * * * *',$job$
    WITH due AS MATERIALIZED (
      SELECT 1 WHERE EXISTS (
        SELECT 1 FROM staycrew.slack_jobs
        WHERE status IN ('pending','processing') AND attempts<5
          AND available_at<=clock_timestamp() AND expires_at>clock_timestamp()
      )
    ), signing AS MATERIALIZED (
      SELECT floor(extract(epoch FROM clock_timestamp()))::bigint::text AS ts,
        decrypted_secret AS secret
      FROM vault.decrypted_secrets
      WHERE name='staycrew_production_cron_secret' AND EXISTS (SELECT 1 FROM due)
    )
    SELECT net.http_get(
      url := 'https://staycrew-v2.vercel.app/api/internal/slack/drain',
      headers := jsonb_build_object(
        'x-staycrew-timestamp',ts,
        'x-staycrew-signature','v1=' || encode(extensions.hmac(
          'staycrew:slack-drain:v1:' || ts,secret,'sha256'),'hex')
      ),
      timeout_milliseconds := 280000
    ) FROM signing;
  $job$) INTO new_job;
  PERFORM cron.alter_job(new_job,active := false);
END;
$setup$;
COMMIT;

SELECT jobid,jobname,schedule,active FROM cron.job
WHERE jobname='staycrew-slack-recovery';
