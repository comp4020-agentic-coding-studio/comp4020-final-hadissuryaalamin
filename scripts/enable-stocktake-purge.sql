-- Run as postgres in the StayCrew project only, as a separately approved
-- release action. This file creates the hourly Stocktake clean-up schedule; it
-- does not send a request by itself. Never run it from implementation or test
-- work, and never place the scheduler secret in this file.
--
-- This file targets Production: it posts to
-- https://staycrew-v2.vercel.app/api/internal/stocktake/purge and reads the
-- staycrew_production_cron_secret Vault secret. Do not run it verbatim against
-- Preview. For the Preview rehearsal, substitute the Preview deployment URL, a
-- Preview-only Vault secret name, and a cookie header carrying the Preview
-- deployment-protection _vercel_jwt. See docs/features/stocktake/release.md §5.
--
-- Preconditions: pg_cron, pg_net, pgcrypto and Vault are enabled (the Slack
-- recovery setup already provisions them), and the named scheduler secret
-- already exists in Vault. The HTTP route uses the same secret as the Slack
-- recovery job with the distinct staycrew:stocktake-purge:v1 scope.
BEGIN;
DO $setup$
DECLARE
  new_job bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    RAISE EXCEPTION 'pg_cron is required before enabling the Stocktake purge schedule';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_net') THEN
    RAISE EXCEPTION 'pg_net is required before enabling the Stocktake purge schedule';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'staycrew-stocktake-purge') THEN
    RAISE EXCEPTION 'Stocktake purge job already exists; inspect it before any change';
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name = 'staycrew_production_cron_secret') <> 1 THEN
    RAISE EXCEPTION 'Expected exactly one named scheduler secret in Vault';
  END IF;
  SELECT cron.schedule('staycrew-stocktake-purge', '0 * * * *', $job$
    WITH signing AS MATERIALIZED (
      SELECT floor(extract(epoch FROM clock_timestamp()))::bigint::text AS ts,
        decrypted_secret AS secret
      FROM vault.decrypted_secrets
      WHERE name = 'staycrew_production_cron_secret'
    )
    SELECT net.http_post(
      url := 'https://staycrew-v2.vercel.app/api/internal/stocktake/purge',
      body := '{}'::jsonb,
      headers := jsonb_build_object(
        'content-type', 'application/json',
        'x-staycrew-timestamp', ts,
        'x-staycrew-signature', 'v1=' || encode(extensions.hmac(
          'staycrew:stocktake-purge:v1:' || ts, secret, 'sha256'), 'hex')
      ),
      timeout_milliseconds := 280000
    ) FROM signing;
  $job$) INTO new_job;
  PERFORM cron.alter_job(new_job, active := true);
END;
$setup$;
COMMIT;

SELECT jobid, jobname, schedule, active FROM cron.job
WHERE jobname = 'staycrew-stocktake-purge';
