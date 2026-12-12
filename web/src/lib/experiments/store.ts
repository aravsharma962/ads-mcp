import type { SupabaseClient } from "@supabase/supabase-js";
import { analyzeOutcome, type GuardrailValue } from "./analyze";
import {
  metricKind, type ExperimentRow, type ExperimentStatus, type Guardrail, type LessonRow, type OutcomeBody, type OutcomeRow, type Verdict,
} from "./types";

/**
 * Experiments registry and lessons. Every function returns { ok:true, ... } or { ok:false, status, error }.
 * Writes use the service role passed in by the route after its own role check; every query filters by client_id.
 * Nothing here touches Meta.
 */
type Db = SupabaseClient;
type Raw = Record<string, any>;
export type Fail = { ok: false; status: number; error: string };
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });
const DAY = 86_400_000;
const isUnique = (e: { code?: string; message?: string } | null) => !!e && (e.code === "23505" || /duplicate key|unique/i.test(e.message ?? ""));

const COLS = "id, name, hypothesis, primary_metric, guardrails, treatment, baseline, scope_ids, attribution_window_days, min_sample, duration_days, stopping_rules, start_date, status, created_at, concluded_at";
const OUT_COLS = "id, experiment_id, recorded_at, control, treatment, analysis, verdict, notes";
const LESSON_COLS = "id, experiment_id, lesson, verdict, status, version, created_at, reviewed_at";

export const todayUtc = (now: Date) => now.toISOString().slice(0, 10);
const dayNumber = (iso: string) => Math.floor(Date.parse(iso + "T00:00:00Z") / DAY);
export const addDaysIso = (iso: string, n: number) => new Date((dayNumber(iso) + n) * DAY).toISOString().slice(0, 10);

function toRow(r: Raw, latest: Verdict | null = null): ExperimentRow {
  return {
    id: r.id, name: r.name, hypothesis: r.hypothesis ?? "", primary_metric: r.primary_metric ?? "", guardrails: (r.guardrails ?? []) as Guardrail[],
    treatment: r.treatment ?? {}, baseline: r.baseline ?? {}, scope_ids: r.scope_ids ?? [], attribution_window_days: Number(r.attribution_window_days ?? 0),
    min_sample: Number(r.min_sample ?? 0), duration_days: Number(r.duration_days ?? 0), stopping_rules: r.stopping_rules ?? "",
    start_date: r.start_date ?? null, status: r.status as ExperimentStatus, created_at: r.created_at, concluded_at: r.concluded_at ?? null, latest_verdict: latest,
  };
}

/** What a draft still lacks before it may run. Empty means ready. */
export function missingForStart(e: Pick<ExperimentRow, "hypothesis" | "primary_metric" | "guardrails" | "min_sample" | "duration_days" | "stopping_rules" | "attribution_window_days" | "scope_ids">): string[] {
  const m: string[] = [];
  if (!e.hypothesis.trim()) m.push("hypothesis");
  if (!metricKind(e.primary_metric)) m.push("primary metric");
  if (e.guardrails.length === 0) m.push("at least one guardrail");
  if (!(e.min_sample > 0)) m.push("minimum sample");
  if (!(e.duration_days > 0)) m.push("duration");
  if (!e.stopping_rules.trim()) m.push("stopping rules");
  if (!(e.attribution_window_days >= 1)) m.push("attribution window");
  if (e.scope_ids.length === 0) m.push("the campaign, ad set or ad ids it touches");
  return m;
}

export async function listExperiments(db: Db, clientId: string): Promise<ExperimentRow[]> {
  const { data } = await db.from("experiments").select(COLS).eq("client_id", clientId).order("created_at", { ascending: false }).limit(100);
  const rows = (data ?? []) as Raw[];
  const { data: outs } = await db.from("experiment_outcomes").select("experiment_id, verdict, recorded_at").eq("client_id", clientId).order("recorded_at", { ascending: false }).limit(500);
  const latest = new Map<string, Verdict>();
  for (const o of (outs ?? []) as Raw[]) if (!latest.has(o.experiment_id)) latest.set(o.experiment_id, o.verdict);
  return rows.map((r) => toRow(r, latest.get(r.id) ?? null));
}

export async function getExperiment(db: Db, clientId: string, id: string): Promise<{ experiment: ExperimentRow; outcomes: OutcomeRow[] } | null> {
  const { data } = await db.from("experiments").select(COLS).eq("id", id).eq("client_id", clientId).maybeSingle();
  if (!data) return null;
  const { data: outs } = await db.from("experiment_outcomes").select(OUT_COLS).eq("experiment_id", id).eq("client_id", clientId).order("recorded_at", { ascending: false }).limit(50);
  const outcomes = ((outs ?? []) as Raw[]).map((o) => ({ id: o.id, recorded_at: o.recorded_at, control: o.control, treatment: o.treatment, analysis: o.analysis, verdict: o.verdict, notes: o.notes ?? null }));
  return { experiment: toRow(data as Raw, outcomes[0]?.verdict ?? null), outcomes };
}

export async function createExperiment(
  svc: Db, i: { tenantId: string; clientId: string; userId: string | null; input: Record<string, unknown> },
): Promise<{ ok: true; experiment: ExperimentRow } | Fail> {
  const { data, error } = await svc.from("experiments").insert({ ...i.input, tenant_id: i.tenantId, client_id: i.clientId, created_by: i.userId, status: "draft" }).select(COLS).single();
  if (error || !data) return fail(502, "Could not save the experiment. Try again in a moment.");
  return { ok: true, experiment: toRow(data as Raw) };
}

export async function updateDraft(svc: Db, clientId: string, id: string, patch: Record<string, unknown>): Promise<{ ok: true; experiment: ExperimentRow } | Fail> {
  const cur = await getExperiment(svc, clientId, id);
  if (!cur) return fail(404, "Not found.");
  if (cur.experiment.status !== "draft") return fail(409, "Only a draft can be edited. A running experiment's design is fixed so the result stays honest.");
  const { data, error } = await svc.from("experiments").update(patch).eq("id", id).eq("client_id", clientId).eq("status", "draft").select(COLS);
  const row = ((data ?? []) as Raw[])[0];
  if (error) return fail(502, "Could not save the experiment. Try again in a moment.");
  if (!row) return fail(409, "The experiment changed while you were editing. Reload and try again.");
  return { ok: true, experiment: toRow(row) };
}

export async function startExperiment(svc: Db, clientId: string, id: string, now: Date): Promise<{ ok: true; experiment: ExperimentRow } | Fail> {
  const cur = await getExperiment(svc, clientId, id);
  if (!cur) return fail(404, "Not found.");
  const e = cur.experiment;
  if (e.status !== "draft") return fail(409, "Only a draft can be started.");
  const missing = missingForStart(e);
  if (missing.length) return fail(422, `Before it can start, add: ${missing.join(", ")}.`);
  const { data: running } = await svc.from("experiments").select("id, name, scope_ids").eq("client_id", clientId).eq("status", "running");
  const clash = ((running ?? []) as Raw[]).find((r) => (r.scope_ids ?? []).some((s: string) => e.scope_ids.includes(s)));
  if (clash) return fail(409, `Another experiment ("${clash.name}") is already running on the same campaign, ad set or ad. Overlapping tests make both results unreliable. Finish or cancel it first.`);
  const { data, error } = await svc.from("experiments").update({ status: "running", start_date: todayUtc(now) }).eq("id", id).eq("client_id", clientId).eq("status", "draft").select(COLS);
  const row = ((data ?? []) as Raw[])[0];
  if (error) return fail(502, "Could not start the experiment. Try again in a moment.");
  if (!row) return fail(409, "The experiment changed. Reload and try again.");
  return { ok: true, experiment: toRow(row) };
}

export async function cancelExperiment(svc: Db, clientId: string, id: string, now: Date): Promise<{ ok: true; experiment: ExperimentRow } | Fail> {
  const cur = await getExperiment(svc, clientId, id);
  if (!cur) return fail(404, "Not found.");
  if (cur.experiment.status !== "draft" && cur.experiment.status !== "running") return fail(409, "This experiment is already finished.");
  const { data, error } = await svc.from("experiments").update({ status: "cancelled", concluded_at: now.toISOString() }).eq("id", id).eq("client_id", clientId).in("status", ["draft", "running"]).select(COLS);
  const row = ((data ?? []) as Raw[])[0];
  if (error) return fail(502, "Could not cancel the experiment. Try again in a moment.");
  if (!row) return fail(409, "The experiment changed. Reload and try again.");
  return { ok: true, experiment: toRow(row) };
}

export async function recordOutcome(
  svc: Db, i: { tenantId: string; clientId: string; id: string; userId: string | null; body: OutcomeBody; now: Date },
): Promise<{ ok: true; outcome: OutcomeRow; experiment: ExperimentRow } | Fail> {
  const cur = await getExperiment(svc, i.clientId, i.id);
  if (!cur) return fail(404, "Not found.");
  const e = cur.experiment;
  if (e.status !== "running" || !e.start_date) return fail(409, "Outcomes can only be recorded for a running experiment.");
  const earliest = addDaysIso(e.start_date, e.attribution_window_days);
  if (todayUtc(i.now) < earliest) return fail(422, `Too early: results are still arriving for the attribution window. Record the outcome on or after ${earliest}.`);
  const kind = metricKind(e.primary_metric);
  if (!kind) return fail(422, "This experiment has no valid primary metric.");
  if (kind !== "rate" && (i.body.control.spend === undefined || i.body.treatment.spend === undefined)) return fail(422, "Enter the spend for both arms to judge a cost or ROAS metric.");
  if (kind === "ratio" && (i.body.control.value === undefined || i.body.treatment.value === undefined)) return fail(422, "Enter the revenue for both arms to judge ROAS.");
  const known = new Set(e.guardrails.map((g) => g.name));
  const extra = (i.body.guardrails ?? []).find((g) => !known.has(g.name));
  if (extra) return fail(422, `"${extra.name}" is not one of this experiment's guardrails.`);

  const { verdict, analysis } = analyzeOutcome(i.body.control, i.body.treatment, e.min_sample, { kind, guardrails: e.guardrails, guardrail_values: (i.body.guardrails ?? []) as GuardrailValue[] });
  const { data, error } = await svc.from("experiment_outcomes").insert({
    experiment_id: e.id, tenant_id: i.tenantId, client_id: i.clientId, recorded_at: i.now.toISOString(),
    control: i.body.control, treatment: i.body.treatment, analysis, verdict, notes: i.body.notes ?? null, recorded_by: i.userId,
  }).select(OUT_COLS).single();
  if (error || !data) return fail(502, "Could not save the outcome. Try again in a moment.");
  const o = data as Raw;
  const outcome: OutcomeRow = { id: o.id, recorded_at: o.recorded_at, control: o.control, treatment: o.treatment, analysis: o.analysis, verdict: o.verdict, notes: o.notes ?? null };
  let experiment: ExperimentRow = { ...e, latest_verdict: verdict };
  if (i.body.conclude !== false) {
    const { data: up, error: upErr } = await svc.from("experiments").update({ status: "concluded", concluded_at: i.now.toISOString() }).eq("id", e.id).eq("client_id", i.clientId).eq("status", "running").select(COLS);
    const row = ((up ?? []) as Raw[])[0];
    if (upErr || !row) return fail(502, "The outcome was saved but the experiment could not be closed. Reload the page.");
    experiment = toRow(row, verdict);
  }
  return { ok: true, outcome, experiment };
}

// ---------------------------------------------------------------- lessons

function lessonRow(r: Raw, names: Map<string, string>): LessonRow {
  return {
    id: r.id, experiment_id: r.experiment_id, experiment_name: names.get(r.experiment_id) ?? null, lesson: r.lesson, verdict: r.verdict,
    status: r.status, version: r.version ?? null, created_at: r.created_at, reviewed_at: r.reviewed_at ?? null,
  };
}

/** Highest playbook version for a client, read directly so it never depends on how many lessons the list shows. */
async function maxLessonVersion(db: Db, clientId: string): Promise<number> {
  const { data } = await db.from("playbook_lessons").select("version").eq("client_id", clientId).gte("version", 1).order("version", { ascending: false }).limit(1);
  const v = ((data ?? []) as Raw[])[0]?.version;
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0;
}

export async function listLessons(db: Db, clientId: string): Promise<{ lessons: LessonRow[]; playbook_version: number }> {
  const { data } = await db.from("playbook_lessons").select(LESSON_COLS).eq("client_id", clientId).order("created_at", { ascending: false }).limit(200);
  const rows = (data ?? []) as Raw[];
  const { data: ex } = await db.from("experiments").select("id, name").eq("client_id", clientId).limit(500);
  const names = new Map(((ex ?? []) as Raw[]).map((x) => [x.id as string, x.name as string]));
  const playbook_version = await maxLessonVersion(db, clientId);
  return { lessons: rows.map((r) => lessonRow(r, names)), playbook_version };
}

export async function proposeLesson(
  svc: Db, i: { tenantId: string; clientId: string; userId: string | null; experimentId: string; lesson: string },
): Promise<{ ok: true; lesson: LessonRow } | Fail> {
  const cur = await getExperiment(svc, i.clientId, i.experimentId);
  if (!cur) return fail(404, "Not found.");
  if (cur.experiment.status !== "concluded") return fail(409, "A lesson can only be proposed from a concluded experiment.");
  const verdict = cur.outcomes[0]?.verdict;
  if (!verdict) return fail(409, "Record an outcome before proposing a lesson.");
  const { data: open } = await svc.from("playbook_lessons").select("id").eq("experiment_id", i.experimentId).eq("client_id", i.clientId).in("status", ["proposed", "promoted"]).limit(1);
  if (((open ?? []) as unknown[]).length > 0) return fail(409, "A lesson was already proposed for this experiment.");
  const { data, error } = await svc.from("playbook_lessons").insert({
    tenant_id: i.tenantId, client_id: i.clientId, experiment_id: i.experimentId, lesson: i.lesson, verdict, status: "proposed", proposed_by: i.userId,
  }).select(LESSON_COLS).single();
  if (isUnique(error)) return fail(409, "A lesson was already proposed for this experiment.");
  if (error || !data) return fail(502, "Could not save the lesson. Try again in a moment.");
  return { ok: true, lesson: lessonRow(data as Raw, new Map([[i.experimentId, cur.experiment.name]])) };
}

/** Promote bumps the playbook version (next number for this client). Reject just closes the proposal. Both are final. */
export async function reviewLesson(
  svc: Db, i: { clientId: string; id: string; userId: string | null; decision: "promote" | "reject"; now: Date },
): Promise<{ ok: true; lesson: LessonRow; playbook_version: number } | Fail> {
  const { data: cur } = await svc.from("playbook_lessons").select(LESSON_COLS).eq("id", i.id).eq("client_id", i.clientId).maybeSingle();
  if (!cur) return fail(404, "Not found.");
  if ((cur as Raw).status !== "proposed") return fail(409, "This lesson has already been reviewed.");
  for (let attempt = 0; attempt < 3; attempt++) {
    const playbook_version = await maxLessonVersion(svc, i.clientId);
    const patch = i.decision === "promote"
      ? { status: "promoted", version: playbook_version + 1, reviewed_by: i.userId, reviewed_at: i.now.toISOString() }
      : { status: "rejected", reviewed_by: i.userId, reviewed_at: i.now.toISOString() };
    const { data, error } = await svc.from("playbook_lessons").update(patch).eq("id", i.id).eq("client_id", i.clientId).eq("status", "proposed").select(LESSON_COLS);
    if (isUnique(error)) continue;   // another review took that version number: try the next one
    const row = ((data ?? []) as Raw[])[0];
    if (error) return fail(502, "Could not save the review. Try again in a moment.");
    if (!row) return fail(409, "This lesson has already been reviewed.");
    return { ok: true, lesson: lessonRow(row, new Map()), playbook_version: Math.max(playbook_version, row.version ?? 0) };
  }
  return fail(409, "The playbook changed at the same time. Reload and try again.");
}
