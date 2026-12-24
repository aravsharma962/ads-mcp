"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { shortMoney } from "@/components/today/money";
import { ago } from "@/lib/overview/ago";
import { PROBLEM_TEXT, STATE_TEXT, type OverviewRow } from "@/lib/overview/types";
import CostBar from "./CostBar";
import { useCheck } from "./useCheck";

const FILTERS = {
  all: "All clients", attention: "Needs attention", on_target: "On target", alerts: "Has open alerts", no_target: "No target set", not_connected: "Not connected",
} as const;
type Filter = keyof typeof FILTERS;

const matches = (r: OverviewRow, f: Filter): boolean =>
  f === "all" ? true
    : f === "attention" ? r.state === "over_target" || r.state === "no_results" || r.problem !== null || r.open_alerts > 0
      : f === "alerts" ? r.open_alerts > 0
        : r.state === f;

const plural = (n: number, noun: string) => `${n.toLocaleString("en-IN")} ${noun}${n === 1 ? "" : "s"}`;
/** Nothing sensible to show as numbers before the first check or without an account. */
const hasNumbers = (r: OverviewRow) => r.state !== "not_checked" && r.state !== "not_connected";

const TONE: Partial<Record<OverviewRow["state"], string>> = { over_target: "text-over-ink", no_results: "text-over-ink", on_target: "text-under-ink" };
/** The one page that moves this client forward. */
const NEXT: Partial<Record<OverviewRow["state"], { path: string; label: string }>> = {
  not_connected: { path: "/accounts", label: "Connect an ad account" }, no_target: { path: "/targets", label: "Set a target" },
};

function Status({ r }: { r: OverviewRow }) {
  const next = r.problem === "reconnect" ? { path: "/accounts", label: "Open accounts" } : NEXT[r.state];
  return (
    <>
      <span className={`block font-semibold ${TONE[r.state] ?? "text-gray-900"}`}>{STATE_TEXT[r.state]}</span>
      {r.problem && <span className="block text-sm text-over-ink">{PROBLEM_TEXT[r.problem]}{hasNumbers(r) ? " These are the last known numbers." : ""}</span>}
      {next && <Link href={`/clients/${r.id}${next.path}`} className="text-sm underline underline-offset-4">{next.label}</Link>}
    </>
  );
}

function Cost({ r }: { r: OverviewRow }) {
  if (!hasNumbers(r) || r.state === "no_spend") return null;
  const m = (n: number) => shortMoney(n, r.currency);
  const value = r.cost ?? r.spend ?? 0;
  return (
    <>
      {r.limit !== null && r.limit > 0 && <CostBar value={value} limit={r.limit} over={value > r.limit} />}
      <span className="block text-sm text-gray-700">{r.cost === null ? `No ${r.noun}s yet` : `${m(r.cost)} per ${r.noun}`}{r.limit !== null ? `, target ${m(r.limit)}` : ""}</span>
    </>
  );
}

function Alerts({ r }: { r: OverviewRow }) {
  if (r.open_alerts === 0) return <span className="text-gray-600">None</span>;
  return <Link href={`/clients/${r.id}/alerts`} className="font-semibold text-over-ink underline underline-offset-4">{plural(r.open_alerts, "alert")}</Link>;
}

function Checked({ r, now, canCheck, onDone }: { r: OverviewRow; now: number; canCheck: boolean; onDone: () => void }) {
  const { busy, message, check } = useCheck(r.id, onDone);
  return (
    <>
      <span className="block text-sm text-gray-600">{r.checked_at ? `Checked ${ago(r.checked_at, now)}` : "Never checked"}</span>
      {canCheck && <button type="button" disabled={busy} onClick={check} aria-label={`Check ${r.name} now`} className="min-h-[36px] text-sm font-semibold underline underline-offset-4 disabled:opacity-60">{busy ? "Checking..." : "Check now"}</button>}
      {message && <span role={message.ok ? "status" : "alert"} className={`block text-sm ${message.ok ? "text-gray-700" : "text-over-ink"}`}>{message.text}</span>}
    </>
  );
}

/** Every client on one screen, the ones that need a look first. On a phone each row is one block: name, status, numbers. */
export default function ClientsOverview({ rows, now, canCheck, setUp, scheduleReady }: { rows: OverviewRow[]; now: number; canCheck: boolean; setUp: boolean; scheduleReady: boolean }) {
  const router = useRouter();
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const words = q.trim().toLowerCase();
  const shown = rows.filter((r) => r.name.toLowerCase().includes(words) && matches(r, filter));
  const real = rows.filter((r) => !r.demo);
  const never = real.length > 0 && real.every((r) => r.checked_at === null && r.problem === null);
  const can = canCheck && setUp;

  return (
    <section aria-label="All clients" className="space-y-4">
      {setUp && never && (
        <p role="status" className="max-w-[70ch] bg-marker-soft p-4 text-gray-900">
          {scheduleReady ? "No client has been checked yet. The numbers fill in by themselves within an hour." : "No client has been checked yet. Checks by the clock are not set up on this platform, so nothing fills in by itself."}
          {can ? " Press \"Check now\" next to a client to see it at once." : " An owner or manager can start a check."}
        </p>
      )}
      <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
        <label className="block min-w-0 flex-1 text-sm font-semibold sm:max-w-xs">Find a client
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} className="mt-1 block min-h-[44px] w-full rounded-md border px-3 text-base font-normal" />
        </label>
        <label className="block text-sm font-semibold">Show
          <select value={filter} onChange={(e) => setFilter(e.target.value as Filter)} className="mt-1 block min-h-[44px] rounded-md border px-3 text-base font-normal">
            {Object.entries(FILTERS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
      </div>
      {shown.length === 0 ? (
        <p role="status" className="border-t py-6 text-gray-700">No client matches. Clear the search or choose &quot;All clients&quot;.</p>
      ) : (
        <table className="w-full text-left">
          <caption className="pb-2 text-left text-sm text-gray-600">Last 7 full days. The yellow line is the target.</caption>
          <thead className="sr-only md:not-sr-only md:table-header-group">
            <tr className="text-sm">
              <th scope="col" className="px-3 py-2">Client</th><th scope="col" className="px-3 py-2 text-right">Spend</th><th scope="col" className="px-3 py-2 text-right">Results</th>
              <th scope="col" className="w-[26%] px-3 py-2">Cost against target</th><th scope="col" className="px-3 py-2">Status</th><th scope="col" className="px-3 py-2">Open alerts</th><th scope="col" className="px-3 py-2">Last check</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => {
              const cell = "block px-3 md:table-cell md:py-3 md:align-top";
              const n = hasNumbers(r);
              return (
                <tr key={r.id} className="block border-t py-3 md:table-row md:py-0">
                  <th scope="row" className={`${cell} whitespace-normal text-gray-900`}>
                    <Link href={`/clients/${r.id}`} className="break-words text-[17px] font-semibold hover:underline md:text-base">{r.name}</Link>
                    {r.demo && <span className="ml-2 rounded bg-marker-soft px-2 py-0.5 text-xs">Demo data</span>}
                  </th>
                  <td className={`${cell} md:text-right ${n ? "" : "max-md:hidden"}`}><span className="text-gray-600 md:hidden">Spend </span>{n && r.spend !== null ? shortMoney(r.spend, r.currency) : <span className="text-gray-600">No data</span>}</td>
                  <td className={`${cell} md:text-right ${n ? "" : "max-md:hidden"}`}>{n && r.results !== null ? plural(r.results, r.noun) : <span className="text-gray-600">No data</span>}</td>
                  <td className={cell}><Cost r={r} /></td>
                  <td className={cell}><Status r={r} /></td>
                  <td className={`${cell} ${r.open_alerts > 0 ? "" : "max-md:hidden"}`}><Alerts r={r} /></td>
                  <td className={cell}><Checked r={r} now={now} canCheck={can} onDone={() => router.refresh()} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
