import { z } from "zod";
import { apiContext, getOwnedClient, json, notFound, readJson, type Api, type ClientRow } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { findAccounts, googleFailure } from "@/lib/google/load";
import { MAX_GOOGLE_ACCOUNTS, googleIds, linkAccount, unlinkAccount } from "@/lib/google/store";
import type { PickableAccount } from "@/lib/google/types";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };
const CustomerId = z.string().trim().transform((s) => s.replace(/-/g, "")).pipe(z.string().regex(/^\d{10}$/));
const Body = z.object({ customer_id: CustomerId }).strict();

async function owner(params: Ctx["params"]): Promise<{ a: Api; client: ClientRow } | Response> {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can choose Google Ads accounts." }, 403);
  if (isDemo(client)) return json({ error: DEMO_BLOCKED }, 409);
  return { a, client };
}

/** Owner only. Accounts the connected Google login can read. */
export async function GET(_req: Request, { params }: Ctx) {
  const o = await owner(params);
  if (o instanceof Response) return o;
  try {
    const [found, mine] = await Promise.all([findAccounts(o.a.ctx.tenantId, o.client), googleIds(o.a.db, o.client.id)]);
    const accounts: PickableAccount[] = found.accounts.map((f) => ({
      customer_id: f.customer_id, name: f.name, currency: f.currency, test: f.test, linked: mine.includes(f.customer_id), currency_ok: f.currency === o.client.currency.toUpperCase(),
    }));
    return json({ accounts, incomplete: found.incomplete });
  } catch (e) {
    return googleFailure(e, "Could not load the Google Ads accounts. Try again in a moment.");
  }
}

export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const o = await owner(params);
  if (o instanceof Response) return o;
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose a Google Ads account from the list." }, 400);
  try {
    const mine = await googleIds(o.a.db, o.client.id);
    if (mine.includes(parsed.data.customer_id)) return json({ error: "This account is already connected to this client." }, 409);
    if (mine.length >= MAX_GOOGLE_ACCOUNTS) return json({ error: `One client can have up to ${MAX_GOOGLE_ACCOUNTS} Google Ads accounts.` }, 409);
    // Looked up again on the server: the browser's word for name, currency or manager is never used.
    const found = (await findAccounts(o.a.ctx.tenantId, o.client)).accounts.find((f) => f.customer_id === parsed.data.customer_id);
    if (!found) return json({ error: "The connected Google login cannot open that account." }, 404);
    if (found.currency !== o.client.currency.toUpperCase()) return json({ error: `This account uses ${found.currency || "another currency"} but the client uses ${o.client.currency}. They must be the same.` }, 400);
    await linkAccount(createServiceClient(), o.client.id, found);
    return json({ account: { customer_id: found.customer_id, name: found.name, currency: found.currency } }, 201);
  } catch (e) {
    return googleFailure(e, "Could not connect the account. Try again in a moment.");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const o = await owner(params);
  if (o instanceof Response) return o;
  const id = CustomerId.safeParse(new URL(request.url).searchParams.get("customer_id") ?? "");
  try {
    if (!id.success || !(await googleIds(o.a.db, o.client.id)).includes(id.data)) return notFound();
    await unlinkAccount(createServiceClient(), o.client.id, id.data);
    return json({ ok: true });
  } catch (e) {
    return googleFailure(e, "Could not remove the account. Try again in a moment.");
  }
}
