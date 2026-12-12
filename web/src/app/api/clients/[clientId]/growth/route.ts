import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { baselineFromData } from "@/lib/growth/baseline";
import { loadLatestGoal, saveGoal } from "@/lib/growth/store";
import { GrowthConfigSchema, type GrowthResponse } from "@/lib/growth/types";

type Ctx = { params: Promise<{ clientId: string }> };

/** Any member can read the current goal. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const { goal, versions } = await loadLatestGoal(a.db, client.id);
  const body: GrowthResponse = { goal, versions, can_edit: can(a.ctx.role, "edit_profile") };
  return json(body);
}

/** Saves a new goal version. The baseline is measured here from real data; nothing numeric is trusted from the browser except the goal itself. */
export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "edit_profile")) return json({ error: "Only the agency owner or a manager can change the growth goal." }, 403);
  const parsed = GrowthConfigSchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the goal: pick 2X, 5X, 10X or 20X, a horizon of 7 to 365 days, and positive spend limits." }, 400);
  let data;
  try {
    data = await loadActionsData(a, client);
  } catch (e) {
    return hubFailure(e);
  }
  const r = await saveGoal(createServiceClient(), {
    tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId, config: parsed.data, baseline: baselineFromData(data, client.business_type),
  });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ goal: r.goal }, 201);
}
