# Dimos SMS Automation — Build Plan

Client: Dimos Hauling & Rentals (Lawrenceville, GA — Eastern Time)
Scope (v1): Two cadences only — pickup-day confirmation + return reminders (3 days, 24 hours)
Data source: FleetFinesse via webhooks (`/api/admin/zapier/triggers/subscribe`)
Send channel: Twilio SMS, custom local number, A2P 10DLC registered

---

## Architecture (locked)

| Layer | Choice | Why |
|---|---|---|
| Web framework | Next.js 15 (App Router) | Same as Clarivue, App Router is fine for this |
| Hosting | Vercel | Native cron, edge functions, zero config |
| Database | Supabase (Postgres) | Realtime for dashboard updates, RLS, matches Clarivue |
| SMS | Twilio (Node SDK) | Most mature 10DLC support in US |
| Scheduling | Vercel Cron → polling dispatcher | Simple, debuggable, no queue infra |
| Auth (dashboard) | Supabase Auth (magic link) | One owner login, done |
| Logging | Supabase table + Vercel logs | Audit trail visible in dashboard |

**Why not Zapier/Make:** They work, but every workflow is a black box, you can't show the client a real dashboard, and the recurring cost stacks. With this approach you own everything and the client can pay one fixed monthly (your invoice) instead of three subscriptions.

**Why not a job queue (BullMQ, pg-boss):** Overkill for this volume. A small rental shop runs maybe 5-20 bookings/week = 15-60 scheduled messages/week. A cron-polls-table dispatcher handles this fine and is dead simple to reason about.

**Total infra cost (monthly):**
- Vercel Pro: $20 (needed for 1-min cron)
- Supabase Free tier: $0
- Twilio number: ~$1.15
- Twilio messages: ~$0.008/segment + ~$0.004 carrier fee = ~$0.012 per text
- 60 messages/week ≈ $3/mo in usage
- **Total: ~$25/mo** — you bill the client $X/mo on top

---

## Data flow

```
FleetFinesse                                              Customer
     │                                                       ▲
     │ webhook (Reservation Created /                        │
     │          Status Changed)                              │
     ▼                                                       │
[Next.js /api/webhooks/fleetfinesse]                         │
     │                                                       │
     │ inserts 3 rows                                        │
     ▼                                                       │
[scheduled_messages table]                                   │
     │                                                       │
     │ every 1 min, cron polls "WHERE send_at <= now()       │
     │  AND status = 'pending'"                              │
     ▼                                                       │
[Next.js /api/cron/dispatch]                                 │
     │                                                       │
     │ for each due message                                  │
     ▼                                                       │
[Twilio API] ──────────────────────────────────────────────┘
     │
     │ updates status = 'sent', stores message_sid
     ▼
[scheduled_messages + sent_messages]
     │
     │ realtime subscription
     ▼
[Owner dashboard at /dashboard]
```

---

## Database schema

Three tables. Keep it tight.

### `reservations`
Mirror of FleetFinesse reservations, source of truth for scheduling.

```sql
create table reservations (
  id uuid primary key default gen_random_uuid(),
  fleetfinesse_id text unique not null,
  customer_name text not null,
  customer_phone text not null,             -- E.164 format
  vehicle_year text,
  vehicle_make text,
  vehicle_model text,
  pickup_at timestamptz not null,           -- store UTC, render ET
  return_at timestamptz not null,
  status text not null default 'reserved',  -- reserved | active | returned | cancelled
  raw_payload jsonb not null,               -- entire FF webhook body, for debugging
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
create index on reservations (status);
create index on reservations (pickup_at);
create index on reservations (return_at);
```

### `scheduled_messages`
The dispatcher's worklist.

```sql
create table scheduled_messages (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid references reservations(id) on delete cascade,
  message_type text not null,        -- pickup_confirmation | return_3d | return_24h
  send_at timestamptz not null,
  status text not null default 'pending',  -- pending | sent | cancelled | failed
  rendered_body text,                -- final message text, rendered at insert time
  twilio_sid text,                   -- set after send
  twilio_error text,                 -- set on failure
  sent_at timestamptz,
  attempts int default 0,
  created_at timestamptz default now()
);
create index on scheduled_messages (status, send_at);
create unique index on scheduled_messages (reservation_id, message_type)
  where status != 'cancelled';       -- prevent duplicate live schedules per reservation
```

### `sent_messages_log`
Optional but useful for the dashboard's "what got sent" view. You can also derive this from `scheduled_messages WHERE status='sent'` — your call. I'd skip the separate table.

---

## Message templates (with placeholders)

Store these as constants in `lib/templates.ts`. Each is one function returning a string.

```ts
// Pickup confirmation — fires morning of pickup day at 07:00 ET
export const pickupConfirmation = (r: Reservation) => `
Your ${r.vehicle_year} ${r.vehicle_make} ${r.vehicle_model} reservation is confirmed. Please pick up vehicle at 1576 Atkinson Road, Lawrenceville GA 30043 today by 10am prompt.

Please feel free to call if you need to reschedule your pickup appointment.

Thank you for choosing Dimos Hauling & Rentals.
`.trim();

// Return reminder — 3 days before return at 09:00 ET
export const returnReminder3d = (r: Reservation) => `
Your rental car ${r.vehicle_year} ${r.vehicle_make} ${r.vehicle_model} will be due for return in 3 days. If you wish to extend rental, please make payment before the due date.

Please plan and prepare accordingly.

Thank you for choosing Dimos Hauling & Rentals.
`.trim();

// Return reminder — 24 hours before return at 09:00 ET
export const returnReminder24h = (r: Reservation) => `
Your rental car ${r.vehicle_year} ${r.vehicle_make} ${r.vehicle_model} is due for return tomorrow. If you wish to extend rental, please make payment now. Please ignore if you have made extension payment already.

If you are returning, please kindly drop off vehicle at 1576 Atkinson Road, Lawrenceville GA 30043 by 10am prompt.

Thank you for choosing Dimos Hauling & Rentals.
`.trim();
```

**SMS segmentation note:** All three messages are >160 chars, so each will send as 2-3 segments. Cost-wise that's ~$0.024-$0.036 per send. Acceptable. Don't try to shorten — the client signed off on this wording.

**Compliance footer:** First message a customer ever receives in their lifecycle should include "Reply STOP to opt out." Twilio enforces this for 10DLC. Add it to the pickup confirmation template, or send a separate one-time onboarding text when a new customer is created.

---

## Phase 0 — Parallel-track setup (do these on Day 1, before any code)

These have lead times so kick them off first.

1. **Twilio account** — sign up, add credit card, request a local phone number with Lawrenceville GA (770/678/470) area code (~$1.15/mo).
2. **A2P 10DLC registration** — submit Brand (needs client's EIN) and Campaign (use the 3 templates above as sample messages). Campaign description: *"Booking confirmations and return reminders for opted-in rental customers of Dimos Hauling & Rentals."* Carrier review: 10-15 business days. **This is your critical path.**
3. **Privacy policy URL** — client's website needs a privacy policy that mentions SMS. If they don't have one, give them a generic template. Twilio will reject the campaign without it.
4. **FleetFinesse API key** — client logs into app.fleetfinesse.com, generates an API key, sends it to you. You'll use this in the webhook subscribe call.
5. **Supabase project** — create new project, save the URL + service role key + anon key.
6. **Vercel project** — link to your GitHub repo, upgrade to Pro ($20/mo) for 1-minute cron support.
7. **Domain** — decide where dashboard lives. Subdomain on your existing infra (e.g., `dimos.clarivue.io`) is fastest. Or buy something like `dimos-rentals-ops.com`.

---

## Phase 1 — Project scaffold (Day 1, 1 hour)

```bash
npx create-next-app@latest dimos-sms --typescript --tailwind --app --src-dir
cd dimos-sms
npm i @supabase/supabase-js @supabase/ssr twilio zod date-fns date-fns-tz
npm i -D @types/node
```

Directory layout:
```
src/
  app/
    api/
      webhooks/fleetfinesse/route.ts    # receive FF webhooks
      cron/dispatch/route.ts            # send due messages
      cron/subscribe/route.ts           # idempotent webhook subscription
    dashboard/
      page.tsx                          # owner view
      layout.tsx                        # auth guard
    login/page.tsx                      # magic link
  lib/
    supabase/server.ts                  # server client
    supabase/client.ts                  # browser client
    twilio.ts                           # sendSms()
    templates.ts                        # message templates
    scheduling.ts                       # computeSendTimes()
    fleetfinesse.ts                     # API client + webhook signature verify
  types/
    db.ts                               # generated from supabase
```

Env vars (`.env.local`):
```
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
TWILIO_ACCOUNT_SID=
TWILIO_AUTH_TOKEN=
TWILIO_FROM_NUMBER=+1XXXXXXXXXX
FLEETFINESSE_API_KEY=
FLEETFINESSE_WEBHOOK_SECRET=    # if FF supports signed webhooks; check docs
CRON_SECRET=                    # for protecting /api/cron/* from public hits
```

`vercel.json` for cron:
```json
{
  "crons": [
    { "path": "/api/cron/dispatch", "schedule": "* * * * *" }
  ]
}
```

---

## Phase 2 — Database (Day 1, 30 min)

Run the schema SQL above in Supabase SQL editor. Enable Row Level Security on all three tables. For v1, owner sees everything via service role on server; dashboard pulls via authenticated session.

Generate TS types:
```bash
npx supabase gen types typescript --project-id <id> > src/types/db.ts
```

---

## Phase 3 — Webhook intake (Day 1-2)

### 3a. Subscribe to FleetFinesse webhooks

One-time setup endpoint, called manually after deploy. Hits FleetFinesse's `/api/admin/zapier/triggers/subscribe` for each event we care about:

- `Reservation Created` → our `/api/webhooks/fleetfinesse?event=created`
- `Reservation Status Changed` → our `/api/webhooks/fleetfinesse?event=status_changed`

Store the subscription IDs so you can unsubscribe later.

### 3b. Webhook handler

`src/app/api/webhooks/fleetfinesse/route.ts`:

```ts
// Pseudocode
export async function POST(req: Request) {
  // 1. Verify signature/secret (check FleetFinesse docs for their scheme)
  // 2. Parse body, validate with Zod
  // 3. Extract: fleetfinesse_id, customer name/phone, vehicle, pickup_at, return_at, status
  // 4. Upsert into `reservations` table
  // 5. Decide what to do based on event type:
  //    - 'created' → schedule 3 messages
  //    - 'status_changed' to 'cancelled'/'returned' → cancel pending messages
  //    - 'status_changed' with new dates → reschedule
  // 6. Return 200 fast (process async if needed — FF will retry on non-200)
}
```

### 3c. Scheduling logic (`lib/scheduling.ts`)

The tricky bit — all timezone-aware.

```ts
import { zonedTimeToUtc } from 'date-fns-tz';
import { subDays, set } from 'date-fns';

const TZ = 'America/New_York';

export function computeSendTimes(pickup_at: Date, return_at: Date) {
  // Pickup confirmation: 07:00 ET on pickup day
  const pickupDay = set(pickup_at, { hours: 7, minutes: 0, seconds: 0, milliseconds: 0 });
  const pickup_send_at = zonedTimeToUtc(pickupDay, TZ);

  // Return 3-day: 09:00 ET, 3 days before return day
  const r3 = set(subDays(return_at, 3), { hours: 9, minutes: 0, seconds: 0, milliseconds: 0 });
  const return_3d_send_at = zonedTimeToUtc(r3, TZ);

  // Return 24h: 09:00 ET, day before return
  const r1 = set(subDays(return_at, 1), { hours: 9, minutes: 0, seconds: 0, milliseconds: 0 });
  const return_24h_send_at = zonedTimeToUtc(r1, TZ);

  return { pickup_send_at, return_3d_send_at, return_24h_send_at };
}
```

**Edge cases to handle:**
- Booking made the same day as pickup, after 7am → pickup_send_at is in the past. Send immediately instead.
- Rental shorter than 3 days → return_3d_send_at is before pickup. Skip that message entirely.
- Rental shorter than 24h → return_24h_send_at is before pickup. Skip.
- Timezone confusion — store everything UTC, only convert at render time.

### 3d. Cancellation/update on status change

When FF fires `status_changed`:
- New status = `cancelled` or `returned` → mark all pending messages for that reservation as `cancelled`
- New dates → recompute send times, cancel old pending rows, insert new ones

Use the unique partial index `(reservation_id, message_type) where status != 'cancelled'` to make this safe.

---

## Phase 4 — Dispatcher (Day 2)

`src/app/api/cron/dispatch/route.ts`:

```ts
// Pseudocode
export async function GET(req: Request) {
  // 1. Verify CRON_SECRET header (Vercel sends it as Authorization: Bearer <secret>)
  // 2. SELECT * FROM scheduled_messages
  //      WHERE status = 'pending'
  //        AND send_at <= now()
  //        AND attempts < 3
  //      ORDER BY send_at ASC
  //      LIMIT 50
  // 3. For each row:
  //    - Try sending via Twilio
  //    - On success: UPDATE status='sent', twilio_sid=X, sent_at=now()
  //    - On failure: UPDATE attempts=attempts+1, twilio_error=msg
  //      If attempts >= 3, set status='failed'
  // 4. Return summary { processed, sent, failed }
}
```

Twilio client (`lib/twilio.ts`):

```ts
import twilio from 'twilio';
const client = twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

export async function sendSms(to: string, body: string) {
  return client.messages.create({
    from: process.env.TWILIO_FROM_NUMBER,
    to,                    // must be E.164: +14045551234
    body,
  });
}
```

**Phone normalization:** Whatever FleetFinesse gives you (`(404) 555-1234`, `404-555-1234`), normalize to E.164 (`+14045551234`) before storing. Twilio rejects non-E.164. Use `libphonenumber-js`.

---

## Phase 5 — Mini dashboard (Day 2-3)

Single page, 4 sections. Use Supabase realtime so it updates live.

1. **Today's activity** — count of scheduled-for-today, sent-today, failed-today
2. **Upcoming queue** — table of pending messages with send_at, customer, vehicle, type. Sort by send_at asc.
3. **Active rentals** — reservations where status = 'active', shows vehicle out and return due
4. **Sent log** — last 50 sent messages, with delivery status from Twilio

Auth: Supabase magic link, single owner email allow-listed in middleware. Don't overbuild auth for v1.

Use Tailwind + shadcn/ui for components. Don't spend more than half a day on visual design.

---

## Phase 6 — Testing (Day 3)

Test cases that MUST pass before going live:

1. **Happy path** — Create test reservation in FleetFinesse (1 day rental, pickup tomorrow). Verify 3 rows in scheduled_messages with correct send_at values in ET.
2. **Short rental** — Create same-day rental, 6-hour duration. Verify only pickup_confirmation is scheduled; return reminders skipped.
3. **Cancel** — Mark reservation cancelled in FF. Verify pending messages flip to cancelled.
4. **Date change** — Extend rental return date by 2 days. Verify return reminders rescheduled to new times.
5. **Dispatcher** — Manually insert a row with send_at = now() - 1 minute. Trigger cron. Verify message sends to your own phone.
6. **Failure** — Insert a row with bogus phone number. Verify status flips to failed after 3 attempts.
7. **Timezone** — Verify a pickup at "10am Friday" (FF UI) sends the 7am ET message Friday morning, not Friday afternoon.
8. **DST** — Pick a reservation that spans the DST boundary. Verify send times stay at 7/9 ET, not drift by an hour.
9. **Duplicate webhook** — FleetFinesse may retry. Verify upsert by `fleetfinesse_id` doesn't create duplicate schedules.

---

## Phase 7 — Go-live (Day 4, contingent on 10DLC approval)

Cannot send to real customers until A2P 10DLC is approved. Pre-approval testing uses your own phone only.

1. Confirm Twilio campaign status = approved
2. Confirm FleetFinesse webhooks subscribed in production
3. Final smoke test: create a real reservation for yourself in FF
4. Walk client through the dashboard, give magic-link login
5. Watch the first 3-5 real bookings closely — check dashboard, check delivery, ask client if anything looks off

---

## Open questions to resolve before Phase 3

These don't block Day 1 work but I need answers from the client and/or FleetFinesse docs:

1. **Is pickup time always 10am at this lot, or does FleetFinesse store a specific pickup time per reservation?** If per-reservation, we should use that for the "by 10am prompt" wording (replace "10am" with actual time).
2. **Does FleetFinesse fire a webhook on reservation date changes, or only status changes?** If date changes silently, we need a daily reconciliation cron that pulls reservations via API and compares.
3. **Does FleetFinesse sign webhooks (HMAC) or just send the API key in payload?** Affects signature verification approach.
4. **What's the exact status string for "cancelled" — `cancelled`, `Cancelled`, `CANCELLED`?** Capture from first real test event.
5. **Should the pickup confirmation include "Reply STOP to opt out" or do we handle compliance via a separate one-time onboarding text per new customer?**

---

## What I'd build in what order (if I were you)

**Day 1 (Phase 0 + 1 + 2):** Accounts, scaffold, schema. Kick off 10DLC registration — this clock is now ticking.

**Day 2 (Phase 3 + 4):** Webhook intake → DB. Scheduling logic. Dispatcher. Hit Twilio with test sends to your own phone.

**Day 3 (Phase 5 + 6):** Dashboard. Run all 9 test cases. Fix bugs.

**Day 4-14:** Wait for 10DLC approval. Polish dashboard, write a 1-page operator runbook for the client (how to read the dashboard, what to do if something fails).

**Day 15ish:** Go live with real customers.

---

## What's explicitly OUT of scope for v1

These are tempting but defer until v2 once v1 is stable:

- Owner alerts (vehicle out / vehicle back)
- Booking confirmation at moment of reservation
- Two-way conversations (customer replies)
- Multi-vehicle owner routing
- Multiple rental locations
- Reply STOP handling beyond Twilio's default
- Customer self-service portal
- Analytics beyond basic counts
