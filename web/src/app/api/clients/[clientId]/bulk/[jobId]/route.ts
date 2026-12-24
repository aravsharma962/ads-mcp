import { json, readJson } from "@/lib/api";
import { NOT_READABLE, bulkGate } from "@/lib/bulk/http";
import { BulkPlan } from "@/lib/bulk/plan";
import { deleteDraft, jobView, loadJob, saveDraft } from "@/lib/bulk/store";
import type { JobResponse } from "@/lib/bulk/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; jobId: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const g = await bulkGate(request, params, false);
  if (g instanceof Response) return g;
  const r = await loadJob(g.a.db, { tenantId: g.a.ctx.tenantId, clientId: g.client.id }, (await params).jobId);
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: JobResponse = { job: jobView(r.value.job, r.value.items) };
  return json(body);
}

/** Replaces the plan of a draft. */
export async function PUT(request: Request, { params }: Ctx) {
  const g = await bulkGate(request, params, true);
  if (g instanceof Response) return g;
  const parsed = BulkPlan.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: NOT_READABLE }, 400);
  const r = await saveDraft(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id }, (await params).jobId, parsed.data, new Date());
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: JobResponse = { job: jobView(r.value, []) };
  return json(body);
}

export async function DELETE(request: Request, { params }: Ctx) {
  const g = await bulkGate(request, params, true);
  if (g instanceof Response) return g;
  const r = await deleteDraft(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id }, (await params).jobId);
  return r.ok ? json({ ok: true }) : json({ error: r.error }, r.status);
}
