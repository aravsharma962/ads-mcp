import { z } from "zod";

/** Experiments contract. Registry only: an experiment never changes anything in Meta. */
export const PRIMARY_METRICS = ["ctr", "conversion_rate", "lead_rate", "cpl", "cpa", "cost_per_result", "roas"] as const;
export type PrimaryMetric = (typeof PRIMARY_METRICS)[number];
export type MetricKind = "rate" | "cost" | "ratio";
const KINDS: Record<PrimaryMetric, MetricKind> = { ctr: "rate", conversion_rate: "rate", lead_rate: "rate", cpl: "cost", cpa: "cost", cost_per_result: "cost", roas: "ratio" };
/** rate: higher is better, tested as two proportions. cost: lower is better. ratio (ROAS): higher is better. */
export const metricKind = (m: string): MetricKind | null => (m in KINDS ? KINDS[m as PrimaryMetric] : null);

export const EXPERIMENT_STATUSES = ["draft", "running", "concluded", "cancelled"] as const;
export type ExperimentStatus = (typeof EXPERIMENT_STATUSES)[number];
export const VERDICTS = ["positive", "negative", "inconclusive"] as const;
export type Verdict = (typeof VERDICTS)[number];

const text = (max: number) => z.string().trim().max(max);
export const GuardrailSchema = z.object({
  name: z.string().trim().min(1).max(80),
  higher_is_better: z.boolean(),
  /** How much worse (in percent) the treatment may get before the guardrail counts as breached. */
  max_worsen_pct: z.number().finite().min(0).max(100),
}).strict();
export type Guardrail = z.infer<typeof GuardrailSchema>;

/** Which versions are being compared. Free text so creative, audience, offer and landing page versions can all be tracked. */
const Versions = z.object({
  creative: text(300), audience: text(300), offer: text(300), landing_page: text(300), notes: text(1000),
}).partial().strict();

const base = {
  name: z.string().trim().min(1).max(120),
  hypothesis: text(2000),
  primary_metric: z.enum(PRIMARY_METRICS),
  guardrails: z.array(GuardrailSchema).max(10),
  treatment: Versions,
  baseline: Versions,
  scope_ids: z.array(z.string().trim().min(1).max(100)).max(50),
  attribution_window_days: z.number().int().min(0).max(90),
  min_sample: z.number().int().min(0).max(1_000_000_000),
  duration_days: z.number().int().min(0).max(365),
  stopping_rules: text(1000),
};
/** A draft may be incomplete. Only the name is required to create one. */
export const ExperimentCreateSchema = z.object({ name: base.name }).extend({
  hypothesis: base.hypothesis.optional(), primary_metric: base.primary_metric.optional(), guardrails: base.guardrails.optional(),
  treatment: base.treatment.optional(), baseline: base.baseline.optional(), scope_ids: base.scope_ids.optional(),
  attribution_window_days: base.attribution_window_days.optional(), min_sample: base.min_sample.optional(),
  duration_days: base.duration_days.optional(), stopping_rules: base.stopping_rules.optional(),
}).strict();
export const ExperimentPatchSchema = z.object(base).partial().strict().refine((v) => Object.keys(v).length > 0, { message: "Nothing to change." });

const Arm = z.object({
  n: z.number().int().min(0).max(1_000_000_000),
  conversions: z.number().int().min(0).max(1_000_000_000),
  spend: z.number().finite().min(0).max(1_000_000_000).optional(),
  value: z.number().finite().min(0).max(1_000_000_000).optional(),
}).strict();
export type ArmInput = z.infer<typeof Arm>;
export const OutcomeBodySchema = z.object({
  control: Arm, treatment: Arm,
  guardrails: z.array(z.object({ name: z.string().trim().min(1).max(80), control: z.number().finite(), treatment: z.number().finite() }).strict()).max(10).optional(),
  notes: text(1000).optional(),
  conclude: z.boolean().optional(),
}).strict();
export type OutcomeBody = z.infer<typeof OutcomeBodySchema>;

export const LessonBodySchema = z.object({ experiment_id: z.string().uuid(), lesson: z.string().trim().min(5).max(2000) }).strict();

export type Analysis = {
  kind: MetricKind;
  control_value: number | null;
  treatment_value: number | null;
  /** rate: difference in rate. cost and ratio: relative difference as a fraction (0.1 = 10% higher). */
  effect: number | null;
  effect_unit: "rate_difference" | "relative_difference";
  relative_change_pct: number | null;
  ci_low: number | null;
  ci_high: number | null;
  z: number | null;
  p_value: number | null;
  sample_ok: boolean;
  guardrail_breaches: string[];
  missing_guardrails: string[];
  reasons: string[];
  caveat: string;
};

export type ExperimentRow = {
  id: string; name: string; hypothesis: string; primary_metric: string; guardrails: Guardrail[];
  treatment: Record<string, string>; baseline: Record<string, string>; scope_ids: string[];
  attribution_window_days: number; min_sample: number; duration_days: number; stopping_rules: string;
  start_date: string | null; status: ExperimentStatus; created_at: string; concluded_at: string | null;
  latest_verdict: Verdict | null;
};
export type OutcomeRow = { id: string; recorded_at: string; control: unknown; treatment: unknown; analysis: Analysis; verdict: Verdict; notes: string | null };
export type LessonRow = {
  id: string; experiment_id: string; experiment_name: string | null; lesson: string; verdict: Verdict;
  status: "proposed" | "promoted" | "rejected"; version: number | null; created_at: string; reviewed_at: string | null;
};

export type ExperimentsResponse = { experiments: ExperimentRow[]; can_write: boolean; can_review: boolean };
export type ExperimentDetailResponse = { experiment: ExperimentRow; outcomes: OutcomeRow[] };
export type LessonsResponse = { lessons: LessonRow[]; playbook_version: number; can_write: boolean; can_review: boolean };
