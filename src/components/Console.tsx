"use client";

/**
 * Owner console. Four panels:
 *   1. Today's counters
 *   2. Upcoming queue (pending, soonest first)
 *   3. Vehicles out (active reservations)
 *   4. Sent / failed log
 * Subscribes to Supabase realtime so it updates without refresh.
 */
import { useEffect, useMemo, useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";
import type { Reservation, ScheduledMessage } from "@/types/db";

const ET = "America/New_York";

function fmt(ts: string, opts: Intl.DateTimeFormatOptions): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: ET, ...opts }).format(new Date(ts));
}
const fmtDay = (ts: string) => fmt(ts, { month: "short", day: "numeric" });
const fmtTime = (ts: string) => fmt(ts, { hour: "numeric", minute: "2-digit" });
const fmtFull = (ts: string) => `${fmtDay(ts)} · ${fmtTime(ts)}`;

const TYPE_LABEL: Record<ScheduledMessage["message_type"], string> = {
  pickup_confirmation: "PICKUP CONF",
  return_3d: "RETURN −3D",
  return_24h: "RETURN −24H",
};

function vehicleOf(r?: Reservation): string {
  if (!r) return "—";
  return [r.vehicle_year, r.vehicle_make, r.vehicle_model].filter(Boolean).join(" ") || "vehicle";
}

export default function Console({
  initialMessages,
  initialReservations,
}: {
  initialMessages: ScheduledMessage[];
  initialReservations: Reservation[];
}) {
  const [messages, setMessages] = useState(initialMessages);
  const [reservations, setReservations] = useState(initialReservations);
  const [connected, setConnected] = useState(false);

  // ── realtime ──
  useEffect(() => {
    const supabase = supabaseBrowser();
    const channel = supabase
      .channel("console")
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "scheduled_messages" },
        (payload) => {
          setMessages((prev) => {
            const row = (payload.new ?? payload.old) as ScheduledMessage;
            const without = prev.filter((m) => m.id !== row.id);
            return payload.eventType === "DELETE"
              ? without
              : [...without, payload.new as ScheduledMessage].sort(
                  (a, b) => a.send_at.localeCompare(b.send_at)
                );
          });
        }
      )
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "reservations" },
        (payload) => {
          setReservations((prev) => {
            const row = (payload.new ?? payload.old) as Reservation;
            const without = prev.filter((r) => r.id !== row.id);
            return payload.eventType === "DELETE"
              ? without
              : [...without, payload.new as Reservation].sort(
                  (a, b) => a.return_at.localeCompare(b.return_at)
                );
          });
        }
      )
      .subscribe((status) => setConnected(status === "SUBSCRIBED"));

    return () => {
      supabase.removeChannel(channel);
    };
  }, []);

  const byId = useMemo(
    () => Object.fromEntries(reservations.map((r) => [r.id, r])),
    [reservations]
  );

  // ── derived views ──
  const todayKey = new Intl.DateTimeFormat("en-CA", { timeZone: ET }).format(new Date());
  const isToday = (ts: string) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: ET }).format(new Date(ts)) === todayKey;

  const stats = useMemo(() => {
    const dueToday = messages.filter((m) => m.status === "pending" && isToday(m.send_at)).length;
    const sentToday = messages.filter((m) => m.status === "sent" && m.sent_at && isToday(m.sent_at)).length;
    const failed = messages.filter((m) => m.status === "failed").length;
    const out = reservations.filter((r) => r.status === "active").length;
    return { dueToday, sentToday, failed, out };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages, reservations, todayKey]);

  const upcoming = messages.filter((m) => m.status === "pending").slice(0, 25);
  const vehiclesOut = reservations.filter((r) => r.status === "active");
  const log = [...messages]
    .filter((m) => m.status === "sent" || m.status === "failed")
    .sort((a, b) => (b.sent_at ?? b.created_at).localeCompare(a.sent_at ?? a.created_at))
    .slice(0, 50);

  return (
    <main className="max-w-6xl mx-auto px-4 py-8">
      {/* ── header ── */}
      <header className="flex items-end justify-between mb-8 rise">
        <div>
          <p className="font-display text-amber text-xs tracking-[0.35em] uppercase">
            Dimos Hauling &amp; Rentals
          </p>
          <h1 className="font-display text-5xl font-bold uppercase tracking-tight leading-none">
            SMS Console
          </h1>
        </div>
        <div className="flex items-center gap-2 text-xs text-ash">
          <span
            className={`inline-block w-2 h-2 rounded-full ${
              connected ? "bg-moss live-dot" : "bg-rust"
            }`}
          />
          {connected ? "LIVE" : "CONNECTING"}
        </div>
      </header>

      {/* ── 1. counters ── */}
      <section className="grid grid-cols-2 md:grid-cols-4 gap-px bg-seam border border-seam mb-8 rise rise-1">
        <Stat label="Due today" value={stats.dueToday} tone="text-amber" />
        <Stat label="Sent today" value={stats.sentToday} tone="text-moss" />
        <Stat label="Vehicles out" value={stats.out} tone="text-steel" />
        <Stat label="Failed" value={stats.failed} tone={stats.failed ? "text-rust" : "text-ash"} />
      </section>

      <div className="grid lg:grid-cols-2 gap-8">
        {/* ── 2. upcoming queue ── */}
        <Panel title="Upcoming queue" className="rise rise-2">
          {upcoming.length === 0 ? (
            <Empty>No messages queued. They'll appear as bookings come in.</Empty>
          ) : (
            <ul className="divide-y divide-seam">
              {upcoming.map((m) => {
                const r = byId[m.reservation_id];
                return (
                  <li key={m.id} className="py-3 flex items-center gap-3">
                    <Badge type={m.message_type} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm truncate">{r?.customer_name ?? "—"}</p>
                      <p className="text-xs text-ash truncate">{vehicleOf(r)}</p>
                    </div>
                    <time className="text-xs text-amber whitespace-nowrap">{fmtFull(m.send_at)}</time>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>

        {/* ── 3. vehicles out ── */}
        <Panel title="Vehicles out" className="rise rise-3">
          {vehiclesOut.length === 0 ? (
            <Empty>Nothing on the road right now.</Empty>
          ) : (
            <ul className="divide-y divide-seam">
              {vehiclesOut.map((r) => (
                <li key={r.id} className="py-3 flex items-center gap-3">
                  <span className="hazard w-1.5 self-stretch shrink-0" />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm truncate">{vehicleOf(r)}</p>
                    <p className="text-xs text-ash truncate">
                      {r.customer_name} · {r.customer_phone}
                    </p>
                  </div>
                  <div className="text-right whitespace-nowrap">
                    <p className="text-[10px] text-ash uppercase tracking-widest">Due back</p>
                    <time className="text-xs text-bone">{fmtFull(r.return_at)}</time>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* ── 4. log ── */}
      <Panel title="Sent log" className="mt-8 rise rise-4">
        {log.length === 0 ? (
          <Empty>Nothing sent yet.</Empty>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="text-ash uppercase tracking-widest text-[10px]">
                  <th className="py-2 pr-4 font-medium">When</th>
                  <th className="py-2 pr-4 font-medium">Type</th>
                  <th className="py-2 pr-4 font-medium">Customer</th>
                  <th className="py-2 pr-4 font-medium">Phone</th>
                  <th className="py-2 font-medium">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-seam">
                {log.map((m) => {
                  const r = byId[m.reservation_id];
                  return (
                    <tr key={m.id}>
                      <td className="py-2.5 pr-4 whitespace-nowrap text-ash">
                        {fmtFull(m.sent_at ?? m.created_at)}
                      </td>
                      <td className="py-2.5 pr-4"><Badge type={m.message_type} /></td>
                      <td className="py-2.5 pr-4">{r?.customer_name ?? "—"}</td>
                      <td className="py-2.5 pr-4 text-ash">{m.to_phone}</td>
                      <td className="py-2.5">
                        {m.status === "sent" ? (
                          <span className="text-moss">SENT</span>
                        ) : (
                          <span className="text-rust" title={m.twilio_error ?? undefined}>
                            FAILED
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Panel>

      <footer className="mt-10 text-[11px] text-ash/50 text-center">
        Times shown in Eastern Time · Dispatcher runs every minute
      </footer>
    </main>
  );
}

/* ── small pieces ── */

function Stat({ label, value, tone }: { label: string; value: number; tone: string }) {
  return (
    <div className="bg-panel p-5">
      <p className={`font-display text-4xl font-bold ${tone}`}>{value}</p>
      <p className="text-[10px] text-ash uppercase tracking-[0.25em] mt-1">{label}</p>
    </div>
  );
}

function Panel({
  title,
  children,
  className = "",
}: {
  title: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section className={className}>
      <div className="hazard h-1.5" />
      <div className="bg-panel border border-seam border-t-0 px-5 py-4">
        <h2 className="font-display text-lg font-semibold uppercase tracking-widest text-bone mb-2">
          {title}
        </h2>
        {children}
      </div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="text-ash text-sm py-6 text-center">{children}</p>;
}

function Badge({ type }: { type: ScheduledMessage["message_type"] }) {
  const tone =
    type === "pickup_confirmation"
      ? "border-steel text-steel"
      : type === "return_3d"
      ? "border-amber text-amber"
      : "border-rust text-rust";
  return (
    <span className={`border px-1.5 py-0.5 text-[10px] tracking-wider whitespace-nowrap ${tone}`}>
      {TYPE_LABEL[type]}
    </span>
  );
}
