-- Owner-run delivery probe after confirming the public Production login.
-- Keeps the main recovery job inactive. Sends only empty-queue drain requests.
-- The probe removes itself after its four-minute delivery window.
BEGIN;
DO $setup$
DECLARE
  probe_command text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM cron.job WHERE jobname='staycrew-slack-recovery' AND NOT active) THEN
    RAISE EXCEPTION 'Expected the prepared main recovery job to be inactive';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='staycrew-recovery-probe') THEN
    RAISE EXCEPTION 'A delivery probe already exists; inspect it before retrying';
  END IF;
  IF EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE status IN ('pending','processing')) THEN
    RAISE EXCEPTION 'Delivery probe requires an empty work queue';
  END IF;
  IF (SELECT count(*) FROM vault.decrypted_secrets WHERE name='staycrew_production_cron_secret') <> 1 THEN
    RAISE EXCEPTION 'Expected the named Production recovery secret';
  END IF;
  probe_command := format($command$
    DO $probe$
    DECLARE
      request_ts text;
      recovery_key text;
    BEGIN
      IF clock_timestamp() > %L::timestamptz THEN
        PERFORM cron.unschedule('staycrew-recovery-probe');
        RETURN;
      END IF;
      IF EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE status IN ('pending','processing')) THEN
        RETURN;
      END IF;
      request_ts := floor(extract(epoch FROM clock_timestamp()))::bigint::text;
      SELECT decrypted_secret INTO STRICT recovery_key FROM vault.decrypted_secrets
        WHERE name='staycrew_production_cron_secret';
      PERFORM net.http_get(
        url := 'https://staycrew-v2.vercel.app/api/internal/slack/drain',
        headers := jsonb_build_object(
          'x-staycrew-timestamp',request_ts,
          'x-staycrew-signature','v1=' || encode(extensions.hmac(
            'staycrew:slack-drain:v1:' || request_ts,recovery_key,'sha256'),'hex')
        ),
        timeout_milliseconds := 280000
      );
    END;
    $probe$;
  $command$,clock_timestamp()+interval '4 minutes');
  PERFORM cron.schedule('staycrew-recovery-probe','* * * * *',probe_command);
END;
$setup$;
COMMIT;

SELECT jobid,jobname,schedule,active FROM cron.job
WHERE jobname IN ('staycrew-slack-recovery','staycrew-recovery-probe')
ORDER BY jobid;
