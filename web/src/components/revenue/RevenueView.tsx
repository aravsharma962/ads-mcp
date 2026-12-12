"use client";

import { useState } from "react";
import DateRange, { presetRange, type Range } from "../DateRange";
import { useApi } from "../actions/useApi";
import { formatInt, formatMoney } from "@/lib/format";
import type { RankBasis, RevenueResponse } from "@/lib/revenue/types";
import SetupPanel from "./SetupPanel";

const BASIS_LABEL: Record<RankBasis, string> = {
  cost_per_sale: "Ranked by cost per sale (verified sales)",
  cost_per_qualified_lead: "Ranked by cost per qualified lead (not enough sales yet)",
  cost_per_lead: "Ranked by cost per lead (not enough sales or qualified leads yet)",
  none: "Not ranked yet (no costs to compare)",
};
const roasText = (v: number | null) => (v === null ? "no data" : `${v.toFixed(2)}x`);

function Card({ label, value, testId }: { label: string; value: string; testId: string }) {
  return (
    <div className="rounded border p-3 shadow-sm">
      <div className="text-xs text-gray-500">{label}</div>
      <div data-testid={testId} className="mt-1 text-xl font-semibold">{value}</div>
    </div>
  );
}

export const PRIVACY_NOTICE =
  "Only ids and business outcomes are accepted: ad and campaign ids, an opaque lead reference, the event type, its time, the sale amount with currency, and a consent flag. " +
  "Names, phone numbers, emails, notes and any health information are refused, and events without consent are not stored.";

export default function RevenueView({ clientId, isOwner }: { clientId: string; isOwner: boolean }) {
  const [range, setRange] = useState<Range>(() => presetRange(30));
  const { data, error, loading } = useApi<RevenueResponse>(`/api/clients/${clientId}/revenue?from=${range.from}&to=${range.to}`, "Could not load revenue.");
  const cur = data?.currency ?? "INR";
  return (
    <div className="max-w-5xl space-y-4">
      <p className="rounded border p-3 text-sm text-gray-700" data-testid="privacy">{PRIVACY_NOTICE}</p>
      <DateRange value={range} onChange={setRange} />
      {loading && <p role="status" className="text-sm text-gray-500">Loading...</p>}
      {error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{error}</p>}
      {data && !loading && (
        <>
          {data.warnings.map((w) => <p key={w} role="status" className="rounded bg-amber-50 p-3 text-sm text-amber-900">{w}</p>)}
          {data.reconcile.total_events === 0 ? (
            <p className="rounded border p-4 text-sm text-gray-600">No events from ENTYLO in this date range yet. Once ENTYLO sends leads, qualified leads, appointments and sales, they appear here next to your ad spend.</p>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Card testId="spend" label="Ad spend" value={formatMoney(data.totals.spend, cur)} />
                <Card testId="leads" label="Leads" value={formatInt(data.totals.leads)} />
                <Card testId="qualified" label="Qualified leads" value={formatInt(data.totals.qualified)} />
                <Card testId="sales" label="Sales" value={formatInt(data.totals.sales)} />
                <Card testId="revenue" label="Revenue" value={formatMoney(data.totals.revenue, cur)} />
                <Card testId="cpl" label="Cost per lead" value={formatMoney(data.totals.cpl, cur)} />
                <Card testId="cps" label="Cost per sale" value={formatMoney(data.totals.cost_per_sale, cur)} />
                <Card testId="roas" label="Verified ROAS" value={roasText(data.totals.roas)} />
              </div>
              <p className="text-xs text-gray-500">Totals include events that could not be matched to an ad.</p>
              <p className="text-sm" data-testid="reconcile">
                {data.reconcile.attributed_events} of {data.reconcile.total_events} events matched to an ad. {data.reconcile.unattributed_events} could not be matched
                {data.reconcile.unattributed_revenue > 0 ? ` (${formatMoney(data.reconcile.unattributed_revenue, cur)} of revenue)` : ""}.
              </p>
              {data.rows.length > 0 && (
                <>
                  <p className="text-sm font-medium" data-testid="basis">{BASIS_LABEL[data.basis]}</p>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead><tr className="border-b"><th className="p-2">#</th><th className="p-2">Campaign</th><th className="p-2">Spend</th><th className="p-2">Leads</th><th className="p-2">Qualified</th><th className="p-2">Sales</th><th className="p-2">Revenue</th><th className="p-2">Cost / lead</th><th className="p-2">Cost / sale</th><th className="p-2">ROAS</th></tr></thead>
                      <tbody>
                        {data.rows.map((r) => (
                          <tr key={r.campaign_id} className="border-b">
                            <td className="p-2">{r.rank ?? "-"}</td>
                            <td className="max-w-[14rem] break-words p-2">{r.name}</td>
                            <td className="p-2">{formatMoney(r.spend, cur)}</td>
                            <td className="p-2">{formatInt(r.leads)}</td>
                            <td className="p-2">{formatInt(r.qualified)}</td>
                            <td className="p-2">{formatInt(r.sales)}</td>
                            <td className="p-2">{formatMoney(r.revenue, cur)}</td>
                            <td className="p-2">{formatMoney(r.cpl, cur)}</td>
                            <td className="p-2">{formatMoney(r.cost_per_sale, cur)}</td>
                            <td className="p-2">{roasText(r.roas)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
      {isOwner ? <SetupPanel clientId={clientId} /> : <p className="text-sm text-gray-600">Only the agency owner can set up the ENTYLO connection.</p>}
    </div>
  );
}
