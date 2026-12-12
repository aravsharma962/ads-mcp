import { json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { guard, isUuid } from "@/lib/experiments/http";
import { getExperiment, updateDraft } from "@/lib/experiments/store";
import { ExperimentPatchSchema, type ExperimentDetailResponse } from "@/lib/experiments/types";

type Ctx = { params: Promise<{ clientId: string; id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: false });
  if (g instanceof Response) return g;
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const r = await getExperiment(g.a.db, g.client.id, id);
  if (!r) return notFound();
  const body: ExperimentDetailResponse = r;
  return json(body);
}

export async function PATCH(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: true, cap: "write_experiments" });
  if (g instanceof Response) return g;
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const parsed = ExperimentPatchSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the experiment fields: every number must be in range." }, 400);
  const r = await updateDraft(createServiceClient(), g.client.id, id, parsed.data);
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ experiment: r.experiment });
}
