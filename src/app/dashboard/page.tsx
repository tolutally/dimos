import { supabaseServer } from "@/lib/supabase/server";
import Console from "@/components/Console";
import type { Reservation, ScheduledMessage } from "@/types/db";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const supabase = await supabaseServer();

  const [{ data: messages }, { data: reservations }] = await Promise.all([
    supabase
      .from("scheduled_messages")
      .select("*")
      .order("send_at", { ascending: true })
      .limit(400),
    supabase
      .from("reservations")
      .select("*")
      .order("return_at", { ascending: true })
      .limit(200),
  ]);

  return (
    <Console
      initialMessages={(messages ?? []) as ScheduledMessage[]}
      initialReservations={(reservations ?? []) as Reservation[]}
    />
  );
}
