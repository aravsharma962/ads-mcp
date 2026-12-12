import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { getBrainDeps } from "@/lib/brain/deps";
import { mayManage, mayReview, toView } from "@/lib/brain/access";
import type { SourceResponse } from "@/lib/brain/types";

type Ctx = { params: Promise<{ clientId: string; id: string }> };

const Review = z.object({ review_status: z.enum(["approved", "rejected"]) });
const GENERIC = { error: "Could not complete that right now. Try again in a moment." };

/** Loads the tenant-checked client and the source (the client's own or agency-wide). Anything else is a plain 404. */
async function load(ctx: Ctx["params"]) {
  const { clientId, id } = await ctx;
  const a = await apiContext();
  if (a instanceof Response) return { res: a };
  const client = await getOwnedClient(a.db, a.ctx.tenantId, clientId);
  if (!client || !UUID_RE.test(id)) return { res: notFound() };
  const deps = getBrainDeps();
  const source = await deps.store.getSource(a.ctx.tenantId, client.id, id);
  if (!source) return { res: notFound() };
  return { a, client, deps, source };
}

export async function GET(_request: Request, { params }: Ctx) {
  try {
    const l = await load(params);
    if (l.res) return l.res;
    const preview = (await l.deps.store.previewChunks(l.a.ctx.tenantId, l.source.id, 3)).map((c) => (c.length > 300 ? `${c.slice(0, 300)}…` : c));
    const body: SourceResponse = { source: toView(l.source, l.a.ctx.userId), preview };
    return json(body);
  } catch {
    return json(GENERIC, 502);
  }
}

/** Approve or reject. Owner or manager; a manager cannot approve their own source; agency-wide sources are owner only. */
export async function PATCH(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  try {
    const l = await load(params);
    if (l.res) return l.res;
    const { a, deps, source } = l;
    if (!can(a.ctx.role, "write_brain")) return json({ error: "Only owners and managers can review sources." }, 403);
    if (!mayReview(a.ctx.role, a.ctx.userId, source)) {
      return json({ error: source.client_id === null ? "Only the agency owner can review sources shared with all clients." : "You cannot review your own source. Ask the agency owner or another manager." }, 403);
    }
    const parsed = Review.safeParse(await readJson(request));
    if (!parsed.success) return json({ error: "Send { \"review_status\": \"approved\" | \"rejected\" }." }, 400);
    if (parsed.data.review_status === "approved" && source.status !== "ready") {
      return json({ error: "This source is not ready (still processing or failed to save), so it cannot be approved." }, 409);
    }
    const updated = await deps.store.updateSource(a.ctx.tenantId, source.id, { review_status: parsed.data.review_status });
    if (!updated) return notFound();
    return json({ source: toView(updated, a.ctx.userId) });
  } catch {
    return json(GENERIC, 502);
  }
}

/** Owner or manager (owner only for agency-wide sources). Marks it deleted first, so it can never be cited again, then removes the text. */
export async function DELETE(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  try {
    const l = await load(params);
    if (l.res) return l.res;
    const { a, deps, source } = l;
    if (!can(a.ctx.role, "write_brain")) return json({ error: "Only owners and managers can delete sources." }, 403);
    if (!mayManage(a.ctx.role, source)) return json({ error: "Only the agency owner can delete sources shared with all clients." }, 403);
    await deps.store.updateSource(a.ctx.tenantId, source.id, { deleted_at: new Date().toISOString() });
    await deps.store.deleteChunks(a.ctx.tenantId, source.id);
    return json({ ok: true });
  } catch {
    return json(GENERIC, 502);
  }
}
