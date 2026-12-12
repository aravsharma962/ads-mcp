import { metricKind, type Analysis, type ArmInput, type Guardrail, type MetricKind, type Verdict } from "./types";

export const CAVEAT = "Correlation is not causation: this result only holds if the control and treatment ran under the same conditions and nothing else changed.";
const Z95 = 1.959964;

/** Standard normal CDF. Numerical Recipes erfc approximation, relative error below 1.2e-7. */
export function normalCdf(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.5 * z);
  const erfc = t * Math.exp(-z * z - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  const cdfAbs = 1 - 0.5 * erfc;   // P(Z <= |x|)
  return x >= 0 ? cdfAbs : 1 - cdfAbs;
}

type Arm = ArmInput;
const empty = (kind: MetricKind, reasons: string[], extra: Partial<Analysis> = {}): Analysis => ({
  kind, control_value: null, treatment_value: null, effect: null, effect_unit: kind === "rate" ? "rate_difference" : "relative_difference",
  relative_change_pct: null, ci_low: null, ci_high: null, z: null, p_value: null, sample_ok: false,
  guardrail_breaches: [], missing_guardrails: [], reasons, caveat: CAVEAT, ...extra,
});

export type GuardrailValue = { name: string; control: number; treatment: number };

/**
 * Compares treatment with control. Pure: no I/O, no clock.
 * rate  (ctr, conversion rate): two-proportion z-test (pooled) and an unpooled 95% CI for the difference in rate.
 * cost  (cpl, cpa): relative difference of spend per conversion, 95% CI from a log-normal approximation
 *       (conversions treated as Poisson, spend as fixed). No bootstrap.
 * ratio (roas): same approximation on value per spend, higher is better.
 * Verdict: positive/negative only when the CI excludes zero in that direction AND both arms reach min_sample.
 * Anything else (small sample, CI contains zero, missing data, unverifiable guardrail) is inconclusive.
 * A breached guardrail turns a positive into inconclusive; a negative result stays negative.
 */
export function analyzeOutcome(
  control: Arm, treatment: Arm, min_sample: number,
  opts: { kind?: MetricKind; guardrails?: Guardrail[]; guardrail_values?: GuardrailValue[] } = {},
): { verdict: Verdict; analysis: Analysis } {
  const kind = opts.kind ?? "rate";
  const reasons: string[] = [];
  const sampleOk = control.n >= min_sample && treatment.n >= min_sample && control.n > 0 && treatment.n > 0;
  if (!sampleOk) reasons.push(`Not enough data: each arm needs at least ${min_sample.toLocaleString("en-US")} (control has ${control.n.toLocaleString("en-US")}, treatment has ${treatment.n.toLocaleString("en-US")}).`);

  let a: Analysis;
  if (kind === "rate") {
    if (control.conversions > control.n || treatment.conversions > treatment.n) {
      a = empty(kind, ["Conversions cannot be higher than the sample size."]);
    } else if (control.n === 0 || treatment.n === 0) {
      a = empty(kind, ["Both arms need a sample above zero."]);
    } else {
      const pc = control.conversions / control.n, pt = treatment.conversions / treatment.n;
      const pooled = (control.conversions + treatment.conversions) / (control.n + treatment.n);
      const sePool = Math.sqrt(pooled * (1 - pooled) * (1 / control.n + 1 / treatment.n));
      const seDiff = Math.sqrt((pc * (1 - pc)) / control.n + (pt * (1 - pt)) / treatment.n);
      const diff = pt - pc;
      if (!(sePool > 0)) {
        a = empty(kind, ["There is no variation to test (no conversions, or every visit converted)."], { control_value: pc, treatment_value: pt, effect: diff });
      } else {
        const z = diff / sePool;
        a = empty(kind, [], {
          control_value: pc, treatment_value: pt, effect: diff, relative_change_pct: pc > 0 ? (diff / pc) * 100 : null,
          ci_low: diff - Z95 * seDiff, ci_high: diff + Z95 * seDiff, z, p_value: 2 * (1 - normalCdf(Math.abs(z))),
        });
      }
    }
  } else {
    // cost = spend / conversions (lower is better); ratio = value / spend (higher is better)
    const need = kind === "cost" ? [control.spend, treatment.spend] : [control.spend, treatment.spend, control.value, treatment.value];
    if (need.some((v) => v === undefined || !(v > 0)) || control.conversions < 1 || treatment.conversions < 1) {
      a = empty(kind, [kind === "cost" ? "Both arms need spend above zero and at least one conversion." : "Both arms need spend, revenue and at least one conversion."]);
    } else {
      const val = (x: Arm) => (kind === "cost" ? x.spend! / x.conversions : x.value! / x.spend!);
      const vc = val(control), vt = val(treatment);
      const ratio = vt / vc;
      const se = Math.sqrt(1 / control.conversions + 1 / treatment.conversions);
      const lr = Math.log(ratio);
      a = empty(kind, [], {
        control_value: vc, treatment_value: vt, effect: ratio - 1, relative_change_pct: (ratio - 1) * 100,
        ci_low: Math.exp(lr - Z95 * se) - 1, ci_high: Math.exp(lr + Z95 * se) - 1, z: lr / se, p_value: 2 * (1 - normalCdf(Math.abs(lr / se))),
      });
    }
  }
  a.sample_ok = sampleOk;
  a.reasons = [...reasons, ...a.reasons];

  // Guardrails: each one the experiment defined must be supplied and must not be breached.
  for (const g of opts.guardrails ?? []) {
    const v = opts.guardrail_values?.find((x) => x.name === g.name);
    if (!v) { a.missing_guardrails.push(g.name); continue; }
    if (!(v.control > 0)) { a.missing_guardrails.push(g.name); continue; }
    const worsen = (g.higher_is_better ? (v.control - v.treatment) / v.control : (v.treatment - v.control) / v.control) * 100;
    if (worsen > g.max_worsen_pct) a.guardrail_breaches.push(g.name);
  }
  if (a.missing_guardrails.length) a.reasons.push(`Guardrail values missing or unusable for: ${a.missing_guardrails.join(", ")}.`);
  if (a.guardrail_breaches.length) a.reasons.push(`Guardrail breached: ${a.guardrail_breaches.join(", ")}.`);

  let verdict: Verdict = "inconclusive";
  if (a.ci_low !== null && a.ci_high !== null && sampleOk) {
    const higherIsBetter = kind !== "cost";
    const good = higherIsBetter ? a.ci_low > 0 : a.ci_high < 0;
    const bad = higherIsBetter ? a.ci_high < 0 : a.ci_low > 0;
    if (good) verdict = "positive";
    else if (bad) verdict = "negative";
    else a.reasons.push("The range of likely effects includes zero, so a real difference is not proven.");
  }
  if (verdict === "positive" && (a.guardrail_breaches.length || a.missing_guardrails.length)) verdict = "inconclusive";
  if (verdict === "negative" && a.missing_guardrails.length) { /* a loss on the main metric stands even if a guardrail value is missing */ }
  return { verdict, analysis: a };
}

export { metricKind };
