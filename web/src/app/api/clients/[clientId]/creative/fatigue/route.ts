import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { hubFailure, loadActionsData } from "@/lib/actions/data";
import { computeFatigue } from "@/lib/creative/fatigue";

type Ctx = { params: Promise<{ clientId: string }> };

/** Read only. Uses the same performance signals as Actions; changes nothing and calls no Meta write tool. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  try {
    const d = await loadActionsData(a, client);
    return json({ ad_account: d.adAccount, ads: computeFatigue(d.actions) });
  } catch (e) {
    return hubFailure(e);
  }
}
