import { json, readJson } from "@/lib/api";
import { NOT_READABLE, bulkGate } from "@/lib/bulk/http";
import { BulkPlan } from "@/lib/bulk/plan";
import { createDraft, jobView, listJobs } from "@/lib/bulk/store";
import type { JobResponse, JobsResponse } from "@/lib/bulk/types";
import { isDemo } from "@/lib/demo/guard";
import { launchEnabled } from "@/lib/launch/launch";
import { createLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 20, windowMs: 60_000 });

export async function GET(request: Request, { params }: Ctx) {
  const g = await bulkGate(request, params, false);
  if (g instanceof Response) return g;
  const r = await listJobs(g.a.db, { tenantId: g.a.ctx.tenantId, clientId: g.client.id });
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: JobsResponse = { set_up: r.value !== null, jobs: r.value ?? [], writes_enabled: launchEnabled() && !isDemo(g.client) };
  return json(body);
}

/** Saves a new draft. Works while creating is switched off, and for the demo client: nothing leaves this app. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await bulkGate(request, params, true);
  if (g instanceof Response) return g;
  if (!burst.hit(g.client.id)) return json({ error: "Too many drafts in a short time. Wait a minute and try again." }, 429);
  const parsed = BulkPlan.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: NOT_READABLE }, 400);
  const r = await createDraft(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id }, g.a.ctx.userId, parsed.data, new Date());
  if (!r.ok) return json({ error: r.error }, r.status);
  const body: JobResponse = { job: jobView(r.value, []) };
  return json(body, 201);
}
