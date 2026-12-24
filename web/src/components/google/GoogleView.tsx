"use client";

import Link from "next/link";
import { useState } from "react";
import DateRange, { presetRange } from "@/components/DateRange";
import CopyButton from "@/components/actions/CopyButton";
import { useApi } from "@/components/actions/useApi";
import { shortMoney } from "@/components/today/money";
import { negativeKeywords } from "@/lib/google/build";
import type { GoogleResults, Side } from "@/lib/google/types";
import { count, statusName, typeName } from "@/lib/google/words";

/** Same scale as Today: the target sits at 40%, the scale ends at 2.5 times the target. */
const SCALE = 2.5;
const LINE = `${100 / SCALE}%`;
const many = (n: number, noun: string) => (n === 0 ? `no ${noun}s` : `${count(n)} ${noun}${n === 1 ? "" : "s"}`);

function headline(d: GoogleResults, m: (n: number) => string): string {
  if (d.google.spend === 0) return "No money was spent on Google Ads in these days.";
  if (d.google.cost === null) return `${m(d.google.spend)} spent on Google, no conversions yet.`;
  return `${m(d.google.cost)} per conversion on Google.${d.limit === null ? "" : ` ${d.roas_target !== null ? "Your target allows" : "You wanted"} ${m(d.limit)}.`}`;
}

function SideBySide({ d, m }: { d: GoogleResults; m: (n: number) => string }) {
  const meta = d.meta;
  if (!meta) return d.meta_failed ? <p className="mt-10 text-gray-600">The Meta numbers for these days could not be loaded, so they are not shown here.</p> : null;
  const cost = (s: Side) => (s.cost === null ? "None" : m(s.cost));
  const rows = [["Spend", m(d.google.spend), m(meta.spend)], ["Results", many(d.google.results, "conversion"), many(meta.results, d.result_label)], ["Cost per result", cost(d.google), cost(meta)]];
  return (
    <section aria-label="Google next to Meta" className="mt-12 max-w-2xl">
      <h3 className="text-lg font-semibold">Google next to Meta</h3>
      <table className="mt-2 w-full text-left">
        <thead><tr><th scope="col" className="py-2 pr-2"><span className="sr-only">Number</span></th><th scope="col" className="py-2 pr-2">Google</th><th scope="col" className="py-2">Meta</th></tr></thead>
        <tbody>{rows.map(([k, g, f]) => <tr key={k} className="border-b"><th scope="row" className="py-2.5 pr-2 !text-gray-900">{k}</th><td className="py-2.5 pr-2 font-semibold">{g}</td><td className="py-2.5 font-semibold">{f}</td></tr>)}</tbody>
      </table>
      <p className="mt-2 text-sm text-gray-600">There is no total on purpose. Meta and Google may both count the same person, so adding them would show too many results.</p>
    </section>
  );
}

function Wasted({ clientId, d, m }: { clientId: string; d: GoogleResults; m: (n: number) => string }) {
  const list = d.wasted;
  const words = negativeKeywords((list ?? []).map((w) => w.term));
  return (
    <section aria-label="Searches that cost money without a result" className="mt-12 max-w-3xl">
      <h3 className="text-lg font-semibold">Searches that cost money without a result</h3>
      {list === null ? (
        <p className="mt-2 max-w-[58ch] bg-marker-soft p-4">Set a target first. Then this list shows every search that cost more than one result may cost. <Link href={`/clients/${clientId}/targets`} className="font-semibold underline underline-offset-4">Set a target</Link></p>
      ) : list.length === 0 ? (
        <p className="mt-2 text-gray-700">None in these days. No search cost more than {m(d.limit ?? 0)} without a conversion.</p>
      ) : (
        <>
          <p className="mt-1 text-gray-700">Each one cost more than {m(d.limit ?? 0)} and brought no conversion. Together: {m(d.wasted_total)}. Recent clicks can still turn into results, so look before you block.</p>
          <table className="mt-3 w-full text-left">
            <thead><tr><th scope="col" className="py-2 pr-3">Search</th><th scope="col" className="hidden py-2 pr-3 text-right sm:table-cell">Clicks</th><th scope="col" className="py-2 text-right">Spent</th></tr></thead>
            <tbody>
              {list.map((w) => (
                <tr key={w.term} className="border-b">
                  <td className="py-2.5 pr-3"><span className="block break-words font-semibold [overflow-wrap:anywhere]">{w.term}</span><span className="block text-sm text-gray-600">{w.campaigns.join(", ")}</span></td>
                  <td className="hidden py-2.5 pr-3 text-right sm:table-cell">{count(w.clicks)}</td>
                  <td className="py-2.5 text-right font-semibold text-over-ink">{m(w.spend)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-4 bg-gray-100 p-4">
            <p className="max-w-[58ch]">To block these searches, copy the list and paste it under Negative keywords in Google Ads. Delete any line that fits the business. This app does not change Google Ads.</p>
            {words.text && <CopyButton text={words.text} label="Copy as negative keywords" className="mt-3 min-h-[44px] !rounded-md bg-white !px-4 !text-base font-semibold" />}
            {words.left_out > 0 && <p className="mt-2 text-sm text-gray-700">{words.left_out === 1 ? "One search is" : `${words.left_out} searches are`} too long for a negative keyword and not in the copied list.</p>}
          </div>
        </>
      )}
      <p className="mt-3 text-sm text-gray-600">Searches from Performance Max campaigns are not in this list, and Google hides searches that very few people made.</p>
    </section>
  );
}

function Results({ clientId, d }: { clientId: string; d: GoogleResults }) {
  const m = (n: number) => shortMoney(n, d.currency);
  const max = Math.max(...d.campaigns.map((c) => c.cost ?? 0), 1);
  const width = (spend: number, cost: number | null) => {
    const value = cost ?? (d.limit !== null ? spend : max), full = d.limit !== null ? d.limit * SCALE : max;
    return `${Math.min(100, Math.max(1, (value / full) * 100))}%`;
  };
  const over = (spend: number, cost: number | null) => d.limit !== null && (cost ?? spend) > d.limit;
  return (
    <>
      <h2 className="mt-6 text-balance text-3xl font-bold leading-[1.1] tracking-tight sm:text-[42px]">{headline(d, m)}</h2>
      {d.google.spend > 0 && <p className="mt-2 max-w-[58ch] text-[17px] text-gray-700">{m(d.google.spend)} spent, {many(d.google.clicks, "click")}, {many(d.google.results, "conversion")}.</p>}
      {d.limit === null && d.google.spend > 0 && (
        <p className="mt-5 max-w-[58ch] bg-marker-soft p-4">
          {d.roas_target !== null ? "Google has no sales with a value for these days, so campaigns cannot be compared with your ROAS target. " : `Set the most you want to pay per ${d.result_label}, and every campaign is judged against it. `}
          <Link href={`/clients/${clientId}/targets`} className="font-semibold underline underline-offset-4">Set a target</Link>
        </p>
      )}
      {d.cut_off && <p className="mt-5 max-w-[58ch] bg-marker-soft p-4">This account has more rows than this page reads. The largest ones are included, small ones may be missing. Choose fewer days for a complete list.</p>}
      {d.campaigns.length > 0 && (
        <section aria-label="Campaigns" className="mt-8">
          <div className="ad-row px-3">
            <h3 className="pb-1.5 text-lg font-semibold">Campaigns</h3>
            {d.limit !== null && (
              <span aria-hidden className="relative hidden h-6 text-[13px] text-gray-600 sm:block">
                <span className="absolute left-0">{m(0)}</span>
                <span className="absolute -translate-x-1/2 whitespace-nowrap bg-marker px-2 py-0.5 font-semibold text-rail" style={{ left: LINE }}>Target {m(d.limit)}</span>
                <span className="absolute right-0 whitespace-nowrap">{m(d.limit * SCALE)}</span>
              </span>
            )}
          </div>
          <ul>
            {d.campaigns.map((c) => {
              const bad = over(c.spend, c.cost);
              return (
                <li key={c.id} className="ad-row items-center border-t px-3">
                  <span className="min-w-0 py-2.5">
                    <span className="block break-words font-semibold">{c.name}</span>
                    <span className="block text-[13.5px] text-gray-600">{m(c.spend)} spent, {many(c.conversions, "conversion")}</span>
                    <span className="block text-[13.5px] text-gray-600">{[typeName(c.type), statusName(c.status)].filter(Boolean).join(", ")}</span>
                  </span>
                  <span aria-hidden className="ad-lane relative block h-9 sm:h-16">
                    <span className={`absolute left-0 top-1/2 h-4 -translate-y-1/2 ${d.limit === null || (c.cost === null && !bad) ? "bg-gray-400" : bad ? "bg-over" : "bg-under"}`} style={{ width: width(c.spend, c.cost) }} />
                    {d.limit !== null && <span className="absolute -bottom-px top-0 w-0.5 bg-rail" style={{ left: LINE }} />}
                  </span>
                  <span className={`text-right text-[17px] font-semibold ${bad ? "text-over-ink" : "text-gray-900"}`}>{c.cost === null ? "No conversions" : m(c.cost)}{bad && <span className="sr-only">, over the target</span>}</span>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 max-w-[70ch] border-t px-3 pt-3 text-sm text-gray-600">A conversion is whatever this account counts as one in Google Ads. For a fair comparison with your target, it should be a real {d.result_label}.</p>
        </section>
      )}
      <SideBySide d={d} m={m} />
      {d.google.spend > 0 && <Wasted clientId={clientId} d={d} m={m} />}
    </>
  );
}

/** Google Ads results of one client. Read only. */
export default function GoogleView({ clientId }: { clientId: string }) {
  const [range, setRange] = useState(() => presetRange(7));
  const { data, error, loading } = useApi<{ results: GoogleResults | null }>(`/api/clients/${clientId}/google/results?from=${range.from}&to=${range.to}`, "Could not load the Google Ads numbers.");
  const accounts = `/clients/${clientId}/accounts`;
  if (data && !data.results && !loading) {
    return (
      <div className="max-w-xl py-6">
        <h2 className="text-3xl font-bold">Connect Google Ads to see its results here</h2>
        <p className="mt-3 text-gray-700">You will see what each campaign costs per conversion, next to your target, and which searches waste money. This app only reads Google Ads. It never changes it.</p>
        <Link href={accounts} className="mt-6 inline-block rounded-md bg-black px-5 py-3 font-semibold text-white hover:opacity-90">Open Accounts</Link>
      </div>
    );
  }
  return (
    <div aria-busy={loading}>
      <DateRange value={range} onChange={setRange} />
      {loading && <p role="status" className="mt-6 text-gray-600">Loading Google Ads results...</p>}
      {error && (
        <div role="alert" className="mt-6 max-w-xl rounded-md bg-over-soft p-4 text-over-ink">
          <p>{error}</p>
          <Link href={accounts} className="mt-2 inline-block font-semibold underline underline-offset-4">Open Accounts</Link>
        </div>
      )}
      {!loading && data?.results && <Results clientId={clientId} d={data.results} />}
      <p className="mt-12 text-sm text-gray-600">This page only reads Google Ads. To change a campaign, open Google Ads.</p>
    </div>
  );
}
