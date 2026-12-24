import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { hubFailure } from "@/lib/actions/data";
import { loadReport } from "@/lib/reports/load";

type Ctx = { params: Promise<{ clientId: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  try {
    return json(await loadReport(a, client));
  } catch (e) {
    return hubFailure(e);
  }
}
