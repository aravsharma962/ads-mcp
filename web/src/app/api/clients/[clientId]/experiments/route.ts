import { json, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { guard } from "@/lib/experiments/http";
import { createExperiment, listExperiments } from "@/lib/experiments/store";
import { ExperimentCreateSchema, type ExperimentsResponse } from "@/lib/experiments/types";

type Ctx = { params: Promise<{ clientId: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: false });
  if (g instanceof Response) return g;
  const body: ExperimentsResponse = {
    experiments: await listExperiments(g.a.db, g.client.id),
    can_write: can(g.a.ctx.role, "write_experiments"), can_review: can(g.a.ctx.role, "edit_profile"),
  };
  return json(body);
}

export async function POST(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: true, cap: "write_experiments" });
  if (g instanceof Response) return g;
  const parsed = ExperimentCreateSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the experiment: a name is required and every number must be in range." }, 400);
  const r = await createExperiment(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId, input: parsed.data });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ experiment: r.experiment }, 201);
}
