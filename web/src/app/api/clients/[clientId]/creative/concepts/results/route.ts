import { json } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { gate } from "@/lib/creative/http";
import { listConcepts, listLinks } from "@/lib/creative/concept-store";
import { conceptResults } from "@/lib/creative/results";
import type { ConceptResultsResponse } from "@/lib/creative/concept-types";

type Ctx = { params: Promise<{ clientId: string }> };

/** Read only: cost against the target, added up per concept. */
export async function GET(request: Request, { params }: Ctx) {
  const g = await gate(request, params);
  if (g instanceof Response) return g;
  const [concepts, links] = await Promise.all([listConcepts(g.a.db, g.a.ctx.tenantId, g.client.id), listLinks(g.a.db, g.a.ctx.tenantId, g.client.id)]);
  if (!concepts.ok) return json({ error: concepts.error }, concepts.status);
  if (!links.ok) return json({ error: links.error }, links.status);
  const set_up = concepts.value !== null && links.value !== null;
  if (!set_up) {
    const body: ConceptResultsResponse = { set_up, ad_account: false, currency: g.client.currency, result_label: "result", limit: null, days: 7, results: [], unlinked: [] };
    return json(body);
  }
  try {
    const d = await loadActionsData(g.a, g.client);
    const body: ConceptResultsResponse = { set_up, ...conceptResults(g.client.business_type, d, concepts.value!.map((c) => c.id), links.value!) };
    return json(body);
  } catch (e) {
    return hubFailure(e);
  }
}
