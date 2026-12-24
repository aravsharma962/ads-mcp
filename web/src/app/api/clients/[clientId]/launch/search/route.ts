import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { SearchQuery, search } from "@/lib/launch/lookup";
import { createLimiter } from "@/lib/ratelimit";

type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 40, windowMs: 60_000 });

/** Owner only. Looks up cities, states or interests in Meta. Reads only, so it works while creating is switched off. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can plan campaigns." }, 403);
  const parsed = SearchQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return json({ error: "Type 2 to 80 letters to search." }, 400);
  if (!burst.hit(a.ctx.tenantId)) return json({ error: "Too many searches. Wait a minute and try again." }, 429);
  const r = await search(a, client, parsed.data);
  return r.ok ? json({ items: r.items }) : json({ error: r.error }, r.status);
}
