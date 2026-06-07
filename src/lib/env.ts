/**
 * Centralized, validated environment access.
 * Fails fast at boot with a readable message instead of
 * undefined-at-runtime mysteries.
 */
import { z } from "zod";

const serverSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20),

  TWILIO_ACCOUNT_SID: z.string().startsWith("AC"),
  TWILIO_AUTH_TOKEN: z.string().min(16),
  TWILIO_FROM_NUMBER: z.string().regex(/^\+1\d{10}$/, "must be E.164, e.g. +17705551234"),

  FLEETFINESSE_BASE_URL: z.string().url().default("https://app.fleetfinesse.com"),
  FLEETFINESSE_API_KEY: z.string().min(8),
  FLEETFINESSE_WEBHOOK_SECRET: z.string().min(8),

  APP_BASE_URL: z.string().url(),
  CRON_SECRET: z.string().min(24),
  OWNER_EMAILS: z.string().min(3),

  BUSINESS_NAME: z.string().default("Dimos Hauling & Rentals"),
  BUSINESS_ADDRESS: z.string().default("1576 Atkinson Road, Lawrenceville GA 30043"),
  BUSINESS_PHONE: z.string().default(""),
  BUSINESS_TIMEZONE: z.string().default("America/New_York"),
  PICKUP_DEADLINE_LABEL: z.string().default("10am"),
});

let cached: z.infer<typeof serverSchema> | null = null;

export function env() {
  if (cached) return cached;
  const parsed = serverSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `  - ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new Error(`Missing/invalid environment variables:\n${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export function ownerEmails(): string[] {
  return env()
    .OWNER_EMAILS.split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}
