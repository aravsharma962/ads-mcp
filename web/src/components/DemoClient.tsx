"use client";

import { useState } from "react";

/** Owner only (the page decides). Adds or removes the agency's one demo client. */
export default function DemoClient({ demoId }: { demoId: string | null }) {
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(method: "POST" | "DELETE") {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/demo", { method });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Something went wrong. Try again.");
      window.location.href = method === "POST" ? `/clients/${data.id}` : "/clients";
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong. Try again.");
      setBusy(false);
    }
  }

  return (
    <section aria-label="Demo client" className="space-y-3 border-t pt-6">
      <h2 className="font-semibold">Try it without a Meta account</h2>
      <p className="max-w-[62ch] text-sm text-gray-700">
        {demoId
          ? "Your demo client has made-up numbers for a dental clinic. You can approve and execute changes on it, and nothing is ever sent to Meta."
          : "Add a demo client with made-up numbers for a dental clinic. You can approve and execute changes on it, and nothing is ever sent to Meta."}
      </p>
      {!demoId && <button type="button" disabled={busy} onClick={() => send("POST")} className="rounded border px-4 py-2 disabled:opacity-50">{busy ? "Adding..." : "Add a demo client"}</button>}
      {demoId && !asking && <button type="button" onClick={() => setAsking(true)} className="rounded border px-4 py-2">Remove demo client</button>}
      {demoId && asking && (
        <div className="space-y-2">
          <p className="text-sm">This deletes the demo client and everything saved under it. Your other clients are not touched.</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} onClick={() => send("DELETE")} className="rounded border border-red-300 px-4 py-2 text-rose-800 disabled:opacity-50">{busy ? "Removing..." : "Yes, remove it"}</button>
            <button type="button" disabled={busy} onClick={() => setAsking(false)} className="rounded border px-4 py-2 disabled:opacity-50">Keep it</button>
          </div>
        </div>
      )}
      {error && <p role="alert" className="rounded-md bg-over-soft p-3 text-sm text-over-ink">{error}</p>}
    </section>
  );
}
