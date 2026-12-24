"use client";

import Link from "next/link";
import { useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { messageOf, send } from "@/components/reports/send";
import { NOTICES, type NoticeCode } from "@/lib/google/notices";
import type { GoogleStatus, PickableAccount } from "@/lib/google/types";
import { dashed } from "@/lib/google/words";

const PRIMARY = "min-h-[44px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90 disabled:opacity-60";
const SECOND = "min-h-[44px] rounded-md border px-4 font-semibold hover:bg-gray-50 disabled:opacity-60";

/** The Google part of a client's Accounts page. */
export default function GoogleAccounts({ clientId, currency, notice }: { clientId: string; currency: string; notice: NoticeCode | null }) {
  const base = `/api/clients/${clientId}/google`;
  const [reload, setReload] = useState(0);
  const { data, error, loading } = useApi<GoogleStatus>(base, "Could not load the Google Ads connection.", reload);
  const [list, setList] = useState<{ accounts: PickableAccount[]; incomplete: boolean } | null>(null);
  const [picked, setPicked] = useState("");
  const [find, setFind] = useState("");
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(notice === "connected" ? NOTICES.connected : null);

  async function run(what: string, work: () => Promise<void>) {
    setBusy(what); setErr(null); setSaid(null);
    try { await work(); } catch (e) { setErr(messageOf(e)); } finally { setBusy(null); }
  }
  const connect = () => run("connect", async () => {
    const { url } = await send<{ url: string }>("POST", `${base}/connect`, {}, "Could not start the connection.");
    window.location.assign(url);
  });
  const load = () => run("load", async () => {
    const res = await fetch(`${base}/accounts`);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error ?? "Could not load the Google Ads accounts.");
    setList(body); setPicked("");
  });
  const add = () => run("add", async () => {
    await send("POST", `${base}/accounts`, { customer_id: picked }, "Could not connect the account.");
    setSaid("The account is connected to this client."); setList(null); setReload((n) => n + 1);
  });
  const remove = (id: string) => run("remove", async () => {
    await send("DELETE", `${base}/accounts?customer_id=${id}`, undefined, "Could not remove the account.");
    setSaid("The account was removed from this client."); setList(null); setReload((n) => n + 1);
  });
  const disconnect = () => run("disconnect", async () => {
    const r = await send<{ ended_at_google: boolean }>("DELETE", `${base}/connect`, undefined, "Could not disconnect Google Ads.");
    setSaid(r.ended_at_google ? "Google Ads is disconnected." : "The connection is deleted here, but Google did not confirm it. In your Google Account, open Security, then third-party connections, and remove this app there too.");
    setAsking(false); setList(null); setReload((n) => n + 1);
  });

  const q = find.trim().toLowerCase();
  const shown = (list?.accounts ?? []).filter((a) => !a.linked && (!q || a.name.toLowerCase().includes(q) || a.customer_id.includes(q.replace(/-/g, "")))).slice(0, 100);

  return (
    <section aria-label="Google Ads" className="max-w-2xl">
      <h2 className="text-xl font-bold">Google Ads</h2>
      <p className="mt-1 text-gray-700">Read only. This app shows Google Ads results and never creates, pauses or changes anything there.</p>
      {notice && notice !== "connected" && !said && !busy && <p role="alert" className="mt-4 rounded-md bg-over-soft p-4 text-over-ink">{NOTICES[notice]}</p>}
      {said && <p role="status" className="mt-4 bg-marker-soft p-4">{said}</p>}
      {err && <p role="alert" className="mt-4 rounded-md bg-over-soft p-4 text-over-ink">{err}</p>}
      {error && <p role="alert" className="mt-4 rounded-md bg-over-soft p-4 text-over-ink">{error}</p>}
      {loading && !data && <p role="status" className="mt-4 text-gray-600">Loading the Google Ads connection...</p>}
      {data && !data.set_up && <p className="mt-4 bg-marker-soft p-4">This part is not set up yet. Ask the platform admin to run the database update 022_google_ads.sql, then reload this page.</p>}
      {data?.set_up && !data.connected && (
        data.configured === false ? <p className="mt-4 bg-marker-soft p-4">Google Ads is not switched on for this platform yet. The platform admin has to add the Google client ID and secret first.</p>
          : data.can_manage ? (
            <div className="mt-4">
              <p className="text-gray-700">Sign in with the Google login you use for Google Ads. One login serves all your clients, so a manager account works best.</p>
              <button type="button" onClick={connect} disabled={busy !== null} className={`mt-4 ${PRIMARY}`}>{busy === "connect" ? "Opening Google..." : "Connect Google Ads"}</button>
            </div>
          ) : <p className="mt-4 text-gray-700">Not connected yet. Only the agency owner can connect Google Ads.</p>
      )}
      {data?.set_up && data.connected && (
        <>
          {data.accounts.length === 0 ? <p className="mt-4 text-gray-700">Google is connected, but this client has no Google Ads account yet.{data.can_manage ? "" : " Ask the agency owner to choose one."}</p> : (
            <>
              <ul className="mt-4 border-t">
                {data.accounts.map((a) => (
                  <li key={a.customer_id} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b py-2.5">
                    <span className="min-w-0"><span className="block break-words font-semibold">{a.name ?? dashed(a.customer_id)}</span><span className="block text-sm text-gray-600">{dashed(a.customer_id)}</span></span>
                    {data.can_manage && <button type="button" disabled={busy !== null} onClick={() => remove(a.customer_id)} aria-label={`Remove ${a.name ?? dashed(a.customer_id)}`} className="min-h-[44px] rounded-md border px-3 hover:bg-gray-50 disabled:opacity-60">Remove</button>}
                  </li>
                ))}
              </ul>
              <Link href={`/clients/${clientId}/google`} className="mt-3 inline-block font-semibold underline underline-offset-4">See Google Ads results</Link>
            </>
          )}
          {data.can_manage && !list && (
            <div className="mt-5"><button type="button" onClick={load} disabled={busy !== null} className={data.accounts.length === 0 ? PRIMARY : SECOND}>{busy === "load" ? "Loading accounts..." : data.accounts.length === 0 ? "Choose an account" : "Add another account"}</button></div>
          )}
          {data.can_manage && list && (
            <div className="mt-5 bg-gray-100 p-4">
              {list.incomplete && <p className="mb-3 text-gray-700">Some accounts could not be read, so this list may not be complete.</p>}
              {list.accounts.length > 8 && (
                <label className="mb-3 block font-semibold">Find by name or number
                  <input type="search" value={find} onChange={(e) => setFind(e.target.value)} className="mt-1 block min-h-[44px] w-full rounded-md border px-3 font-normal" />
                </label>
              )}
              {shown.length === 0 ? <p>{q ? "No account matches." : "This login has no other Google Ads account. Connect a login that can open the client's account."}</p> : (
                <fieldset>
                  <legend className="font-semibold">Which account belongs to this client?</legend>
                  <div className="mt-2 max-h-80 overflow-y-auto">
                    {shown.map((a) => (
                      <label key={a.customer_id} className="flex min-h-[44px] items-start gap-3 border-t border-gray-300 py-2.5">
                        <input type="radio" name="google-account" value={a.customer_id} checked={picked === a.customer_id} disabled={!a.currency_ok} onChange={() => setPicked(a.customer_id)} className="mt-1 h-5 w-5 shrink-0" />
                        <span className="min-w-0">
                          <span className="block break-words font-semibold">{a.name}</span>
                          <span className="block text-sm text-gray-600">{dashed(a.customer_id)}{a.test ? ", test account" : ""}{a.currency_ok ? "" : `. It uses ${a.currency || "another currency"}, but this client uses ${currency}`}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              )}
              <div className="mt-4 flex flex-wrap gap-3">
                {shown.length > 0 && <button type="button" onClick={add} disabled={!picked || busy !== null} className={PRIMARY}>{busy === "add" ? "Connecting..." : "Connect this account"}</button>}
                <button type="button" onClick={() => setList(null)} disabled={busy !== null} className="min-h-[44px] px-1 underline underline-offset-4">Close</button>
              </div>
            </div>
          )}
          {data.can_manage && (
            <div className="mt-8 border-t pt-4">
              {!asking ? (
                <div className="flex flex-wrap gap-x-6 gap-y-1">
                  <button type="button" onClick={connect} disabled={busy !== null} className="min-h-[44px] underline underline-offset-4">Sign in to Google again</button>
                  <button type="button" onClick={() => { setAsking(true); setErr(null); }} disabled={busy !== null} className="min-h-[44px] underline underline-offset-4">Disconnect Google Ads</button>
                </div>
              ) : (
                <div>
                  <p>This disconnects Google Ads for every client of your agency. Nothing changes in Google Ads itself.</p>
                  <div className="mt-3 flex flex-wrap gap-3">
                    <button type="button" onClick={disconnect} disabled={busy !== null} className={`${SECOND} text-over-ink`}>{busy === "disconnect" ? "Disconnecting..." : "Disconnect for all clients"}</button>
                    <button type="button" onClick={() => setAsking(false)} disabled={busy !== null} className="min-h-[44px] px-1 underline underline-offset-4">Keep it</button>
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
