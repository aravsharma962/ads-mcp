"use client";

import { useApi } from "../actions/useApi";
import { formatInr, type PlanLimits, type PlanResponse } from "@/lib/plans/plans";
import { formatInt } from "@/lib/format";

const USAGE_ROWS: { key: keyof PlanLimits; label: string }[] = [
  { key: "ad_accounts", label: "Ad accounts" },
  { key: "ai_tokens_month", label: "AI tokens this month" },
  { key: "brain_sources", label: "Brain sources" },
  { key: "competitor_analyses_month", label: "Competitor analyses this month" },
];
const STATUS_TEXT = { trial: "Trial", active: "Active", past_due: "Payment overdue", cancelled: "Cancelled" } as const;

export const PAYMENT_NOTE = "Online payment is not connected yet. To change your plan, ask the platform admin.";

function UsageBar({ label, used, limit }: { label: string; used: number | null; limit: number }) {
  if (used === null) {
    return (
      <div className="space-y-1" data-testid={`usage-${label}`}>
        <div className="flex justify-between text-sm"><span>{label}</span><span className="text-gray-500">Not available</span></div>
      </div>
    );
  }
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 100;
  const over = used > limit;
  const full = used >= limit;
  return (
    <div className="space-y-1" data-testid={`usage-${label}`}>
      <div className="flex justify-between text-sm">
        <span>{label}</span>
        <span className={over ? "font-medium text-red-700" : full ? "font-medium text-amber-700" : "text-gray-700"}>{formatInt(used)} of {formatInt(limit)}</span>
      </div>
      <div role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={limit} aria-valuenow={Math.min(used, limit)} className="h-2 w-full rounded bg-gray-200">
        <div className={`h-2 rounded ${over ? "bg-red-600" : full ? "bg-amber-500" : "bg-black"}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export default function PlanView({ clientId }: { clientId: string }) {
  const { data, error, loading } = useApi<PlanResponse>(`/api/clients/${clientId}/plan`, "Could not load the plan.");
  if (loading && !data) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (error) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-red-700">{error}</p>;
  if (!data) return null;
  const { plan } = data;
  return (
    <div className="max-w-3xl space-y-5">
      <section aria-label="Current plan" className="space-y-1 rounded border p-3">
        <div className="flex flex-wrap items-baseline gap-3">
          <h2 className="text-lg font-medium" data-testid="plan-name">{plan.name}</h2>
          <span className="text-sm text-gray-700">{formatInr(plan.price_inr_month)} per month</span>
          <span className="rounded bg-gray-100 px-2 py-0.5 text-xs" data-testid="plan-status">{STATUS_TEXT[plan.status]}</span>
        </div>
        {plan.period_end && <p className="text-sm text-gray-600">Current period ends {new Date(plan.period_end).toLocaleDateString()}.</p>}
        {plan.status === "cancelled" && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-red-700">This subscription is cancelled. Contact the platform admin to reactivate it.</p>}
        {plan.status === "past_due" && <p role="status" className="rounded bg-amber-50 p-2 text-sm text-amber-900">Payment is overdue. Contact the platform admin.</p>}
        <p className="text-sm text-gray-600" data-testid="enforcement">
          {data.enforcement ? "Plan limits are enforced: you cannot go past them." : "Plan limits are shown for information. They are not enforced yet."}
        </p>
      </section>

      <section aria-label="Usage" className="space-y-3 rounded border p-3">
        <h2 className="font-medium">Usage</h2>
        {USAGE_ROWS.map((r) => <UsageBar key={r.key} label={r.label} used={data.usage[r.key]} limit={plan.limits[r.key]} />)}
      </section>

      <section aria-label="Plans" className="space-y-2">
        <h2 className="font-medium">Plans</h2>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b"><th className="p-2">Plan</th><th className="p-2">Per month</th><th className="p-2">Ad accounts</th><th className="p-2">AI tokens</th><th className="p-2">Brain sources</th><th className="p-2">Analyses</th></tr></thead>
            <tbody>
              {data.plans.map((p) => (
                <tr key={p.key} className={`border-b ${p.key === plan.key ? "bg-gray-50 font-medium" : ""}`} aria-current={p.key === plan.key ? "true" : undefined}>
                  <td className="p-2">{p.name}{p.key === plan.key ? " (yours)" : ""}</td>
                  <td className="p-2">{formatInr(p.price_inr_month)}</td>
                  <td className="p-2">{formatInt(p.limits.ad_accounts)}</td>
                  <td className="p-2">{formatInt(p.limits.ai_tokens_month)}</td>
                  <td className="p-2">{formatInt(p.limits.brain_sources)}</td>
                  <td className="p-2">{formatInt(p.limits.competitor_analyses_month)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-gray-500">Ad spend is paid to Meta separately. Prices are a proposal and may change.</p>
        {!data.payments_connected && <p className="rounded border p-3 text-sm text-gray-700" data-testid="payment-note">{PAYMENT_NOTE}</p>}
      </section>
    </div>
  );
}
