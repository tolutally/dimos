# Dimos SMS — Automated Rental Reminders

FleetFinesse → Supabase → Twilio. Zero-touch SMS for Dimos Hauling & Rentals.

**Cadences (v1, client-approved 2026-05-27):**

| Message | Fires |
|---|---|
| Pickup confirmation | 7:00 AM ET on pickup day |
| Return reminder 1 | 9:00 AM ET, 3 days before return |
| Return reminder 2 | 9:00 AM ET, day before return |

Cancellations / early returns automatically void any reminders still queued.

---

## Architecture

```
FleetFinesse ──webhook──▶ /api/webhooks/fleetfinesse
                                │ upserts reservation,
                                │ writes scheduled_messages rows
                                ▼
                       Supabase Postgres
                                ▲
            pg_cron (every min) │ POST /api/cron/dispatch
                                ▼
                  claim_due_messages() ──▶ Twilio ──▶ customer
                                │
                                ▼
                     dashboard at /dashboard (realtime)
```

- **Scheduler:** `pg_cron` inside Supabase — no Vercel Pro needed, no third-party cron.
- **Crash safety:** `claim_due_messages()` uses `FOR UPDATE SKIP LOCKED`; rows move
  `pending → sending → sent/failed`; a recovery job un-sticks anything stranded in `sending`.
- **Idempotency:** reservations upsert on `fleetfinesse_id`; a partial unique index prevents
  duplicate live schedules per (reservation, message type) even if FleetFinesse retries.

## Setup (in order)

### 0. Accounts & lead-time items (Day 1 — the 10DLC clock is the critical path)

1. **Twilio**: buy a local GA number (770/678/470). Set it as `TWILIO_FROM_NUMBER`.
2. **A2P 10DLC**: register Brand (client EIN) + Campaign (use the three templates in
   `src/lib/templates.ts` as samples). Approval: 10–15 business days. **You cannot text
   real customers before approval.**
3. Client website needs a privacy policy mentioning SMS (Twilio campaign requirement).

### 1. Supabase

1. Create a project. Copy URL, anon key, service-role key into `.env`.
2. SQL Editor → run `supabase/migrations/001_schema.sql`.
3. Dashboard → Database → Extensions → enable **pg_cron** and **pg_net**.
4. Open `supabase/migrations/002_pg_cron.sql`, replace `{{APP_BASE_URL}}` and
   `{{CRON_SECRET}}`, run it.
5. Auth → URL Configuration → set Site URL to your deployed app URL.

### 2. Deploy the app

```bash
cp .env.example .env.local   # fill every placeholder
npm install
npm run dev                  # local check
```

Push to GitHub → import in Vercel (Hobby tier is fine) → add all env vars from
`.env.example` → deploy.

### 3. Wire FleetFinesse

```bash
curl -X POST https://YOUR_APP.vercel.app/api/admin/subscribe \
  -H "Authorization: Bearer YOUR_CRON_SECRET"
```

Then create a **test reservation** in FleetFinesse and check:

- Vercel logs show the webhook arriving
- `reservations` has a row; `raw_payload` shows the real field names
- If parsing failed, adjust `FIELD_MAP` in `src/lib/fleetfinesse.ts` (one place) and redeploy
- Confirm real status strings against `STATUS_MAP` in the same file

### 4. Smoke-test the dispatcher

```sql
-- in Supabase SQL editor: force a message due now, aimed at YOUR phone
update scheduled_messages
   set send_at = now() - interval '1 minute', to_phone = '+1YOURPHONE'
 where id = 'SOME_PENDING_ID';
```

Within a minute you should receive the text and see the row flip to `sent`
on the dashboard.

### 5. Go-live checklist

- [ ] 10DLC campaign **approved** in Twilio console
- [ ] All 9 test cases below pass
- [ ] FleetFinesse native SMS confirmations **disabled** (avoid double-texting)
- [ ] Owner can log into the dashboard (their email in `OWNER_EMAILS`)

## Test cases

1. Happy path: new reservation → 3 pending rows with correct ET send times
2. Short rental (<3 days): `return_3d` skipped, others scheduled
3. Same-day booking after 7 AM ET: pickup confirmation sends within ~1 min
4. Cancellation: pending rows flip to `cancelled`
5. Date change: stale rows cancelled, new rows inserted at new times
6. Dispatcher: due row sends, sid recorded
7. Bad phone: 3 attempts then `failed`, error visible on dashboard
8. Duplicate webhook delivery: no duplicate schedules (unique index holds)
9. DST boundary: send times stay 7:00/9:00 ET across the change

## Operations

| Task | How |
|---|---|
| See queue / log | `/dashboard` |
| Cron health | `select * from cron.job_run_details order by start_time desc limit 20;` |
| HTTP results from cron | `select * from net._http_response order by created desc limit 20;` |
| Pause everything | `select cron.unschedule('dispatch-sms');` |
| Resume | re-run the schedule block in `002_pg_cron.sql` |
| Change message copy | `src/lib/templates.ts` → redeploy (affects new schedules only; `rendered_body` is frozen at schedule time) |

## Placeholders you must replace

| Where | What |
|---|---|
| `.env.example` → `.env.local` / Vercel env | every `YOUR_*` value |
| `002_pg_cron.sql` | `{{APP_BASE_URL}}`, `{{CRON_SECRET}}` |
| `src/lib/fleetfinesse.ts` | `FIELD_MAP`, `STATUS_MAP`, `EVENTS_TO_SUBSCRIBE` — verify against first real payload |

## Out of scope (v2 candidates)

Owner alerts (vehicle out/back), booking-moment confirmation, two-way replies,
multi-location, analytics. The schema already supports adding message types:
extend the `message_type` check constraint, add a template, add a plan rule.
