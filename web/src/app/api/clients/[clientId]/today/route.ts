import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { writesEnabled } from "@/lib/actions/apply";
import { listDecisions } from "@/lib/decisions/store";
import { recommend } from "@/lib/recommendations/recommend";
import { loadTouched } from "@/lib/recommendations/data";
import { createServiceClient } from "@/lib/supabase/service";
import { buildToday } from "@/lib/today/build";

type Ctx = { params: Promise<{ clientId: string }> };

/** Everything the Today screen needs. Never calls a Meta write tool. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  try {
    const data = await loadActionsData(a, client);
    const now = new Date();
    const touched = await loadTouched(a.db, client.id, now.getTime());
    const { recommendations } = recommend({ actions: data.actions, rules: data.rules, touched, now: now.getTime() });
    const open = await listDecisions(createServiceClient(), client.id, { statuses: ["pending", "approved", "executing"], now });
    return json(buildToday({ type: client.business_type, data, recommendations, open, writesEnabled: client.is_demo === true || writesEnabled(), demo: client.is_demo === true, now }));
  } catch (e) {
    return hubFailure(e);
  }
}
