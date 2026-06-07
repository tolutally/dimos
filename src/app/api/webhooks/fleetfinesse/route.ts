/**
 * POST /api/webhooks/fleetfinesse
 *
 * Receives FleetFinesse webhook events. Responsibilities:
 *   1. Verify the shared secret
 *   2. Upsert the reservation (idempotent on fleetfinesse_id — FF may retry)
 *   3. React to state:
 *        reserved            → (re)build the 3-message schedule
 *        cancelled/returned  → cancel everything still pending
 *        date change         → cancel old pending rows, rebuild
 *
 * Always answers fast — FF/Zapier-style hooks retry on non-2xx.
 */
import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabase/admin";
import { parseEvent, verifyWebhook } from "@/lib/fleetfinesse";
import { planMessages } from "@/lib/scheduling";
import { renderTemplate } from "@/lib/templates";
import type { Reservation } from "@/types/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  let payload: Record<string, unknown>;
  try {
    payload = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  if (!verifyWebhook(payload)) {
    console.warn("[webhook] rejected: bad secret");
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  let event;
  try {
    event = parseEvent(payload);
  } catch (err) {
    // Log the full payload so FIELD_MAP can be corrected, but ack with 200
    // to stop FF retrying a payload we'll never parse.
    console.error("[webhook] unparseable payload", err, JSON.stringify(payload));
    return NextResponse.json({ ok: false, error: "unparseable; logged" }, { status: 200 });
  }

  const db = supabaseAdmin();

  // ── 1. Upsert reservation ────────────────────────────────────
  const { data: reservation, error: upsertErr } = await db
    .from("reservations")
    .upsert(
      {
        fleetfinesse_id: event.reservationId,
        customer_name: event.customerName,
        customer_phone: event.customerPhone,
        vehicle_year: event.vehicleYear,
        vehicle_make: event.vehicleMake,
        vehicle_model: event.vehicleModel,
        pickup_at: event.pickupAt.toISOString(),
        return_at: event.returnAt.toISOString(),
        status: event.status,
        raw_payload: event.raw,
      },
      { onConflict: "fleetfinesse_id" }
    )
    .select()
    .single<Reservation>();

  if (upsertErr || !reservation) {
    console.error("[webhook] upsert failed", upsertErr);
    return NextResponse.json({ error: "db upsert failed" }, { status: 500 });
  }

  // ── 2. Terminal states → cancel pending ─────────────────────
  if (event.status === "cancelled" || event.status === "returned") {
    const { error } = await db
      .from("scheduled_messages")
      .update({ status: "cancelled" })
      .eq("reservation_id", reservation.id)
      .eq("status", "pending");
    if (error) console.error("[webhook] cancel failed", error);
    return NextResponse.json({ ok: true, action: "cancelled_pending" });
  }

  // ── 3. Live states → reconcile schedule ─────────────────────
  // Strategy: cancel any pending rows whose send_at no longer matches
  // the (possibly updated) dates, then insert what's missing. The
  // partial unique index makes duplicate inserts impossible.
  const plans = planMessages(new Date(reservation.pickup_at), new Date(reservation.return_at));

  // Cancel stale pending rows (dates changed)
  const { data: existing } = await db
    .from("scheduled_messages")
    .select("id,message_type,send_at,status")
    .eq("reservation_id", reservation.id)
    .in("status", ["pending"]);

  const staleIds =
    existing?.filter((row) => {
      const plan = plans.find((p) => p.message_type === row.message_type);
      if (!plan || plan.skipped) return true; // no longer applicable
      return Math.abs(new Date(row.send_at).getTime() - plan.send_at.getTime()) > 60_000;
    }).map((r) => r.id) ?? [];

  if (staleIds.length) {
    await db.from("scheduled_messages").update({ status: "cancelled" }).in("id", staleIds);
  }

  // Insert missing schedules
  let inserted = 0;
  for (const plan of plans) {
    if (plan.skipped) continue;

    const stillExists = existing?.some(
      (row) => row.message_type === plan.message_type && !staleIds.includes(row.id)
    );
    if (stillExists) continue;

    const { error } = await db.from("scheduled_messages").insert({
      reservation_id: reservation.id,
      message_type: plan.message_type,
      send_at: plan.send_at.toISOString(),
      status: "pending",
      rendered_body: renderTemplate(plan.message_type, reservation),
      to_phone: reservation.customer_phone,
    });

    if (error) {
      // 23505 = unique violation → an already-sent row exists for this
      // type, which is fine (e.g. FF retried after we processed). Skip.
      if (error.code === "23505") continue;
      console.error("[webhook] schedule insert failed", error);
    } else {
      inserted++;
    }
  }

  return NextResponse.json({
    ok: true,
    reservation: reservation.fleetfinesse_id,
    scheduled: inserted,
    cancelled_stale: staleIds.length,
  });
}
