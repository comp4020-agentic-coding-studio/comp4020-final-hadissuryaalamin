-- Operational tooling for pkfgxqnjozfjkfzsflpo only; no application schema changes.
DO $guard$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='staycrew_stage3_preview' AND rolcanlogin)
    OR (SELECT count(*) FROM staycrew.users)<>4
    OR (SELECT count(*) FROM staycrew.doc_chunks WHERE fictional)<>31
    OR EXISTS (SELECT 1 FROM staycrew.slack_jobs WHERE status IN ('pending','processing')) THEN
    RAISE EXCEPTION 'Expected the isolated, idle synthetic Preview database';
  END IF;
END;
$guard$;

CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
CREATE EXTENSION IF NOT EXISTS pg_net WITH SCHEMA extensions;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;
-- Supabase owns net objects and grants PUBLIC access that postgres cannot revoke.
-- Queue only expiring signatures and a short-lived, deployment-only test JWT.
-- Never place the application's CRON_SECRET or an application session in headers.
