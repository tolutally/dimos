-- ════════════════════════════════════════════════════════════════
-- 001_schema.sql — Dimos SMS core schema
-- Run in: Supabase Dashboard → SQL Editor
-- ════════════════════════════════════════════════════════════════

-- ── reservations: mirror of FleetFinesse bookings ────────────────
create table if not exists public.reservations (
  id               uuid primary key default gen_random_uuid(),
  fleetfinesse_id  text unique not null,
  customer_name    text not null,
  customer_phone   text not null,          -- E.164, e.g. +14045551234
  vehicle_year     text,
  vehicle_make     text,
  vehicle_model    text,
  pickup_at        timestamptz not null,   -- always UTC; render in ET
  return_at        timestamptz not null,
  status           text not null default 'reserved'
                   check (status in ('reserved','active','returned','cancelled')),
  raw_payload      jsonb not null default '{}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

create index if not exists idx_reservations_status    on public.reservations (status);
create index if not exists idx_reservations_pickup_at on public.reservations (pickup_at);
create index if not exists idx_reservations_return_at on public.reservations (return_at);

-- ── scheduled_messages: the dispatcher worklist + audit trail ────
create table if not exists public.scheduled_messages (
  id              uuid primary key default gen_random_uuid(),
  reservation_id  uuid not null references public.reservations(id) on delete cascade,
  message_type    text not null
                  check (message_type in ('pickup_confirmation','return_3d','return_24h')),
  send_at         timestamptz not null,
  status          text not null default 'pending'
                  check (status in ('pending','sending','sent','cancelled','failed','skipped')),
  rendered_body   text not null,
  to_phone        text not null,
  twilio_sid      text,
  twilio_error    text,
  attempts        int not null default 0,
  sent_at         timestamptz,
  created_at      timestamptz not null default now()
);

-- One live schedule per (reservation, type). Cancelled rows don't block re-scheduling.
create unique index if not exists uq_live_schedule
  on public.scheduled_messages (reservation_id, message_type)
  where status in ('pending','sending','sent');

create index if not exists idx_messages_due
  on public.scheduled_messages (status, send_at);

-- ── updated_at trigger ───────────────────────────────────────────
create or replace function public.touch_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end $$;

drop trigger if exists trg_reservations_touch on public.reservations;
create trigger trg_reservations_touch
  before update on public.reservations
  for each row execute function public.touch_updated_at();

-- ── claim_due_messages: crash-safe claim for the dispatcher ──────
-- Atomically flips due rows pending → sending and returns them.
-- FOR UPDATE SKIP LOCKED means two overlapping dispatcher runs can
-- never claim the same row → no double-sends.
create or replace function public.claim_due_messages(batch_size int default 50)
returns setof public.scheduled_messages
language plpgsql
security definer
set search_path = public
as $$
begin
  return query
  with due as (
    select id from public.scheduled_messages
    where status = 'pending'
      and send_at <= now()
      and attempts < 3
    order by send_at asc
    limit batch_size
    for update skip locked
  )
  update public.scheduled_messages m
     set status = 'sending', attempts = m.attempts + 1
    from due
   where m.id = due.id
  returning m.*;
end $$;

-- ── recover_stuck_messages: safety net ───────────────────────────
-- If the app crashed mid-send, rows can be stuck in 'sending'.
-- Anything 'sending' for >10 min goes back to 'pending' (attempts
-- already incremented, so 3 strikes still applies).
create or replace function public.recover_stuck_messages()
returns int
language plpgsql
security definer
set search_path = public
as $$
declare n int;
begin
  with stuck as (
    update public.scheduled_messages
       set status = case when attempts >= 3 then 'failed' else 'pending' end,
           twilio_error = coalesce(twilio_error, 'recovered from stuck sending state')
     where status = 'sending'
       and created_at < now() - interval '10 minutes'
       and (sent_at is null)
    returning 1
  )
  select count(*) into n from stuck;
  return n;
end $$;

-- ── Row Level Security ───────────────────────────────────────────
-- Server routes use the service-role key (bypasses RLS).
-- The dashboard reads with an authenticated session: read-only.
alter table public.reservations enable row level security;
alter table public.scheduled_messages enable row level security;

drop policy if exists "authenticated read reservations" on public.reservations;
create policy "authenticated read reservations"
  on public.reservations for select
  to authenticated using (true);

drop policy if exists "authenticated read messages" on public.scheduled_messages;
create policy "authenticated read messages"
  on public.scheduled_messages for select
  to authenticated using (true);

-- ── Realtime for the dashboard ───────────────────────────────────
alter publication supabase_realtime add table public.scheduled_messages;
alter publication supabase_realtime add table public.reservations;
