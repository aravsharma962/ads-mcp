import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { getAsset, getChain, insertAsset, planEdit, planStatusChange, setAssetStatus } from "@/lib/creative/assets";
import { POLICY_NOTE } from "@/lib/creative/policy";

type Ctx = { params: Promise<{ clientId: string; assetId: string }> };

/** Full version history of one text, newest first. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client || !UUID_RE.test(p.assetId)) return notFound();
  const asset = await getAsset(a.db, a.ctx.tenantId, client.id, p.assetId);
  if (!asset) return notFound();
  return json({ versions: await getChain(a.db, a.ctx.tenantId, client.id, asset.root_id), policy_note: POLICY_NOTE });
}

const Body = z.object({
  content: z.string().max(5000).optional(),
  angle: z.string().max(200).nullish(),
  status: z.string().max(20).optional(),
  acknowledge_review: z.boolean().optional(),
}).refine((b) => (b.content !== undefined) !== (b.status !== undefined), { message: "Send either new text or a new status." });

/** Editing text makes a new draft version. A status change touches only the newest version. */
export async function PATCH(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const p = await params;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, p.clientId);
  if (!client || !UUID_RE.test(p.assetId)) return notFound();
  const row = await getAsset(a.db, a.ctx.tenantId, client.id, p.assetId);
  if (!row) return notFound();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send either new text or a new status." }, 400);
  const chain = await getChain(a.db, a.ctx.tenantId, client.id, row.root_id);
  const latest = chain.reduce((m, r) => (r.version > m.version ? r : m), row);
  const svc = createServiceClient();

  if (parsed.data.content !== undefined) {
    if (latest.id !== row.id) return json({ error: "A newer version exists. Edit the newest version instead." }, 409);
    const plan = planEdit(a.ctx.role, latest, { content: parsed.data.content, angle: parsed.data.angle });
    if (!plan.ok) return json({ error: plan.error }, plan.status);
    const r = await insertAsset(svc, { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }, plan.row);
    if (!r.ok) return json({ error: r.error }, r.status);
    return json({ asset: r.value, policy_note: POLICY_NOTE }, 201);
  }
  const plan = planStatusChange(a.ctx.role, row, { status: parsed.data.status!, acknowledge_review: parsed.data.acknowledge_review }, { isLatest: latest.id === row.id });
  if (!plan.ok) return json({ error: plan.error }, plan.status);
  const r = await setAssetStatus(svc, a.ctx.tenantId, client.id, row.id, plan.status);
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ asset: r.value, policy_note: POLICY_NOTE });
}
