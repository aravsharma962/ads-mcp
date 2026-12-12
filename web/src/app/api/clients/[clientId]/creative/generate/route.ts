import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { getProvider } from "@/lib/ai";
import { aiConfigured } from "@/lib/competitors/ai";
import { GenerateBody, generateVariants } from "@/lib/creative/generate";
import { insertAsset } from "@/lib/creative/assets";
import { POLICY_NOTE } from "@/lib/creative/policy";
import { assertWithinCap, recordUsage } from "@/lib/usage";

type Ctx = { params: Promise<{ clientId: string }> };
const burst = createLimiter({ limit: 6, windowMs: 60_000 });

/** AI copy ideas, saved as DRAFTS with policy notes. Nothing is approved or published automatically. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "write_creative")) return json({ error: "Your role cannot create creative text." }, 403);
  const parsed = GenerateBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Describe the offer in 10 to 1500 characters and pick a type." }, 400);
  if (!aiConfigured()) return json({ error: "AI is not set up for this workspace. You can still write texts by hand." }, 409);
  if (!burst.hit(client.id)) return json({ error: "Too many requests. Wait a minute and try again." }, 429);
  try { await assertWithinCap(a.ctx.tenantId); } catch { return json({ error: "The monthly AI limit is used up." }, 429); }

  let result;
  try {
    result = await generateVariants(getProvider(), parsed.data);
  } catch {
    return json({ error: "The AI service could not answer right now." }, 502);
  }
  const svc = createServiceClient();
  try { await recordUsage({ tenantId: a.ctx.tenantId, userId: a.ctx.userId, provider: result.provider, tokensIn: result.tokensIn, tokensOut: result.tokensOut }, { db: svc }); } catch { /* must not lose the drafts */ }
  if (result.variants.length === 0) return json({ error: "The AI did not return usable text. Try rewording the offer." }, 502);

  const assets = [];
  for (const v of result.variants) {
    const r = await insertAsset(svc, { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, {
      kind: parsed.data.kind, content: v.content, angle: v.angle, status: "draft", version: 1, parent_id: null, root_id: null, ad_id: null, policy_flags: v.policy_flags,
    });
    if (r.ok) assets.push(r.value);
  }
  return json({ assets, dropped: result.dropped, policy_note: POLICY_NOTE }, 201);
}
