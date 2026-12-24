"use client";

import Link from "next/link";
import { useState } from "react";
import CopyButton from "@/components/actions/CopyButton";
import { useApi } from "@/components/actions/useApi";
import { messageOf, send } from "@/components/reports/send";
import type { AlertSettingsResponse } from "@/lib/alerts/types";

const BUTTON = "min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60";
const FIELD = "mt-1 block min-h-[44px] rounded-md border px-3 text-base font-normal";
const HOURS = Array.from({ length: 24 }, (_, h) => h);
const clock = (h: number) => `${String(h).padStart(2, "0")}:00`;
const LAST: Record<string, string> = { sent: "The last message was sent.", pending: "A message is waiting to be sent.", sending: "A message is being sent." };

/** Owner only. Where alerts go, when and in which language. */
export default function AlertSettingsForm() {
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<AlertSettingsResponse>("/api/alerts/settings", "Could not load the alert settings.", reload);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);
  const [link, setLink] = useState<{ code: string; bot: string } | null>(null);

  async function run(work: () => Promise<unknown>, done: string | null) {
    setBusy(true); setErr(null); setOk(null);
    try { await work(); setOk(done); setReload((n) => n + 1); } catch (e) { setErr(messageOf(e)); } finally { setBusy(false); }
  }
  const save = (patch: object) => run(() => send("PUT", "/api/alerts/settings", patch), "Saved.");
  if (loading && !data) return <p role="status" className="text-gray-600">Loading the settings...</p>;
  if (error && !data) return <p role="alert" className="rounded-md bg-over-soft p-4 text-over-ink">{error}</p>;
  if (!data) return null;
  if (!data.set_up) return <p role="status" className="bg-marker-soft p-4">{data.message}</p>;
  const t = data.telegram, w = data.webhook;

  return (
    <div className="space-y-12">
      {!data.schedule_ready && <p role="status" className="bg-marker-soft p-4">Clients are not checked by the clock on this platform yet. Messages go out only after someone presses &quot;Check now&quot;.</p>}
      {err && <p role="alert" className="rounded-md bg-over-soft p-3 text-over-ink">{err}</p>}
      {ok && <p role="status">{ok}</p>}

      <section aria-label="Telegram">
        <h2 className="text-xl font-bold tracking-tight">Telegram</h2>
        <p className="mt-1 text-gray-700">New alerts of all your clients come to one Telegram chat, many in one message. It can be your own chat or a group of your team.</p>
        {!t.available ? <p className="mt-4 bg-marker-soft p-4">Telegram is not switched on for this platform yet. The platform admin has to set TELEGRAM_BOT_TOKEN first.</p> : (
          <div className="mt-4 space-y-4">
            <p>Now: <span className="font-semibold">{!t.linked ? "Not connected" : t.on ? "On" : "Connected, switched off"}</span></p>
            {t.last && <p className="text-gray-700">{t.last.status === "failed" ? "The last message could not be sent. If you blocked the bot or left the group, connect again." : LAST[t.last.status]}</p>}
            {link ? (
              <div className="space-y-4 bg-gray-100 p-4">
                <ol className="list-decimal space-y-2 pl-5">
                  <li><a href={`https://t.me/${encodeURIComponent(link.bot)}?start=${encodeURIComponent(link.code)}`} target="_blank" rel="noopener noreferrer" className="font-semibold underline underline-offset-4">Open the bot in Telegram</a> and press Start. For a group, add @{link.bot} to it and send <code className="break-all">/start@{link.bot} {link.code}</code> there.</li>
                  <li>Come back here and press the button below.</li>
                </ol>
                <p className="flex flex-wrap items-center gap-3">Code: <code className="break-all">{link.code}</code> <CopyButton text={link.code} label="Copy code" className="min-h-[40px]" /></p>
                <p className="text-sm text-gray-700">The code works once, for 15 minutes. We store only the number of the chat, not your name or phone number.</p>
                <div className="flex flex-wrap gap-3">
                  <button type="button" disabled={busy} onClick={() => run(async () => { await send("PUT", "/api/alerts/telegram"); setLink(null); }, "Telegram is connected.")} className="min-h-[44px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90 disabled:opacity-60">{busy ? "Looking..." : "I have sent it"}</button>
                  <button type="button" disabled={busy} onClick={() => setLink(null)} className="min-h-[44px] px-3 underline underline-offset-4">Cancel</button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-3">
                <button type="button" disabled={busy} onClick={() => run(async () => setLink(await send("POST", "/api/alerts/telegram")), null)} className={t.linked ? BUTTON : "min-h-[44px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90 disabled:opacity-60"}>{t.linked ? "Connect another chat" : "Connect Telegram"}</button>
                {t.linked && <button type="button" disabled={busy} onClick={() => save({ telegram_on: !t.on })} className={BUTTON}>{t.on ? "Switch off" : "Switch on"}</button>}
                {t.linked && <button type="button" disabled={busy} onClick={() => run(() => send("DELETE", "/api/alerts/telegram"), "Telegram is disconnected.")} className={BUTTON}>Disconnect</button>}
              </div>
            )}
          </div>
        )}
      </section>

      <section aria-label="Your other tool">
        <h2 className="text-xl font-bold tracking-tight">Your other tool</h2>
        <p className="mt-1 text-gray-700">For example ENTYLO or PerfChat, which can pass alerts on in WhatsApp. It uses the same address as your daily summaries.</p>
        {w.last && <p className="mt-3 text-gray-700">{w.last.status === "failed" ? "The last message could not be sent. Check the address." : LAST[w.last.status]}</p>}
        {w.available || w.on ? (
          <label className="mt-4 flex min-h-[44px] items-center gap-3 font-semibold">
            <input type="checkbox" checked={w.on} disabled={busy} onChange={(e) => save({ webhook_on: e.target.checked })} className="h-5 w-5 accent-[var(--color-black)]" />Send alerts there too
          </label>
        ) : null}
        {!w.available && <p className="mt-3 text-gray-700">That connection is off. <Link href="/settings/branding" className="font-semibold underline underline-offset-4">Set it up under Report branding</Link></p>}
      </section>

      <section aria-label="Quiet hours and language">
        <h2 className="text-xl font-bold tracking-tight">Quiet hours and language</h2>
        <p className="mt-1 text-gray-700">Nothing is sent during quiet hours, in each client&apos;s own time zone. What came up is sent afterwards in one message, if it is still the case.</p>
        <div className="mt-4 flex flex-wrap items-end gap-4">
          <label className="text-sm font-semibold">Quiet from
            <select value={data.quiet_from} disabled={busy} onChange={(e) => save({ quiet_from: Number(e.target.value) })} className={FIELD}>{HOURS.map((h) => <option key={h} value={h}>{clock(h)}</option>)}</select>
          </label>
          <label className="text-sm font-semibold">until
            <select value={data.quiet_to} disabled={busy} onChange={(e) => save({ quiet_to: Number(e.target.value) })} className={FIELD}>{HOURS.map((h) => <option key={h} value={h}>{clock(h)}</option>)}</select>
          </label>
          <label className="text-sm font-semibold">Language
            <select value={data.language} disabled={busy} onChange={(e) => save({ language: e.target.value })} className={FIELD}><option value="hinglish">Hinglish</option><option value="english">English</option></select>
          </label>
        </div>
        {data.quiet_from === data.quiet_to && <p className="mt-3 text-gray-700">Both times are the same, so there are no quiet hours.</p>}
      </section>
    </div>
  );
}
