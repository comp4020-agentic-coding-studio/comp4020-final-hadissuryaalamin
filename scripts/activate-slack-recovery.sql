-- Run only after the delivery probe has returned at least two successful responses.
-- Stops the temporary probe and enables the reviewed conditional recovery job.
BEGIN;
DO $activate$
DECLARE
  main_job bigint;
  reviewed_digest text;
  successful_probes integer;
BEGIN
  SELECT count(*) INTO successful_probes FROM net._http_response
    WHERE created>=clock_timestamp()-interval '15 minutes'
      AND status_code=200 AND NOT coalesce(timed_out,false) AND error_msg IS NULL
      AND content ~ '"processed"[[:space:]]*:[[:space:]]*0';
  IF successful_probes<2 THEN
    RAISE EXCEPTION 'Two successful empty-queue HTTP responses are required';
  END IF;
  SELECT jobid,encode(extensions.digest(
    btrim(replace(command,E'\r\n',E'\n'),E' \t\n\r'),'sha256'),'hex')
    INTO STRICT main_job,reviewed_digest FROM cron.job
    WHERE jobname='staycrew-slack-recovery' AND NOT active;
  IF reviewed_digest<>'b5f1f1c54e9effa14928bdc6d4955026c22b847e860624bfcfcbd96ac009bf0f' THEN
    RAISE EXCEPTION 'Main recovery job differs from the reviewed definition';
  END IF;
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname='staycrew-recovery-probe') THEN
    PERFORM cron.unschedule('staycrew-recovery-probe');
  END IF;
  PERFORM cron.alter_job(main_job,active := true);
END;
$activate$;
COMMIT;

SELECT jobid,jobname,schedule,active FROM cron.job
WHERE jobname IN ('staycrew-slack-recovery','staycrew-recovery-probe')
ORDER BY jobid;
