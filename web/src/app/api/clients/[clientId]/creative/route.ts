import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { ASSET_KINDS, insertAsset, listLatestAssets, planCreate } from "@/lib/creative/assets";
import { POLICY_NOTE } from "@/lib/creative/policy";
import { aiConfigured } from "@/lib/competitors/ai";

type Ctx = { params: Promise<{ clientId: string }> };

const Body = z.object({ kind: z.enum(ASSET_KINDS), content: z.string().max(5000), angle: z.string().max(200).nullish(), ad_id: z.string().max(200).nullish() });

/** Any member can read the library (latest version of each text). */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const assets = await listLatestAssets(a.db, a.ctx.tenantId, client.id);
  return json({ assets, ai_available: aiConfigured(), policy_note: POLICY_NOTE });
}

export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send a type and the text." }, 400);
  const plan = planCreate(a.ctx.role, parsed.data);
  if (!plan.ok) return json({ error: plan.error }, plan.status);
  const r = await insertAsset(createServiceClient(), { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, plan.row);
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ asset: r.value, policy_note: POLICY_NOTE }, 201);
}
