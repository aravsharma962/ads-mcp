import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { baselineFromData } from "@/lib/growth/baseline";
import { checkFeasibility, forecast } from "@/lib/growth/forecast";
import { loadLatestGoal } from "@/lib/growth/store";
import { advise } from "@/lib/growth/strategy";
import type { GrowthForecastResponse } from "@/lib/growth/types";

type Ctx = { params: Promise<{ clientId: string }> };

const LIMITS = [
  "Forecasts are scenarios built from your own recent numbers and stated assumptions. They are not promises.",
  "Budget growth and business growth are different: more spend only helps if the sales process can handle more leads.",
  "Results are credited late, so judge every change only after the attribution window has passed.",
  "This page only advises. It never changes anything in Meta. Changes go through the Approvals tab.",
];

/** Read only. Recomputes everything from fresh data on every call. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const { goal } = await loadLatestGoal(a.db, client.id);
  let data;
  try {
    data = await loadActionsData(a, client);
  } catch (e) {
    return hubFailure(e);
  }
  const baseline = baselineFromData(data, client.business_type);
  const config = goal ? { multiplier: goal.multiplier, objective: goal.objective, horizon_days: goal.horizon_days, max_spend: goal.max_spend, target_cpa: goal.target_cpa, min_roas: goal.min_roas, risk: goal.risk, capacity_per_month: goal.capacity_per_month } : null;
  const fc = config ? forecast(baseline, config) : null;
  const body: GrowthForecastResponse = {
    goal, baseline, forecast: fc, currency: data.currency, ad_account: data.adAccount, limits: LIMITS,
    feasibility: config && fc ? checkFeasibility(baseline, config, fc) : null,
    strategies: config ? advise({ actions: data.actions, baseline, config, forecast: fc, dataFresh: true }) : [],
  };
  return json(body);
}
