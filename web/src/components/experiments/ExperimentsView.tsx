"use client";

import { useState } from "react";
import { useApi } from "../actions/useApi";
import { PRIMARY_METRICS, metricKind, type ExperimentRow, type ExperimentsResponse, type LessonRow, type LessonsResponse, type OutcomeRow, type ExperimentDetailResponse } from "@/lib/experiments/types";

const STATUS_STYLE: Record<string, string> = { draft: "bg-gray-100 text-gray-700", running: "bg-blue-100 text-blue-800", concluded: "bg-green-100 text-emerald-900", cancelled: "bg-gray-100 text-gray-500" };
const VERDICT_STYLE: Record<string, string> = { positive: "bg-green-100 text-emerald-900", negative: "bg-red-100 text-red-800", inconclusive: "bg-amber-100 text-amber-800" };
const VERDICT_LABEL: Record<string, string> = { positive: "Positive", negative: "Negative", inconclusive: "Inconclusive" };
const METRIC_LABEL: Record<string, string> = { ctr: "CTR", conversion_rate: "Conversion rate", lead_rate: "Lead rate", cpl: "Cost per lead", cpa: "Cost per acquisition", cost_per_result: "Cost per result", roas: "ROAS" };
const input = "w-full rounded border p-2 text-sm";

async function post(url: string, method: string, body?: unknown): Promise<{ ok: boolean; status: number; body: any }> {
  const res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { ok: res.ok, status: res.status, body: await res.json().catch(() => ({})) };
}

export default function ExperimentsView({ clientId }: { clientId: string }) {
  const [reload, setReload] = useState(0);
  const bump = () => setReload((n) => n + 1);
  const ex = useApi<ExperimentsResponse>(`/api/clients/${clientId}/experiments`, "Could not load experiments.", reload);
  const ls = useApi<LessonsResponse>(`/api/clients/${clientId}/lessons`, "Could not load the playbook.", reload);
  if (ex.loading && !ex.data) return <p role="status" className="text-sm text-gray-500">Loading...</p>;
  if (ex.error) return <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{ex.error}</p>;
  if (!ex.data) return null;
  return (
    <div className="max-w-4xl space-y-5">
      <p className="rounded border p-3 text-sm text-gray-700">
        Experiments are a record of what you test and what you learned. Nothing here changes anything in Meta. Results show a link between a change and a number, not proof that the change caused it.
      </p>
      {ex.data.can_write && <CreateForm clientId={clientId} onDone={bump} />}
      <section aria-label="Experiments" className="space-y-2">
        <h2 className="font-medium">Experiments</h2>
        {ex.data.experiments.length === 0 && <p className="rounded border p-3 text-sm text-gray-600">No experiments yet.</p>}
        {ex.data.experiments.map((e) => <ExperimentCard key={e.id} clientId={clientId} e={e} canWrite={ex.data!.can_write} onChanged={bump} />)}
      </section>
      {ls.error && <p role="alert" className="rounded bg-red-50 p-3 text-sm text-rose-800">{ls.error}</p>}
      {ls.data && <Lessons clientId={clientId} d={ls.data} experiments={ex.data.experiments} onChanged={bump} />}
    </div>
  );
}

function CreateForm({ clientId, onDone }: { clientId: string; onDone: () => void }) {
  const [name, setName] = useState("");
  const [hypothesis, setHypothesis] = useState("");
  const [metric, setMetric] = useState<string>("ctr");
  const [scope, setScope] = useState("");
  const [guardName, setGuardName] = useState("");
  const [guardPct, setGuardPct] = useState("10");
  const [guardHigher, setGuardHigher] = useState(false);
  const [window, setWindow] = useState("7");
  const [minSample, setMinSample] = useState("");
  const [duration, setDuration] = useState("14");
  const [stopping, setStopping] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setBusy(true); setErr(null);
    try {
      const body: Record<string, unknown> = {
        name, hypothesis, primary_metric: metric,
        scope_ids: scope.split(/[\s,]+/).filter(Boolean),
        guardrails: guardName.trim() ? [{ name: guardName.trim(), higher_is_better: guardHigher, max_worsen_pct: Number(guardPct) }] : [],
        attribution_window_days: Number(window), min_sample: Number(minSample || 0), duration_days: Number(duration), stopping_rules: stopping,
      };
      const r = await post(`/api/clients/${clientId}/experiments`, "POST", body);
      if (!r.ok) throw new Error(r.body.error ?? "Could not save the experiment.");
      setName(""); setHypothesis(""); setScope(""); setGuardName(""); setStopping(""); setMinSample("");
      onDone();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Could not save the experiment.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="New experiment" className="space-y-3 rounded border p-3">
      <h2 className="font-medium">New experiment</h2>
      <p className="text-sm text-gray-600">Saved as a draft. It can only start once the hypothesis, metric, a guardrail, sample size, duration, stopping rules and ad ids are filled in.</p>
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-rose-800">{err}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="block text-sm sm:col-span-2">Name<input aria-label="Name" className={input} value={name} onChange={(e) => setName(e.target.value)} /></label>
        <label className="block text-sm sm:col-span-2">Hypothesis<textarea aria-label="Hypothesis" className={input} value={hypothesis} onChange={(e) => setHypothesis(e.target.value)} /></label>
        <label className="block text-sm">Primary metric
          <select aria-label="Primary metric" className={input} value={metric} onChange={(e) => setMetric(e.target.value)}>
            {PRIMARY_METRICS.map((m) => <option key={m} value={m}>{METRIC_LABEL[m]}</option>)}
          </select>
        </label>
        <label className="block text-sm">Campaign, ad set or ad ids (comma separated)<input aria-label="Ad ids" className={input} value={scope} onChange={(e) => setScope(e.target.value)} /></label>
        <label className="block text-sm">Guardrail metric (for example Frequency)<input aria-label="Guardrail name" className={input} value={guardName} onChange={(e) => setGuardName(e.target.value)} /></label>
        <label className="block text-sm">Guardrail may get worse by (%)<input aria-label="Guardrail percent" inputMode="decimal" className={input} value={guardPct} onChange={(e) => setGuardPct(e.target.value)} /></label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={guardHigher} onChange={(e) => setGuardHigher(e.target.checked)} />Higher is better for the guardrail</label>
        <label className="block text-sm">Attribution window (days)<input aria-label="Attribution window" inputMode="numeric" className={input} value={window} onChange={(e) => setWindow(e.target.value)} /></label>
        <label className="block text-sm">Minimum sample per side<input aria-label="Minimum sample" inputMode="numeric" className={input} value={minSample} onChange={(e) => setMinSample(e.target.value)} /></label>
        <label className="block text-sm">Duration (days)<input aria-label="Duration" inputMode="numeric" className={input} value={duration} onChange={(e) => setDuration(e.target.value)} /></label>
        <label className="block text-sm sm:col-span-2">Stopping rules<textarea aria-label="Stopping rules" className={input} value={stopping} onChange={(e) => setStopping(e.target.value)} /></label>
      </div>
      <button type="button" onClick={save} disabled={busy || name.trim() === ""} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">{busy ? "Saving..." : "Save draft"}</button>
    </section>
  );
}

function ExperimentCard({ clientId, e, canWrite, onChanged }: { clientId: string; e: ExperimentRow; canWrite: boolean; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  async function act(path: "start" | "cancel") {
    setBusy(true); setErr(null);
    try {
      const r = await post(`/api/clients/${clientId}/experiments/${e.id}/${path}`, "POST");
      if (!r.ok) throw new Error(r.body.error ?? "That did not work.");
      onChanged();
    } catch (x) {
      setErr(x instanceof Error ? x.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <article className="space-y-2 rounded border p-3 text-sm" aria-label={e.name}>
      <div className="flex flex-wrap items-center gap-2">
        <b>{e.name}</b>
        <span className={`rounded px-2 py-0.5 text-xs ${STATUS_STYLE[e.status]}`}>{e.status}</span>
        {e.latest_verdict && <span className={`rounded px-2 py-0.5 text-xs ${VERDICT_STYLE[e.latest_verdict]}`}>{VERDICT_LABEL[e.latest_verdict]}</span>}
        <span className="text-gray-600">{METRIC_LABEL[e.primary_metric] ?? "No metric yet"}</span>
        {e.start_date && <span className="text-gray-600">started {e.start_date}</span>}
      </div>
      {e.hypothesis && <p className="text-gray-700">{e.hypothesis}</p>}
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-rose-800">{err}</p>}
      {canWrite && (
        <div className="flex flex-wrap gap-2">
          {e.status === "draft" && <button type="button" disabled={busy} onClick={() => act("start")} className="rounded border px-2 py-1 text-xs disabled:opacity-50">Start</button>}
          {(e.status === "draft" || e.status === "running") && <button type="button" disabled={busy} onClick={() => act("cancel")} className="rounded border px-2 py-1 text-xs disabled:opacity-50">Cancel</button>}
          {e.status === "running" && <button type="button" onClick={() => setOpen((o) => !o)} className="rounded border px-2 py-1 text-xs">{open ? "Hide results form" : "Record results"}</button>}
        </div>
      )}
      {open && e.status === "running" && <OutcomeForm clientId={clientId} e={e} onDone={() => { setOpen(false); onChanged(); }} />}
      {(e.status === "concluded" || e.status === "running") && <Outcomes clientId={clientId} id={e.id} />}
    </article>
  );
}

function OutcomeForm({ clientId, e, onDone }: { clientId: string; e: ExperimentRow; onDone: () => void }) {
  const kind = metricKind(e.primary_metric);
  const [f, setF] = useState({ cn: "", cc: "", cs: "", cv: "", tn: "", tc: "", ts: "", tv: "", notes: "" });
  const [guards, setGuards] = useState<Record<string, { c: string; t: string }>>({});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (ev: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: ev.target.value }));
  const num = (s: string) => (s.trim() === "" ? undefined : Number(s));
  async function save() {
    setBusy(true); setErr(null);
    try {
      const arm = (n: string, c: string, s: string, v: string) => ({ n: Number(n), conversions: Number(c), ...(num(s) !== undefined ? { spend: num(s) } : {}), ...(num(v) !== undefined ? { value: num(v) } : {}) });
      const body = {
        control: arm(f.cn, f.cc, f.cs, f.cv), treatment: arm(f.tn, f.tc, f.ts, f.tv),
        guardrails: e.guardrails.map((g) => ({ name: g.name, control: Number(guards[g.name]?.c), treatment: Number(guards[g.name]?.t) })),
        ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
      };
      const r = await post(`/api/clients/${clientId}/experiments/${e.id}/outcomes`, "POST", body);
      if (!r.ok) throw new Error(r.body.error ?? "Could not record the results.");
      onDone();
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Could not record the results.");
    } finally {
      setBusy(false);
    }
  }
  const field = (label: string, k: keyof typeof f) => (
    <label className="block text-xs">{label}<input aria-label={label} inputMode="decimal" className={input} value={f[k]} onChange={set(k)} /></label>
  );
  return (
    <div className="space-y-2 rounded bg-gray-50 p-3">
      <p className="text-gray-600">Enter the totals for each side. The verdict is worked out on the server.</p>
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-rose-800">{err}</p>}
      <div className="grid gap-2 sm:grid-cols-4">
        {field("Control sample", "cn")}{field("Control results", "cc")}
        {kind !== "rate" && <>{field("Control spend", "cs")}</>}
        {kind === "ratio" && field("Control revenue", "cv")}
        {field("Treatment sample", "tn")}{field("Treatment results", "tc")}
        {kind !== "rate" && <>{field("Treatment spend", "ts")}</>}
        {kind === "ratio" && field("Treatment revenue", "tv")}
      </div>
      {e.guardrails.map((g) => (
        <div key={g.name} className="grid gap-2 sm:grid-cols-4">
          <label className="block text-xs">{g.name} (control)<input aria-label={`${g.name} control`} inputMode="decimal" className={input} value={guards[g.name]?.c ?? ""} onChange={(ev) => setGuards((p) => ({ ...p, [g.name]: { c: ev.target.value, t: p[g.name]?.t ?? "" } }))} /></label>
          <label className="block text-xs">{g.name} (treatment)<input aria-label={`${g.name} treatment`} inputMode="decimal" className={input} value={guards[g.name]?.t ?? ""} onChange={(ev) => setGuards((p) => ({ ...p, [g.name]: { c: p[g.name]?.c ?? "", t: ev.target.value } }))} /></label>
        </div>
      ))}
      <label className="block text-xs">Notes<input aria-label="Notes" className={input} value={f.notes} onChange={set("notes")} /></label>
      <button type="button" onClick={save} disabled={busy} className="rounded bg-black px-3 py-1 text-xs text-white disabled:opacity-50">{busy ? "Saving..." : "Record and conclude"}</button>
    </div>
  );
}

function Outcomes({ clientId, id }: { clientId: string; id: string }) {
  const { data } = useApi<ExperimentDetailResponse>(`/api/clients/${clientId}/experiments/${id}`, "Could not load results.");
  const rows: OutcomeRow[] = data?.outcomes ?? [];
  if (rows.length === 0) return null;
  const o = rows[rows.length - 1];
  const a = o.analysis;
  return (
    <div className="space-y-1 rounded bg-gray-50 p-3" aria-label="Latest result">
      <p><span className={`rounded px-2 py-0.5 text-xs ${VERDICT_STYLE[o.verdict]}`}>{VERDICT_LABEL[o.verdict]}</span>{a.relative_change_pct !== null && ` ${a.relative_change_pct > 0 ? "+" : ""}${a.relative_change_pct.toFixed(1)}% vs control`}{a.p_value !== null && ` (p = ${a.p_value.toFixed(3)})`}</p>
      {a.reasons.length > 0 && <ul className="list-disc pl-5 text-gray-700">{a.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
      <p className="text-xs text-gray-600">{a.caveat}</p>
    </div>
  );
}

function Lessons({ clientId, d, experiments, onChanged }: { clientId: string; d: LessonsResponse; experiments: ExperimentRow[]; onChanged: () => void }) {
  const [expId, setExpId] = useState("");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const eligible = experiments.filter((e) => e.status === "concluded" && !d.lessons.some((l) => l.experiment_id === e.id && l.status !== "rejected"));
  async function propose() {
    setBusy(true); setErr(null);
    try {
      const r = await post(`/api/clients/${clientId}/lessons`, "POST", { experiment_id: expId, lesson: text });
      if (!r.ok) throw new Error(r.body.error ?? "Could not propose the lesson.");
      setText(""); setExpId(""); onChanged();
    } catch (x) {
      setErr(x instanceof Error ? x.message : "Could not propose the lesson.");
    } finally {
      setBusy(false);
    }
  }
  async function review(l: LessonRow, action: "promote" | "reject") {
    setBusy(true); setErr(null);
    try {
      const r = await post(`/api/clients/${clientId}/lessons/${l.id}/${action}`, "POST");
      if (!r.ok) throw new Error(r.body.error ?? "That did not work.");
      onChanged();
    } catch (x) {
      setErr(x instanceof Error ? x.message : "That did not work.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <section aria-label="Playbook" className="space-y-2">
      <h2 className="font-medium">Playbook</h2>
      <p className="text-sm text-gray-600">Lessons stay inside this client. A lesson only joins the playbook after an owner or manager approves it. Playbook version: {d.playbook_version}.</p>
      {err && <p role="alert" className="rounded bg-red-50 p-2 text-sm text-rose-800">{err}</p>}
      {d.lessons.length === 0 && <p className="rounded border p-3 text-sm text-gray-600">No lessons yet.</p>}
      {d.lessons.map((l) => (
        <div key={l.id} className="space-y-1 rounded border p-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded px-2 py-0.5 text-xs ${VERDICT_STYLE[l.verdict]}`}>{VERDICT_LABEL[l.verdict]}</span>
            <span className="text-gray-600">{l.experiment_name}</span>
            <span className="rounded bg-gray-100 px-2 py-0.5 text-xs">{l.status}{l.version ? ` v${l.version}` : ""}</span>
          </div>
          <p>{l.lesson}</p>
          {d.can_review && l.status === "proposed" && (
            <div className="flex gap-2">
              <button type="button" disabled={busy} onClick={() => review(l, "promote")} className="rounded border px-2 py-1 text-xs disabled:opacity-50">Add to playbook</button>
              <button type="button" disabled={busy} onClick={() => review(l, "reject")} className="rounded border px-2 py-1 text-xs disabled:opacity-50">Reject</button>
            </div>
          )}
        </div>
      ))}
      {d.can_write && eligible.length > 0 && (
        <div className="space-y-2 rounded border p-3">
          <p className="text-sm font-medium">Propose a lesson</p>
          <select aria-label="Experiment" className={input} value={expId} onChange={(e) => setExpId(e.target.value)}>
            <option value="">Choose a finished experiment</option>
            {eligible.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
          </select>
          <textarea aria-label="Lesson" className={input} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="button" disabled={busy || !expId || text.trim().length < 5} onClick={propose} className="rounded bg-black px-3 py-1 text-sm text-white disabled:opacity-50">Propose lesson</button>
        </div>
      )}
    </section>
  );
}
