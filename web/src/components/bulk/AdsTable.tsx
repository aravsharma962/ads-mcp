"use client";

import { shortMoney } from "@/components/today/money";
import { field } from "@/components/creative/ui";
import { FIRST_PATTERN, budgetAdvice, plannedAds, type BulkPlan } from "@/lib/bulk/plan";
import { PAUSE_MULTIPLE } from "@/lib/actions/target-check";

/** Every picture with every text. Unticked ones are not made. */
export default function AdsTable({ plan, noun, currency, onChange }: { plan: BulkPlan; noun: string; currency: string; onChange: (p: Partial<BulkPlan>) => void }) {
  const ads = plannedAds(plan), on = ads.filter((a) => a.on).length;
  const toggle = (key: string) => onChange({ skip: plan.skip.includes(key) ? plan.skip.filter((k) => k !== key) : [...plan.skip, key] });
  return (
    <div className="space-y-4">
      <label className="block text-sm font-semibold">How each ad is named
        <input aria-label="Ad name pattern" className={field} maxLength={200} value={plan.pattern} onChange={(e) => onChange({ pattern: e.target.value })} aria-describedby="pattern-help" />
      </label>
      <p id="pattern-help" className="text-sm text-gray-600">Words in curly brackets are filled in for each ad: {"{campaign}, {picture}, {text}, {headline}"}. {plan.pattern !== FIRST_PATTERN && <button type="button" className="font-semibold underline underline-offset-4" onClick={() => onChange({ pattern: FIRST_PATTERN })}>Use the usual name</button>}</p>
      {ads.length === 0 ? <p className="bg-gray-100 p-4 text-gray-700">Add a picture and a text to see the ads.</p> : (
        <>
          <Budget plan={plan} ads={on} noun={noun} currency={currency} />
          <div className="max-h-[36rem] overflow-y-auto border-y">
            <table className="w-full text-left text-sm">
              <caption className="sr-only">Ads that will be made</caption>
              <thead className="sticky top-0 bg-white"><tr className="border-b"><th scope="col" className="py-2 pr-3 font-semibold">Make</th><th scope="col" className="py-2 font-semibold">Ad</th></tr></thead>
              <tbody>
                {ads.map((a) => (
                  <tr key={a.key} className="border-b align-top last:border-b-0">
                    <td className="py-2.5 pr-3"><input type="checkbox" className="h-5 w-5 accent-[var(--color-black)]" aria-label={`Make the ad with picture ${a.picture_no} and text ${a.text_no}`} checked={a.on} onChange={() => toggle(a.key)} /></td>
                    <td className={`min-w-0 break-words py-2.5 ${a.on ? "" : "text-gray-500 line-through"}`}><span className="block font-semibold">{a.name || "No name"}</span>
                      <span className="block text-gray-600">Picture {a.picture_no}, text {a.text_no}{plan.texts[a.text_no - 1].headline.trim() && `: ${plan.texts[a.text_no - 1].headline.trim()}`}</span></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

function Budget({ plan, ads, noun, currency }: { plan: BulkPlan; ads: number; noun: string; currency: string }) {
  const m = (n: number) => shortMoney(n, currency), budget = Number(plan.daily_budget);
  if (!(budget > 0) || ads === 0) return null;
  const a = plan.objective === "OUTCOME_TRAFFIC" ? null : budgetAdvice(plan, ads);
  const about = (n: number) => (n < 1 ? "less than 1" : `about ${Math.floor(n).toLocaleString("en-IN")}`);
  const enough = Math.ceil((ads * PAUSE_MULTIPLE * Number(plan.target)) / 7 / 100) * 100;
  return (
    <div className={`p-4 ${a && !a.enough ? "bg-marker-soft" : "bg-gray-100"}`} role={a && !a.enough ? "alert" : undefined}>
      <p className="font-semibold">{m(budget)} a day in total, shared by {ads === 1 ? "1 ad" : `all ${ads} ads`}.</p>
      {ads > 1 && <p className="mt-1">It is not {m(budget)} for each ad. Meta decides how to split it.</p>}
      {a && <p className="mt-1">At {m(Number(plan.target))} per {noun} that is {about(a.weekly)} {noun}s a week, so {about(a.perAd)} per ad.</p>}
      {a && !a.enough && <p className="mt-1">That is too few to tell which ad is better. {a.maxAds >= 1 ? `This budget can test ${a.maxAds === 1 ? "1 ad" : `up to ${a.maxAds} ads`} in a week. ` : ""}To test {ads === 1 ? "this ad" : `all ${ads}`}, about {m(enough)} a day is needed.</p>}
    </div>
  );
}
