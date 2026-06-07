/**
 * POST /api/admin/subscribe — one-time setup, idempotent.
 * Registers our webhook URL with FleetFinesse for each event.
 *
 * Usage after deploy:
 *   curl -X POST https://YOUR_APP.vercel.app/api/admin/subscribe \
 *     -H "Authorization: Bearer $CRON_SECRET"
 */
import { NextRequest, NextResponse } from "next/server";
import { EVENTS_TO_SUBSCRIBE, subscribeToEvent } from "@/lib/fleetfinesse";
import { env } from "@/lib/env";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = req.headers.get("authorization");
  if (auth !== `Bearer ${env().CRON_SECRET}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const results: Record<string, string> = {};
  for (const eventName of EVENTS_TO_SUBSCRIBE) {
    try {
      await subscribeToEvent(eventName);
      results[eventName] = "subscribed";
    } catch (err) {
      results[eventName] = err instanceof Error ? err.message : String(err);
    }
  }
  return NextResponse.json({ results });
}
