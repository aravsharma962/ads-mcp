"use client";

import { useApi } from "@/components/actions/useApi";
import { shortMoney } from "@/components/today/money";
import { planTarget } from "@/lib/launch/plan";
import type { TodayResponse } from "@/lib/today/types";

/** Budget and target first: shows what they add up to and when an ad would be stopped. Creates nothing. */
export default function TargetPlanner({ clientId, noun, currency, target, budget, cap, locked, onTarget, onBudget, onCap }: {
  clientId: string; noun: string; currency: string; target: string; budget: string; cap: boolean; locked: boolean;
  onTarget: (v: string) => void; onBudget: (v: string) => void; onCap: (v: boolean) => void;
}) {
  const { data } = useApi<TodayResponse>(`/api/clients/${clientId}/today`);
  const m = (n: number) => shortMoney(n, currency);
  const recent = data?.totals?.cost ?? null;
  const plan = planTarget({ target: Number(target), dailyBudget: Number(budget), recentCost: recent });
  const field = "mt-1 block w-full rounded-md border px-3 py-2.5 text-xl font-semibold disabled:bg-gray-50";
  return (
    <section aria-label="Target planner" className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <div className="space-y-6">
        <div>
          <label className="block font-semibold">Most you want to pay per {noun} ({currency})
            <input inputMode="decimal" className={field} value={target} onChange={(e) => onTarget(e.target.value)} disabled={locked} />
          </label>
          {recent !== null && <p className="mt-1.5 text-gray-600">
            {plan?.fit === "realistic" ? "Realistic. " : plan?.fit === "hard" ? "Hard to reach. " : ""}You pay {m(recent)} per {noun} now.
          </p>}
        </div>
        <label className="block font-semibold">Daily budget ({currency})
          <input aria-label="Daily budget" inputMode="decimal" className={field} value={budget} onChange={(e) => onBudget(e.target.value)} disabled={locked} />
        </label>
        <label className="flex items-start gap-3 border-t pt-5">
          <input type="checkbox" checked={cap} onChange={(e) => onCap(e.target.checked)} disabled={locked} className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--color-black)]" />
          <span><span className="block font-semibold">Ask Meta to stay near this cost</span>
            <span className="block text-gray-600">Meta calls this a cost per result goal. It aims for this average but does not promise it, and may spend less than your budget.</span></span>
        </label>
      </div>
      <div className="bg-gray-100 p-6" aria-live="polite">
        {!plan ? <p className="text-gray-700">Enter a target and a daily budget to see what they add up to.</p> : (
          <>
            <p className="text-gray-700">If you hit the target</p>
            <p className="mt-1 text-balance text-3xl font-bold leading-tight tracking-tight">{plan.weekly < 1 ? `Less than 1 ${noun} a week` : `About ${plan.weekly.toLocaleString("en-IN")} ${noun}${plan.weekly === 1 ? "" : "s"} a week`}</p>
            <p className="mt-2 text-pretty">{plan.enough_to_learn
              ? `Enough for Meta to learn from. It works best with around 50 ${noun}s a week in one ad set.`
              : `Meta works best with around 50 ${noun}s a week in one ad set. That needs ${m(plan.budget_to_learn)} a day at this target.`}</p>
            <h3 className="mt-6 text-lg font-semibold">An ad with no {noun}s</h3>
            <dl className="mt-2 border-t border-gray-300">
              <div className="flex gap-4 border-b border-gray-300 py-2.5"><dt className="w-24 shrink-0 font-semibold">{m(plan.warn_at)}</dt><dd>You see a warning.</dd></div>
              <div className="flex gap-4 border-b border-gray-300 py-2.5"><dt className="w-24 shrink-0 font-semibold">{m(plan.pause_at)}</dt><dd>You are asked to approve a pause.</dd></div>
            </dl>
          </>
        )}
      </div>
    </section>
  );
}
