/**
 * Scheduling logic. All the timezone care lives here.
 *
 * Rules (agreed with client):
 *   pickup_confirmation → 07:00 ET on the pickup day
 *   return_3d           → 09:00 ET, 3 days before return day
 *   return_24h          → 09:00 ET, 1 day before return day
 *
 * Edge cases:
 *   - send time already past (e.g. same-day booking after 7am)
 *       → pickup_confirmation sends immediately
 *       → return reminders in the past are skipped (no point reminding
 *         about a window that already closed)
 *   - reminder would land before pickup even happens (short rentals)
 *       → skipped
 *
 * Storage is always UTC. ET only exists at computation/render time.
 * date-fns-tz v3 API: fromZonedTime (wall-clock→UTC), toZonedTime (UTC→wall-clock).
 */
import { fromZonedTime, toZonedTime } from "date-fns-tz";
import { addMinutes, set, subDays } from "date-fns";
import { env } from "@/lib/env";
import type { MessageType } from "@/types/db";

export interface PlannedMessage {
  message_type: MessageType;
  send_at: Date;     // UTC instant
  skipped: boolean;  // true → insert as status 'skipped' for audit, never sends
  skip_reason?: string;
}

/** Set a wall-clock time (in business TZ) on the calendar day of `utcInstant`. */
function atLocalTime(utcInstant: Date, hours: number, minutes = 0): Date {
  const tz = env().BUSINESS_TIMEZONE;
  const wall = toZonedTime(utcInstant, tz);
  const wallAt = set(wall, { hours, minutes, seconds: 0, milliseconds: 0 });
  return fromZonedTime(wallAt, tz);
}

export function planMessages(pickupAt: Date, returnAt: Date, now: Date = new Date()): PlannedMessage[] {
  const plans: PlannedMessage[] = [];

  // ── pickup confirmation: 7am ET on pickup day ──
  let pickupSend = atLocalTime(pickupAt, 7);
  if (pickupSend <= now) {
    // Booked after 7am on pickup day → send right away (small buffer so
    // the row is safely committed before the next dispatcher tick).
    pickupSend = addMinutes(now, 1);
  }
  plans.push({ message_type: "pickup_confirmation", send_at: pickupSend, skipped: false });

  // ── return 3-day: 9am ET, 3 days before return ──
  const r3 = atLocalTime(subDays(returnAt, 3), 9);
  plans.push(qualifyReturnReminder("return_3d", r3, pickupAt, now));

  // ── return 24h: 9am ET, day before return ──
  const r1 = atLocalTime(subDays(returnAt, 1), 9);
  plans.push(qualifyReturnReminder("return_24h", r1, pickupAt, now));

  return plans;
}

function qualifyReturnReminder(
  type: MessageType,
  sendAt: Date,
  pickupAt: Date,
  now: Date
): PlannedMessage {
  if (sendAt <= pickupAt) {
    return {
      message_type: type,
      send_at: sendAt,
      skipped: true,
      skip_reason: "rental too short — reminder would fire before pickup",
    };
  }
  if (sendAt <= now) {
    return {
      message_type: type,
      send_at: sendAt,
      skipped: true,
      skip_reason: "send window already in the past at booking time",
    };
  }
  return { message_type: type, send_at: sendAt, skipped: false };
}
