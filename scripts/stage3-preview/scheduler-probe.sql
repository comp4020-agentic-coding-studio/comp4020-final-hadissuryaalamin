-- Preview-only, bounded acceptance probe. Contains no credentials.
-- The private Vault JSON holds a temporary deployment-only JWT and minute-specific
-- recovery signatures. The long-lived application CRON_SECRET stays local/Vercel.
DO $setup$
DECLARE
  config jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='staycrew_stage3_preview' AND rolcanlogin)
    OR EXISTS (SELECT 1 FROM cron.job WHERE jobname='staycrew-stage3-scheduler-probe') THEN
    RAISE EXCEPTION 'Expected isolated Preview with no existing scheduler probe';
  END IF;
  SELECT decrypted_secret::jsonb INTO STRICT config FROM vault.decrypted_secrets
    WHERE name='staycrew_stage3_scheduler_probe';
  IF config->>'deadline' IS NULL
    OR (config->>'deadline')::timestamptz<=clock_timestamp()
    OR (config->>'deadline')::timestamptz>clock_timestamp()+interval '4 minutes'
    OR coalesce(config->>'event_id','') !~ '^stage3-delivery-retry-[0-9a-f-]{36}$'
    OR coalesce(config->>'cookie','') !~ '^_vercel_jwt=[A-Za-z0-9_.-]+$'
    OR config->>'cookie_expires' IS NULL
    OR (config->>'cookie_expires')::timestamptz<=(config->>'deadline')::timestamptz
    OR (config->>'cookie_expires')::timestamptz>clock_timestamp()+interval '11 minutes'
    OR coalesce(jsonb_array_length(config->'signatures'),0)<>5
    OR NOT EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE event_id=config->>'event_id'
      AND actor_key='UEVAL2' AND status='pending' AND attempts=1 AND response IS NOT NULL)
    OR EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE event_id<>config->>'event_id' AND status IN ('pending','processing')) THEN
    RAISE EXCEPTION 'Expected a bounded, checkpointed synthetic recovery case';
  END IF;
  PERFORM cron.schedule('staycrew-stage3-scheduler-probe','* * * * *',$command$
    DO $probe$
    DECLARE
      config jsonb;
      signed jsonb;
    BEGIN
      SELECT decrypted_secret::jsonb INTO config FROM vault.decrypted_secrets
        WHERE name='staycrew_stage3_scheduler_probe';
      IF config IS NULL OR (config->>'deadline')::timestamptz<=clock_timestamp() THEN
        PERFORM cron.unschedule('staycrew-stage3-scheduler-probe');
        RETURN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE event_id=config->>'event_id'
        AND status IN ('pending','processing')) THEN
        PERFORM cron.unschedule('staycrew-stage3-scheduler-probe');
        RETURN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE event_id=config->>'event_id'
        AND status IN ('pending','processing') AND attempts<5 AND available_at<=clock_timestamp()
        AND expires_at>clock_timestamp()) THEN RETURN; END IF;
      SELECT value INTO signed FROM jsonb_array_elements(config->'signatures')
        WHERE value->>'timestamp'=(floor(extract(epoch FROM clock_timestamp())/60)*60)::bigint::text;
      IF signed IS NULL THEN RAISE EXCEPTION 'No unexpired recovery signature'; END IF;
      PERFORM net.http_get(
        url := 'https://staycrew-v2-qr7g9beoc-hadisssurya-1225.vercel.app/api/internal/slack/drain',
        headers := jsonb_build_object('cookie',config->>'cookie',
          'x-staycrew-timestamp',signed->>'timestamp','x-staycrew-signature',signed->>'signature'),
        timeout_milliseconds := 30000);
    END;
    $probe$;
  $command$);
END;
$setup$;

SELECT jobid,jobname,schedule,active FROM cron.job
WHERE jobname='staycrew-stage3-scheduler-probe';
