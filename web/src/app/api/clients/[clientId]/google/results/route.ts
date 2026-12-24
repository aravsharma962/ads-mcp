import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { googleFailure, loadGoogle } from "@/lib/google/load";
import { validateRange } from "@/lib/performance";
import { createLimiter } from "@/lib/ratelimit";

type Ctx = { params: Promise<{ clientId: string }> };
// Google allows a limited number of requests a day for the whole platform.
const perTenant = createLimiter({ limit: 60, windowMs: 10 * 60_000 });

/** Any member. Google Ads numbers for the chosen days. Reads only. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const q = new URL(request.url).searchParams;
  const range = validateRange(q.get("from"), q.get("to"));
  if (!range) return json({ error: "Choose a period of 1 to 366 days." }, 400);
  if (!perTenant.hit(a.ctx.tenantId)) return json({ error: "That was a lot of requests. Wait a few minutes, then try again." }, 429);
  try {
    return json({ results: await loadGoogle(a, client, range) });
  } catch (e) {
    return googleFailure(e, "Could not load the Google Ads numbers right now. Try again in a moment.");
  }
}
