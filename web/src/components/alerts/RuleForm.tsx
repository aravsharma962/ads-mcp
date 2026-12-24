"use client";

import { useState } from "react";
import { PERIODS, PERIOD_TEXT, RuleBody, isBadNews, metricText, ruleSentence, type Metric, type Noun, type RuleInput } from "@/lib/alerts/rules";

type Limit = "number" | "x_target";
type Draft = Omit<RuleInput, "value" | "min_spend"> & { value: string; min_spend: string };
const toDraft = (r: RuleInput): Draft => ({ ...r, value: String(r.value), min_spend: r.min_spend === null ? "" : String(r.min_spend) });
const number = (s: string) => (s.trim() === "" ? NaN : Number(s));
const FIELD = "block min-h-[44px] w-full rounded-md border px-3 text-base font-normal sm:w-auto";

/** The rule as a sentence with choices in it. Choices that make no sense together are not offered. */
export default function RuleForm({ initial, noun, currency, hasTarget, busy, error, onSave, onCancel }: {
  initial: RuleInput; noun: Noun; currency: string; hasTarget: boolean; busy: boolean; error: string | null; onSave: (r: RuleInput) => void; onCancel: () => void;
}) {
  const [d, setD] = useState<Draft>(() => toDraft(initial));
  const [wrong, setWrong] = useState<string | null>(null);

  function change(patch: Partial<Draft>) {
    setWrong(null);
    setD((old) => {
      const n = { ...old, ...patch };
      if (n.metric !== "cost" && n.metric !== "spend") n.unit = "number";
      if (n.metric === "frequency") n.scope = "ad";
      if (n.period === "today" && !(n.metric === "spend" && n.direction === "above")) n.period = "yesterday";
      if (n.scope !== "ad" || !isBadNews(n)) n.suggest_pause = false;
      return n;
    });
  }
  const rule: RuleInput = { ...d, value: number(d.value), min_spend: d.min_spend.trim() === "" ? null : number(d.min_spend) };
  const parsed = RuleBody.safeParse(rule);
  const money = d.metric === "cost" || d.metric === "spend";
  const unit = d.unit === "x_target" ? "times the target" : money ? currency : d.metric === "ctr" ? "percent" : d.metric === "frequency" ? "times" : `${noun}s`;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (parsed.success) onSave(parsed.data);
    else setWrong(parsed.error.issues.find((i) => i.code === "custom")?.message ?? "Enter a number above 0.");
  }

  return (
    <form onSubmit={submit} noValidate aria-label="Rule" className="space-y-5 bg-gray-100 p-4 sm:p-5">
      <div className="flex flex-wrap items-end gap-3">
        <label className="w-full text-sm font-semibold sm:w-auto">When
          <select value={d.metric} onChange={(e) => change({ metric: e.target.value as Metric })} className={`mt-1 ${FIELD}`}>
            {(["cost", "spend", "results", "frequency", "ctr"] as const).map((m) => <option key={m} value={m}>{metricText(m, noun)}</option>)}
          </select>
        </label>
        <label className="w-full text-sm font-semibold sm:w-auto">is
          <select value={d.direction} onChange={(e) => change({ direction: e.target.value as Draft["direction"] })} className={`mt-1 ${FIELD}`}>
            <option value="above">above</option><option value="below">below</option>
          </select>
        </label>
        <label className="text-sm font-semibold">Limit
          <input inputMode="decimal" value={d.value} onChange={(e) => change({ value: e.target.value })} aria-invalid={!!wrong} className="mt-1 block min-h-[44px] w-28 rounded-md border px-3 text-base font-normal" />
        </label>
        {money ? (
          <label className="text-sm font-semibold">counted in
            <select value={d.unit} onChange={(e) => change({ unit: e.target.value as Limit })} className={`mt-1 ${FIELD}`}><option value="x_target">times the target</option><option value="number">{currency}</option></select>
          </label>
        ) : <span className="flex min-h-[44px] items-center">{unit}</span>}
        <label className="w-full text-sm font-semibold sm:w-auto">over
          <select value={d.period} onChange={(e) => change({ period: e.target.value as Draft["period"] })} className={`mt-1 ${FIELD}`}>
            {PERIODS.filter((p) => p !== "today" || (d.metric === "spend" && d.direction === "above")).map((p) => <option key={p} value={p}>{PERIOD_TEXT[p]}</option>)}
          </select>
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-sm font-semibold">and spend is at least (optional)
          <input inputMode="decimal" value={d.min_spend} onChange={(e) => change({ min_spend: e.target.value })} className="mt-1 block min-h-[44px] w-28 rounded-md border px-3 text-base font-normal" />
        </label>
        <label className="text-sm font-semibold">counted in
          <select value={d.min_spend_unit} onChange={(e) => change({ min_spend_unit: e.target.value as Limit })} className={`mt-1 ${FIELD}`}><option value="x_target">times the target</option><option value="number">{currency}</option></select>
        </label>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="w-full text-sm font-semibold sm:w-auto">Check
          <select value={d.scope} disabled={d.metric === "frequency"} onChange={(e) => change({ scope: e.target.value as Draft["scope"] })} className={`mt-1 ${FIELD}`}><option value="ad">each ad</option><option value="account">the whole account</option></select>
        </label>
        <label className="w-full text-sm font-semibold sm:w-auto">Then
          <select value={d.suggest_pause ? "pause" : "tell"} onChange={(e) => change({ suggest_pause: e.target.value === "pause" })} className={`mt-1 ${FIELD}`}>
            <option value="tell">tell me</option>{d.scope === "ad" && isBadNews(d) && <option value="pause">tell me and suggest pausing</option>}
          </select>
        </label>
      </div>
      <div className="max-w-[68ch] space-y-1 text-gray-700">
        {parsed.success && <p className="font-semibold text-gray-900">{ruleSentence(parsed.data, noun, currency)}</p>}
        {d.metric === "spend" && <p>{d.period === "today" ? "Today is not over yet, so this counts what is spent so far." : "\"Today\" can be chosen for \"spend is above\" only, because today's numbers are not complete."}</p>}
        {d.metric === "spend" && d.direction === "below" && <p>Only looks at ads that spent something in the last 7 days.</p>}
        {(d.metric === "ctr" || d.metric === "frequency") && <p>Ads that were shown only a few times are skipped until there is enough to judge.</p>}
        {d.suggest_pause && <p>If the app also finds that this ad should be paused, a proposal goes to Approvals. Nothing changes until an owner approves it there and runs it.</p>}
        {!hasTarget && (d.unit === "x_target" || (d.min_spend.trim() !== "" && d.min_spend_unit === "x_target")) && <p>This client has no target yet, so this rule waits until there is one.</p>}
      </div>
      {(wrong ?? error) && <p role="alert" className="rounded-md bg-over-soft p-3 text-over-ink">{wrong ?? error}</p>}
      <div className="flex flex-wrap gap-3">
        <button type="submit" disabled={busy} className="min-h-[44px] rounded-md bg-black px-5 font-semibold text-white hover:opacity-90 disabled:opacity-60">{busy ? "Saving..." : "Save rule"}</button>
        <button type="button" disabled={busy} onClick={onCancel} className="min-h-[44px] px-3 underline underline-offset-4">Cancel</button>
      </div>
    </form>
  );
}
