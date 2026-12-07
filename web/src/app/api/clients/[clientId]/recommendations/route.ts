import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { recommend } from "@/lib/recommendations/recommend";
import { loadTouched } from "@/lib/recommendations/data";
import type { RecommendationsResponse } from "@/lib/recommendations/types";

type Ctx = { params: Promise<{ clientId: string }> };

/** Dry run only: reads performance and the change log, writes nothing, and never calls a Meta write tool. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  try {
    const d = await loadActionsData(a, client);
    const now = Date.now();
    const touched = await loadTouched(a.db, client.id, now);
    const body: RecommendationsResponse = { ...recommend({ actions: d.actions, rules: d.rules, touched, now }), ad_account: d.adAccount };
    return json(body);
  } catch (e) {
    return hubFailure(e);
  }
}
