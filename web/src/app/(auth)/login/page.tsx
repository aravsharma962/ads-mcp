"use client";

import { useState } from "react";
import { createClient } from "@/lib/supabase/browser";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const { error } = await createClient().auth.signInWithPassword({ email, password });
    if (error) {
      setError("Sign in failed. Check your email and password.");
      setBusy(false);
      return;
    }
    window.location.href = "/clients";
  }

  return (
    <main className="mx-auto mt-20 max-w-sm px-4">
      <div className="mb-5 flex items-center gap-2 font-semibold tracking-tight">
        <span aria-hidden className="grid h-7 w-7 place-items-center rounded bg-black text-sm text-white shadow-[inset_0_-3px_0_var(--color-brass-500)]">A</span>
        Ads Platform
      </div>
      <div className="rounded-lg border bg-white p-6">
      <h1 className="mb-1 text-xl font-semibold">Sign in</h1>
      <p className="mb-4 text-sm text-gray-600">Use the email your agency owner invited.</p>
      <form onSubmit={onSubmit} className="space-y-3">
        <label className="block text-sm">
          Email
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)}
            className="mt-1 w-full rounded-md border px-3 py-2" autoComplete="email" />
        </label>
        <label className="block text-sm">
          Password
          <input type="password" required value={password} onChange={(e) => setPassword(e.target.value)}
            className="mt-1 w-full rounded-md border px-3 py-2" autoComplete="current-password" />
        </label>
        {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
        <button disabled={busy} className="w-full rounded-md bg-black px-3 py-2 font-medium text-white hover:opacity-90 disabled:opacity-50">
          {busy ? "Signing in..." : "Sign in"}
        </button>
      </form>
      <p className="mt-4 text-xs text-gray-500">Access is by invitation only. Ask your agency owner for an invite.</p>
      </div>
    </main>
  );
}
