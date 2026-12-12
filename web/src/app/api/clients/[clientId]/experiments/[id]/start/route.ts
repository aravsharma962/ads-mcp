import { json, notFound } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { guard, isUuid } from "@/lib/experiments/http";
import { startExperiment } from "@/lib/experiments/store";

type Ctx = { params: Promise<{ clientId: string; id: string }> };

/** Moves a complete draft to running. Registry only: nothing is changed in Meta. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: true, cap: "write_experiments" });
  if (g instanceof Response) return g;
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const r = await startExperiment(createServiceClient(), g.client.id, id, new Date());
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ experiment: r.experiment });
}
