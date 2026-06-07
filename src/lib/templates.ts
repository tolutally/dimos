/**
 * SMS templates — wording approved by client 2026-05-27.
 * Do not "improve" the copy without client sign-off.
 *
 * Each template is >160 chars → sends as 2–3 SMS segments. Expected.
 */
import { env } from "@/lib/env";
import type { MessageType, Reservation } from "@/types/db";

function vehicleLabel(r: Pick<Reservation, "vehicle_year" | "vehicle_make" | "vehicle_model">): string {
  const label = [r.vehicle_year, r.vehicle_make, r.vehicle_model].filter(Boolean).join(" ");
  return label || "vehicle";
}

/** Fires 7:00 AM ET on pickup day. */
export function pickupConfirmation(r: Reservation): string {
  const { BUSINESS_NAME, BUSINESS_ADDRESS, PICKUP_DEADLINE_LABEL } = env();
  return [
    `Your ${vehicleLabel(r)} reservation is confirmed. Please pick up vehicle at ${BUSINESS_ADDRESS} today by ${PICKUP_DEADLINE_LABEL} prompt.`,
    ``,
    `Please feel free to call if you need to reschedule your pickup appointment.`,
    ``,
    `Thank you for choosing ${BUSINESS_NAME}. Reply STOP to opt out.`,
  ].join("\n");
}

/** Fires 9:00 AM ET, 3 days before return day. */
export function returnReminder3d(r: Reservation): string {
  const { BUSINESS_NAME } = env();
  return [
    `Your rental car ${vehicleLabel(r)} will be due for return in 3 days. If you wish to extend rental, please make payment before the due date.`,
    ``,
    `Please plan and prepare accordingly.`,
    ``,
    `Thank you for choosing ${BUSINESS_NAME}.`,
  ].join("\n");
}

/** Fires 9:00 AM ET, the day before return day. */
export function returnReminder24h(r: Reservation): string {
  const { BUSINESS_NAME, BUSINESS_ADDRESS, PICKUP_DEADLINE_LABEL } = env();
  return [
    `Your rental car ${vehicleLabel(r)} is due for return tomorrow. If you wish to extend rental, please make payment now. Please ignore if you have made extension payment already.`,
    ``,
    `If you are returning, please kindly drop off vehicle at ${BUSINESS_ADDRESS} by ${PICKUP_DEADLINE_LABEL} prompt.`,
    ``,
    `Thank you for choosing ${BUSINESS_NAME}.`,
  ].join("\n");
}

export function renderTemplate(type: MessageType, r: Reservation): string {
  switch (type) {
    case "pickup_confirmation":
      return pickupConfirmation(r);
    case "return_3d":
      return returnReminder3d(r);
    case "return_24h":
      return returnReminder24h(r);
  }
}
