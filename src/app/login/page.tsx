"use client";

import { useState } from "react";
import { supabaseBrowser } from "@/lib/supabase/client";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [errMsg, setErrMsg] = useState("");

  async function sendLink(e: React.FormEvent) {
    e.preventDefault();
    setState("sending");
    const supabase = supabaseBrowser();
    const { error } = await supabase.auth.signInWithOtp({
      email: email.trim(),
      options: { emailRedirectTo: `${window.location.origin}/auth/callback` },
    });
    if (error) {
      setErrMsg(error.message);
      setState("error");
    } else {
      setState("sent");
    }
  }

  return (
    <main className="min-h-screen flex items-center justify-center p-6">
      <div className="w-full max-w-sm rise">
        <div className="hazard h-2 mb-0" />
        <div className="bg-panel border border-seam border-t-0 p-8">
          <p className="font-display text-amber text-sm tracking-[0.3em] uppercase mb-1">
            Dimos Hauling &amp; Rentals
          </p>
          <h1 className="font-display text-4xl font-bold uppercase tracking-tight mb-6">
            SMS Console
          </h1>

          {state === "sent" ? (
            <p className="text-ash text-sm leading-relaxed">
              Check your inbox — a sign-in link is on its way to{" "}
              <span className="text-bone">{email}</span>.
            </p>
          ) : (
            <form onSubmit={sendLink} className="space-y-4">
              <label className="block">
                <span className="block text-xs text-ash uppercase tracking-widest mb-2">
                  Owner email
                </span>
                <input
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="owner@example.com"
                  className="w-full bg-ink border border-seam px-3 py-2.5 text-sm text-bone placeholder:text-ash/50 focus:outline-none focus:border-amber transition-colors"
                />
              </label>
              <button
                type="submit"
                disabled={state === "sending"}
                className="w-full bg-amber text-ink font-display font-bold uppercase tracking-widest py-3 hover:bg-amber-dim transition-colors disabled:opacity-50"
              >
                {state === "sending" ? "Sending…" : "Send sign-in link"}
              </button>
              {state === "error" && (
                <p className="text-rust text-xs">{errMsg}</p>
              )}
            </form>
          )}
        </div>
        <p className="text-ash/60 text-[11px] mt-4 text-center">
          Access limited to authorized operators.
        </p>
      </div>
    </main>
  );
}
