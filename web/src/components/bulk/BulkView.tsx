"use client";

import { useEffect, useState } from "react";
import { useApi } from "@/components/actions/useApi";
import { send } from "@/components/creative/send";
import { Problem, primary, quiet } from "@/components/creative/ui";
import { demoPlan } from "@/lib/bulk/demo";
import { firstPlan, type BulkObjective, type BulkPlan } from "@/lib/bulk/plan";
import type { JobResponse, JobSummary, JobView, JobsResponse } from "@/lib/bulk/types";
import BulkPlanner from "./BulkPlanner";
import RunView from "./RunView";

type Screen = { at: "list" } | { at: "plan"; id: string | null; plan: BulkPlan } | { at: "run"; job: JobView };
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" });
function stateText(j: JobSummary): string {
  const made = `${j.ads_done} of ${j.ads_total} ads made`;
  return { draft: `Draft, ${j.ads_total} ads planned`, running: `Not finished, ${made}`, stopped: `Stopped, ${made}`, done: `${j.ads_done} ads made, switched off`, cancelled: `Cancelled, ${made}` }[j.status];
}

export default function BulkView({ clientId, isOwner, plan, property = false, clinic = false, demo = false }: {
  clientId: string; isOwner: boolean; plan: { noun: string; target: number | null; objective: BulkObjective }; property?: boolean; clinic?: boolean; demo?: boolean;
}) {
  const [reload, setReload] = useState(0);
  const base = `/api/clients/${clientId}/bulk`;
  const { data, error, loading } = useApi<JobsResponse>(base, "Could not load the earlier runs.", reload);
  const [screen, setScreen] = useState<Screen | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [asked, setAsked] = useState<string | null>(null);
  const blank = () => ({ at: "plan" as const, id: null, plan: demo ? demoPlan(plan.target) : firstPlan(plan) });

  async function open(id: string) {
    setBusy(true); setErr(null);
    const r = await send<JobResponse>(`${base}/${id}`, "GET");
    setBusy(false);
    if (!r.ok) { setErr(r.error); setScreen((s) => s ?? { at: "list" }); return; }
    const job = r.data.job;
    setScreen(job.status === "draft" && isOwner ? { at: "plan", id: job.id, plan: job.plan } : { at: "run", job });
  }
  async function remove(id: string) {
    setBusy(true); setErr(null); setAsked(null);
    const r = await send(`${base}/${id}`, "DELETE");
    setBusy(false);
    if (r.ok) setReload((n) => n + 1); else setErr(r.error);
  }
  // First visit: go on with a run that is not finished, else straight to the plan when there is nothing to list.
  useEffect(() => {
    if (!data || screen) return;
    const running = data.jobs.find((j) => j.status === "running");
    if (running) void open(running.id);
    else setScreen(data.jobs.length === 0 && isOwner ? blank() : { at: "list" });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the list first arrives
  }, [data]);

  const toList = () => { setErr(null); setScreen({ at: "list" }); setReload((n) => n + 1); };
  if (error) return <Problem text={error} />;
  if (!data || !screen) return <p role="status" className="text-gray-600">{loading || busy || !err ? "Loading..." : err}</p>;
  if (screen.at === "run") {
    return <RunView key={screen.job.id} clientId={clientId} first={screen.job} isOwner={isOwner} writes={data.writes_enabled} onBack={toList}
      onEdit={(j) => setScreen({ at: "plan", id: j.id, plan: j.plan })} onCopy={(j) => setScreen({ at: "plan", id: null, plan: j.plan })} />;
  }
  if (screen.at === "plan") {
    return <BulkPlanner key={screen.id ?? "new"} clientId={clientId} noun={plan.noun} property={property} clinic={clinic} demo={demo} setUp={data.set_up} writes={data.writes_enabled}
      earlier={data.jobs} start={{ id: screen.id, plan: screen.plan }} onStarted={(job) => setScreen({ at: "run", job })} onBack={data.jobs.length > 0 ? toList : null} />;
  }
  return (
    <div className="max-w-3xl space-y-6">
      <div>
        <h2 className="text-balance text-3xl font-bold leading-[1.1] tracking-tight sm:text-[42px]">Make many ads at once</h2>
        <p className="mt-2 max-w-[58ch] text-[17px] text-gray-700">{isOwner ? "Pair your pictures with your texts and make all the ads in one go. They start switched off." : "Only the agency owner can plan and create ads in bulk. You can look at the earlier runs here."}</p>
      </div>
      {isOwner && <button type="button" className={primary} disabled={busy} onClick={() => setScreen(blank())}>New plan</button>}
      <Problem text={err} />
      {data.jobs.length === 0 ? <p className="text-gray-700">{data.set_up ? "There are no runs yet." : "This part is not set up yet. Ask the platform admin to run the database update 018_bulk_ads.sql."}</p> : (
        <ul aria-label="Earlier runs" className="border-t">
          {data.jobs.map((j) => (
            <li key={j.id} className="flex flex-wrap items-center gap-3 border-b py-3">
              <span className="min-w-0 flex-1 basis-56 break-words"><span className="block font-semibold">{j.name || "No name yet"}</span><span className="block text-sm text-gray-600">{stateText(j)}, {day(j.created_at)}</span></span>
              <button type="button" className={quiet} disabled={busy} aria-label={`Open ${j.name || "the draft without a name"}`} onClick={() => void open(j.id)}>Open</button>
              {isOwner && j.status === "draft" && (asked === j.id
                ? <button type="button" className={`${quiet} text-over-ink`} disabled={busy} onClick={() => void remove(j.id)}>Yes, delete</button>
                : <button type="button" className={quiet} disabled={busy} aria-label={`Delete the draft ${j.name}`} onClick={() => setAsked(j.id)}>Delete</button>)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
