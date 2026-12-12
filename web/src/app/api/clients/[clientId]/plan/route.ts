import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { PLANS, PLAN_KEYS, getPlan, type PlanResponse } from "@/lib/plans/plans";
import { planEnforced } from "@/lib/plans/enforce";
import { getUsage } from "@/lib/plans/usage";

type Ctx = { params: Promise<{ clientId: string }> };

/** Any member can see the agency's plan and usage. Read only: plan changes are made by the platform admin. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  try {
    const [plan, usage] = await Promise.all([getPlan(a.db, a.ctx.tenantId), getUsage(a.db, a.ctx.tenantId)]);
    const body: PlanResponse = {
      plan: { key: plan.plan, name: plan.name, price_inr_month: plan.price_inr_month, status: plan.status, period_end: plan.period_end, limits: plan.limits },
      usage, plans: PLAN_KEYS.map((k) => PLANS[k]), enforcement: planEnforced(), payments_connected: false,
    };
    return json(body);
  } catch {
    return json({ error: "Could not load the plan right now." }, 500);
  }
}
