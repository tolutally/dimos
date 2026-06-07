/**
 * FleetFinesse integration.
 *
 * ⚠️  FIELD-NAME PLACEHOLDERS ⚠️
 * The exact webhook payload shape isn't public — it's behind the
 * authenticated docs at app.fleetfinesse.com/documentation. The Zod
 * schema below covers the most likely field names; on first real test
 * event, open the dashboard's raw_payload (or Supabase) and adjust the
 * FIELD_MAP in one place. Everything downstream is shape-agnostic.
 */
import { z } from "zod";
import { env } from "@/lib/env";
import { toE164 } from "@/lib/phone";
import type { ReservationStatus } from "@/types/db";

// ── 1. FIELD_MAP: the only thing you should need to edit ─────────
// Maps our canonical names → candidate keys in FF payloads, tried in order.
const FIELD_MAP = {
  reservationId: ["reservation_id", "reservationId", "id", "booking_id"],
  customerName: ["customer_name", "customerName", "renter_name", "full_name", "name"],
  customerPhone: ["customer_phone", "customerPhone", "phone", "phone_number", "mobile"],
  vehicleYear: ["vehicle_year", "vehicleYear", "year"],
  vehicleMake: ["vehicle_make", "vehicleMake", "make"],
  vehicleModel: ["vehicle_model", "vehicleModel", "model"],
  pickupAt: ["pickup_at", "pickupAt", "pickup_date", "pickup_datetime", "start_date", "start_at"],
  returnAt: ["return_at", "returnAt", "return_date", "return_datetime", "end_date", "end_at", "due_date"],
  status: ["status", "reservation_status", "new_status"],
  eventName: ["eventName", "event_name", "event", "trigger"],
  apikey: ["apikey", "api_key", "apiKey"],
} as const;

function pick(obj: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const k of keys) {
    if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];
    // also check one level of nesting under common containers
    for (const container of ["reservation", "data", "booking", "customer", "vehicle"]) {
      const inner = obj[container];
      if (inner && typeof inner === "object") {
        const v = (inner as Record<string, unknown>)[k];
        if (v !== undefined && v !== null && v !== "") return v;
      }
    }
  }
  return undefined;
}

// ── 2. Canonical parsed event ────────────────────────────────────
export interface FleetFinesseEvent {
  eventName: string;
  reservationId: string;
  customerName: string;
  customerPhone: string; // E.164
  vehicleYear: string | null;
  vehicleMake: string | null;
  vehicleModel: string | null;
  pickupAt: Date;
  returnAt: Date;
  status: ReservationStatus;
  raw: Record<string, unknown>;
}

const coerceString = z.coerce.string().min(1);
const coerceDate = z.coerce.date();

// FF status strings → our canonical statuses.
// ⚠️ PLACEHOLDER: confirm exact strings from the first real event.
const STATUS_MAP: Record<string, ReservationStatus> = {
  reserved: "reserved",
  confirmed: "reserved",
  pending: "reserved",
  upcoming: "reserved",
  active: "active",
  "picked up": "active",
  picked_up: "active",
  "in progress": "active",
  in_progress: "active",
  ongoing: "active",
  returned: "returned",
  completed: "returned",
  complete: "returned",
  closed: "returned",
  cancelled: "cancelled",
  canceled: "cancelled",
  void: "cancelled",
};

export function mapStatus(raw: unknown): ReservationStatus {
  const s = String(raw ?? "").trim().toLowerCase();
  return STATUS_MAP[s] ?? "reserved";
}

// ── 3. Verification ──────────────────────────────────────────────
// FF's Zapier docs show the API key travels in the payload body
// (the "apikey" field in the subscribe contract). We verify webhooks
// the same way: payload apikey must equal our shared secret.
// If FF turns out to sign via HMAC header, swap the check here.
export function verifyWebhook(payload: Record<string, unknown>): boolean {
  const provided = pick(payload, FIELD_MAP.apikey);
  return typeof provided === "string" && provided === env().FLEETFINESSE_WEBHOOK_SECRET;
}

// ── 4. Parse ─────────────────────────────────────────────────────
export function parseEvent(payload: Record<string, unknown>): FleetFinesseEvent {
  const phoneRaw = coerceString.parse(pick(payload, FIELD_MAP.customerPhone));
  const phone = toE164(phoneRaw);
  if (!phone) throw new Error(`Unparseable customer phone: "${phoneRaw}"`);

  return {
    eventName: String(pick(payload, FIELD_MAP.eventName) ?? "unknown"),
    reservationId: coerceString.parse(pick(payload, FIELD_MAP.reservationId)),
    customerName: coerceString.parse(pick(payload, FIELD_MAP.customerName)),
    customerPhone: phone,
    vehicleYear: optional(pick(payload, FIELD_MAP.vehicleYear)),
    vehicleMake: optional(pick(payload, FIELD_MAP.vehicleMake)),
    vehicleModel: optional(pick(payload, FIELD_MAP.vehicleModel)),
    pickupAt: coerceDate.parse(pick(payload, FIELD_MAP.pickupAt)),
    returnAt: coerceDate.parse(pick(payload, FIELD_MAP.returnAt)),
    status: mapStatus(pick(payload, FIELD_MAP.status)),
    raw: payload,
  };
}

function optional(v: unknown): string | null {
  return v === undefined || v === null || v === "" ? null : String(v);
}

// ── 5. Webhook subscription (one-time setup) ─────────────────────
// Per the FF docs screenshot: POST /api/admin/zapier/triggers/subscribe
// with { hookUrl, eventName, apikey }.
const SUBSCRIBE_PATH = "/api/admin/zapier/triggers/subscribe";

export const EVENTS_TO_SUBSCRIBE = [
  "Reservation Created",
  "Reservation Status Changed",
  // ⚠️ PLACEHOLDER: confirm exact event names against the FF docs page.
] as const;

export async function subscribeToEvent(eventName: string): Promise<unknown> {
  const { FLEETFINESSE_BASE_URL, FLEETFINESSE_API_KEY, APP_BASE_URL } = env();
  const res = await fetch(`${FLEETFINESSE_BASE_URL}${SUBSCRIBE_PATH}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      hookUrl: `${APP_BASE_URL}/api/webhooks/fleetfinesse`,
      eventName,
      apikey: FLEETFINESSE_API_KEY,
    }),
  });
  if (!res.ok) {
    throw new Error(`FF subscribe failed for "${eventName}": ${res.status} ${await res.text()}`);
  }
  return res.json().catch(() => ({}));
}
