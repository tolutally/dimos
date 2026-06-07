-- ════════════════════════════════════════════════════════════════
-- 002_pg_cron.sql — scheduler living inside Postgres
--
-- BEFORE RUNNING:
--   1. Supabase Dashboard → Database → Extensions → enable `pg_cron`
--   2. Same place → enable `pg_net`
--   3. Replace the two placeholders below:
--        {{APP_BASE_URL}}  e.g. https://dimos-sms.vercel.app
--        {{CRON_SECRET}}   same value as CRON_SECRET in app env
-- ════════════════════════════════════════════════════════════════

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net;

-- Store config in Vault-style settings table so the secret isn't
-- inlined into the cron command (visible in cron.job to admins only,
-- but still cleaner to centralize).
create table if not exists public.app_config (
  key text primary key,
  value text not null
);
alter table public.app_config enable row level security;
-- no policies → only service role / SQL editor can read

insert into public.app_config (key, value) values
  ('app_base_url', '{{APP_BASE_URL}}'),
  ('cron_secret',  '{{CRON_SECRET}}')
on conflict (key) do update set value = excluded.value;

-- ── the dispatch ping, every minute ──────────────────────────────
select cron.unschedule('dispatch-sms')
 where exists (select 1 from cron.job where jobname = 'dispatch-sms');

select cron.schedule(
  'dispatch-sms',
  '* * * * *',
  $$
  select net.http_post(
    url := (select value from public.app_config where key = 'app_base_url') || '/api/cron/dispatch',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || (select value from public.app_config where key = 'cron_secret'),
      'Content-Type', 'application/json'
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 25000
  );
  $$
);

-- ── stuck-row recovery, every 10 minutes ─────────────────────────
select cron.unschedule('recover-stuck-sms')
 where exists (select 1 from cron.job where jobname = 'recover-stuck-sms');

select cron.schedule(
  'recover-stuck-sms',
  '*/10 * * * *',
  $$ select public.recover_stuck_messages(); $$
);

-- ── sanity checks ────────────────────────────────────────────────
-- list jobs:        select jobid, jobname, schedule, active from cron.job;
-- recent runs:      select * from cron.job_run_details order by start_time desc limit 20;
-- http responses:   select * from net._http_response order by created desc limit 20;
