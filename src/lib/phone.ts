/**
 * Phone normalization. FleetFinesse may deliver "(404) 555-1234",
 * "404-555-1234", "4045551234"… Twilio only accepts E.164.
 */
import { parsePhoneNumberFromString } from "libphonenumber-js";

export function toE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const parsed = parsePhoneNumberFromString(raw, "US");
  if (!parsed || !parsed.isValid()) return null;
  return parsed.number; // E.164
}
