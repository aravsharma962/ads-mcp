"use client";

import { useEffect, useState } from "react";
import CopyButton from "@/components/actions/CopyButton";
import { useApi } from "@/components/actions/useApi";
import { messageOf, send } from "./send";

type Data = { set_up: boolean; message?: string; configured: boolean; url: string; enabled: boolean; secret_version: number; secret: string | null };

/** Owner only. Sends each new daily summary to another tool, such as ENTYLO or PerfChat. */
export default function WebhookForm() {
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<Data>("/api/branding/webhook", "Could not load this part.", reload);
  const [url, setUrl] = useState("");
  const [show, setShow] = useState(false);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  useEffect(() => { if (data) setUrl(data.url ?? ""); }, [data]);

  async function save(body: { url?: string; enabled?: boolean; rotate?: true }, done: string) {
    setBusy(true); setErr(null); setOk(null);
    try { await send("PUT", "/api/branding/webhook", body); setOk(done); setAsking(false); setShow(false); setReload((n) => n + 1); }
    catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  }
  const button = "min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60";

  return (
    <section aria-label="Send daily summaries to another tool">
      <h2 className="text-xl font-bold tracking-tight">Send daily summaries to another tool</h2>
      <p className="mt-1 text-gray-700">For example ENTYLO or PerfChat, which can pass them on in WhatsApp. This covers all your clients that have the morning summary on.</p>
      {loading && !data && <p role="status" className="mt-4 text-gray-600">Loading...</p>}
      {error && <p role="alert" className="mt-4 rounded-md bg-over-soft p-3 text-over-ink">{error}</p>}
      {data?.set_up === false && <p role="status" className="mt-4 bg-marker-soft p-4">{data.message}</p>}
      {data?.set_up && !data.configured && <p role="status" className="mt-4 bg-marker-soft p-4">This is switched off on the platform. The platform admin has to set REPORT_WEBHOOK_MASTER_KEY first.</p>}
      {data?.set_up && data.configured && (
        <div className="mt-5 space-y-5">
          <p>Now: <span className="font-semibold">{data.enabled ? "On" : "Off"}</span></p>
          <label className="block font-semibold">Address (https)
            <input type="url" inputMode="url" value={url} onChange={(e) => setUrl(e.target.value)} className="mt-1 block w-full rounded-md border px-3 py-2.5 font-normal" />
          </label>
          <div className="flex flex-wrap gap-3">
            <button type="button" disabled={busy || !url.trim()} onClick={() => save({ url: url.trim(), enabled: true }, "Saved and turned on.")} className={button}>{data.enabled ? "Save address" : "Save and turn on"}</button>
            {data.enabled && <button type="button" disabled={busy} onClick={() => save({ enabled: false }, "Turned off.")} className={button}>Turn off</button>}
          </div>
          {err && <p role="alert" className="rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
          {ok && <p role="status">{ok}</p>}
          {data.secret && (
            <div>
              <h3 className="font-semibold">Signing secret</h3>
              <p className="break-words text-gray-700">The other tool uses it to check that a message really comes from here. Each message has the headers <code>x-report-timestamp</code> and <code>x-report-signature</code>. The signature is <code>sha256=</code> and the hex HMAC-SHA256 of <code>{"{timestamp}.{raw body}"}</code>, made with this secret.</p>
              {show && <p className="mt-2 break-all"><code>{data.secret}</code></p>}
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <button type="button" onClick={() => setShow((v) => !v)} className={button}>{show ? "Hide secret" : "Show secret"}</button>
                {show && <CopyButton text={data.secret} label="Copy secret" className="min-h-[44px]" />}
                {!asking ? <button type="button" disabled={busy} onClick={() => setAsking(true)} className="underline underline-offset-4">Make a new secret</button> : (
                  <span className="flex flex-wrap items-center gap-3">
                    <span>The old one stops working at once.</span>
                    <button type="button" disabled={busy} onClick={() => save({ rotate: true }, "New secret made. Put it in the other tool.")} className={button}>Make it now</button>
                    <button type="button" disabled={busy} onClick={() => setAsking(false)} className="underline underline-offset-4">Cancel</button>
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
