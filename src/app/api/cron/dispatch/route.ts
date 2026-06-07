/**
 * POST /api/cron/dispatch  — called by pg_cron every minute.
 *
 * Crash-safe send loop:
 *   1. claim_due_messages() RPC atomically flips due rows
 *      pending → sending (FOR UPDATE SKIP LOCKED → no double-claims)
 *   2. Re-check the reservation is still live (guards the race where
 *      a customer returned/cancelled between scheduling and now)
 *   3. Send via Twilio
 *   4. sent → record sid; failure → back to pending (retry) or failed
 *      after 3 attempts
 */
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { sendSms } from "@/lib/twilio";
import { env } from "@/lib/env";
import type { Reservation, ScheduledMessage } from "@/types/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${env().CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const db = supabaseAdmin();

  const { data: claimed, error: claimErr } = await db.rpc("claim_due_messages", {
    batch_size: 50,
  });
  if (claimErr) {
    console.error("[dispatch] claim failed", claimErr);
    return NextResponse.json({ error: "claim failed" }, { status: 500 });
  }

  const messages = (claimed ?? []) as ScheduledMessage[];
  if (!messages.length) {
    return NextResponse.json({ processed: 0, sent: 0, failed: 0, suppressed: 0 });
  }

  let sent = 0, failed = 0, suppressed = 0;

  for (const msg of messages) {
    // ── last-second liveness check ──
    const { data: r } = await db
      .from("reservations")
      .select("status")
      .eq("id", msg.reservation_id)
      .single<Pick<Reservation, "status">>();

    if (!r || r.status === "cancelled" || r.status === "returned") {
      await db.from("scheduled_messages")
        .update({ status: "cancelled", twilio_error: "reservation no longer live at send time" })
        .eq("id", msg.id);
      suppressed++;
      continue;
    }

    try {
      const sid = await sendSms(msg.to_phone, msg.rendered_body);
      await db.from("scheduled_messages")
        .update({ status: "sent", twilio_sid: sid, sent_at: new Date().toISOString(), twilio_error: null })
        .eq("id", msg.id);
      sent++;
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const terminal = msg.attempts >= 3; // attempts was already incremented by claim
      await db.from("scheduled_messages")
        .update({ status: terminal ? "failed" : "pending", twilio_error: detail })
        .eq("id", msg.id);
      console.error(`[dispatch] send failed (attempt ${msg.attempts})`, msg.id, detail);
      failed++;
    }
  }

  return NextResponse.json({ processed: messages.length, sent, failed, suppressed });
}
