"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import CopyButton from "../actions/CopyButton";
import { EXAMPLE_BODY, SIGNING_CODE } from "./entylo-example";
import type { RevenueSettings, RevenueSettingsResponse } from "@/lib/revenue/types";

/** Owner only. Shows how to connect ENTYLO. The signing secret is hidden until the owner asks to see it. */
export default function SetupPanel({ clientId }: { clientId: string }) {
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<RevenueSettingsResponse>(`/api/clients/${clientId}/revenue/settings`, "Could not load the ENTYLO setup.", reload);
  const [show, setShow] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save(body: { enabled?: boolean; rotate?: true }) {
    setBusy(true); setErr(null);
    try {
      const res = await fetch(`/api/clients/${clientId}/revenue/settings`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const out = (await res.json().catch(() => ({}))) as Partial<RevenueSettings> & { error?: string };
      if (!res.ok) throw new Error(out.error ?? "Could not save.");
      setShow(false); setConfirmRotate(false);
      setReload((n) => n + 1);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="ENTYLO setup" className="space-y-3 rounded border p-3">
      <h2 className="font-medium">Connect ENTYLO</h2>
      {loading && !data && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>}
      {err && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{err}</p>}
      {data && (
        <>
          {!data.configured && (
            <p role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">
              The platform has not set the ENTYLO signing key yet (ENTYLO_WEBHOOK_MASTER_KEY), so no secret can be created. Ask the platform admin.
            </p>
          )}
          <div className="flex items-center gap-3 text-sm">
            <span>Status: <b>{data.enabled ? "On" : "Off"}</b></span>
            <button type="button" disabled={busy || !data.configured} onClick={() => save({ enabled: !data.enabled })} className="rounded border px-3 py-1 disabled:opacity-50">
              {data.enabled ? "Turn off" : "Turn on"}
            </button>
          </div>
          <div className="space-y-1 text-sm">
            <div className="text-gray-600">Endpoint (POST)</div>
            <div className="flex flex-wrap items-center gap-2"><code className="break-all rounded bg-gray-100 px-2 py-1">{data.webhook_url}</code><CopyButton text={data.webhook_url} label="Copy endpoint" /></div>
          </div>
          <div className="space-y-1 text-sm">
            <div className="text-gray-600">Signing secret (version {data.secret_version})</div>
            {data.secret ? (
              <div className="flex flex-wrap items-center gap-2">
                {show ? <code className="break-all rounded bg-gray-100 px-2 py-1">{data.secret}</code> : <code className="rounded bg-gray-100 px-2 py-1">••••••••••••••••</code>}
                <button type="button" onClick={() => setShow((s) => !s)} className="rounded border px-3 py-1">{show ? "Hide secret" : "Show secret"}</button>
                {show && <CopyButton text={data.secret} label="Copy secret" />}
              </div>
            ) : <p className="text-gray-600">Not available.</p>}
          </div>
          <div className="space-y-1 text-sm text-gray-700">
            <p>Send each event as JSON with these headers:</p>
            <ul className="list-disc pl-5">
              <li><code>x-entylo-client</code>: <code>{clientId}</code></li>
              <li><code>x-entylo-timestamp</code>: the current Unix time in seconds (must be within 5 minutes)</li>
              <li><code>x-entylo-signature</code>: <code>sha256=</code> + hex HMAC-SHA256 of <code>{"{timestamp}.{raw body}"}</code> using the secret above</li>
            </ul>
            <p>Body fields: <code>dedup_key</code>, <code>lead_ref</code>, <code>campaign_id</code>, <code>adset_id</code>, <code>ad_id</code>, <code>event_name</code> (lead, qualified, appointment, sale), <code>event_time</code>, <code>revenue</code>, <code>currency</code>, <code>consent</code>, <code>meta_lead_id</code>.</p>
          </div>
          <details className="text-sm text-gray-700">
            <summary className="cursor-pointer font-medium">Show a full example for the ENTYLO developer</summary>
            <div className="mt-2 space-y-3">
              <p>Example body for a lead who was marked qualified:</p>
              <pre className="overflow-x-auto rounded bg-gray-100 p-3 text-xs">{EXAMPLE_BODY}</pre>
              <CopyButton text={EXAMPLE_BODY} label="Copy example" />
              <ul className="list-disc space-y-1 pl-5">
                <li><code>dedup_key</code>: your own id for this one event. Send the same one if you try again.</li>
                <li><code>lead_ref</code>: your own id for the person, the same on every event about them. Never a phone number, email or name.</li>
                <li><code>meta_lead_id</code>: only for leads from a Meta instant form. It is the 15 to 17 digit <code>leadgen_id</code> Meta gives with the lead. Send it as text, in quotes, on every event about that lead.</li>
                <li><code>consent</code>: <code>true</code> only if the person agreed. Send the same event with <code>false</code> when they change their mind.</li>
              </ul>
              <p>How to sign it:</p>
              <ol className="list-decimal space-y-1 pl-5">
                <li>Turn the event into JSON text once, and keep that exact text.</li>
                <li>Take the current Unix time in seconds.</li>
                <li>Join them with a dot: time, dot, JSON text.</li>
                <li>Make an HMAC-SHA256 of that using the signing secret, written as lowercase hex.</li>
                <li>Send the same JSON text as the body, with the three headers above.</li>
              </ol>
              <pre className="overflow-x-auto rounded bg-gray-100 p-3 text-xs">{SIGNING_CODE}</pre>
              <CopyButton text={SIGNING_CODE} label="Copy code" />
              <p>Answers: 201 saved, 200 already had it, 202 no consent so not saved, 401 wrong signature or old time, 409 the same event with different details, 422 a field is wrong, 429 slow down. Try again later only after 429 or 500.</p>
            </div>
          </details>
          {!confirmRotate ? (
            <button type="button" disabled={busy || !data.configured} onClick={() => setConfirmRotate(true)} className="rounded border px-3 py-1 text-sm disabled:opacity-50">Rotate secret</button>
          ) : (
            <div role="alertdialog" aria-label="Confirm rotate" className="space-y-2 rounded bg-amber-50 p-3 text-sm text-amber-900">
              <p>The current secret stops working immediately. ENTYLO must be updated with the new one or its events will be refused.</p>
              <div className="flex gap-2">
                <button type="button" disabled={busy} onClick={() => save({ rotate: true })} className="rounded bg-black px-3 py-1 text-white disabled:opacity-50">{busy ? "Rotating..." : "Rotate now"}</button>
                <button type="button" disabled={busy} onClick={() => setConfirmRotate(false)} className="rounded border px-3 py-1">Cancel</button>
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
