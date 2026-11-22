create table staycrew.pending_proposals (
  user_id bigint primary key references staycrew.users(id) on delete cascade,
  id uuid not null unique,
  type text not null,
  payload text not null,
  description text not null,
  expires_at timestamptz(3) not null
);
create index pending_proposals_expiry_idx on staycrew.pending_proposals(expires_at);

create table staycrew.slack_jobs (
  event_id text primary key,
  actor_key text not null,
  created_at timestamptz(3) not null default clock_timestamp(),
  payload text,
  response text,
  status text not null default 'pending' check (status in ('pending', 'processing', 'completed', 'dead')),
  attempts smallint not null default 0 check (attempts between 0 and 5),
  lease_token uuid,
  available_at timestamptz(3) not null default clock_timestamp(),
  expires_at timestamptz(3) not null default clock_timestamp() + interval '7 days'
);
create index slack_jobs_ready_idx on staycrew.slack_jobs(available_at) where status in ('pending', 'processing');
create index slack_jobs_expiry_idx on staycrew.slack_jobs(expires_at);
create index slack_jobs_actor_idx on staycrew.slack_jobs(actor_key,created_at,event_id) where status in ('pending','processing');

grant select, insert, update, delete on staycrew.pending_proposals, staycrew.slack_jobs to staycrew_backend;
alter table staycrew.pending_proposals enable row level security;
alter table staycrew.slack_jobs enable row level security;
create policy backend_only on staycrew.pending_proposals to staycrew_backend using (true) with check (true);
create policy backend_only on staycrew.slack_jobs to staycrew_backend using (true) with check (true);
revoke all on staycrew.pending_proposals, staycrew.slack_jobs from public;
do $security$
declare api_role text;
begin
  foreach api_role in array array['anon', 'authenticated', 'service_role'] loop
    if exists (select 1 from pg_roles where rolname = api_role) then
      execute format('revoke all on staycrew.pending_proposals, staycrew.slack_jobs from %I', api_role);
    end if;
  end loop;
end
$security$;
