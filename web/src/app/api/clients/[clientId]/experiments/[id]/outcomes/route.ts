import { json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { guard, isUuid } from "@/lib/experiments/http";
import { recordOutcome } from "@/lib/experiments/store";
import { OutcomeBodySchema } from "@/lib/experiments/types";

type Ctx = { params: Promise<{ clientId: string; id: string }> };

/** Records and analyses one outcome. The analysis is computed here from the numbers; the browser never sends a verdict. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: true, cap: "write_experiments" });
  if (g instanceof Response) return g;
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const parsed = OutcomeBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the numbers: sample sizes and conversions must be whole numbers, and spend and revenue cannot be negative." }, 400);
  const r = await recordOutcome(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, id, userId: g.a.ctx.userId, body: parsed.data, now: new Date() });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ outcome: r.outcome, experiment: r.experiment }, 201);
}
