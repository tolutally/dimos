/**
 * Twilio sender. One job: take E.164 + body, return sid or throw.
 */
import twilio from "twilio";
import { env } from "@/lib/env";

let client: ReturnType<typeof twilio> | null = null;

function getClient() {
  if (!client) {
    const { TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN } = env();
    client = twilio(TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN);
  }
  return client;
}

export async function sendSms(to: string, body: string): Promise<string> {
  const msg = await getClient().messages.create({
    from: env().TWILIO_FROM_NUMBER,
    to,
    body,
  });
  return msg.sid;
}
