import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { getBrainDeps } from "@/lib/brain/deps";
import { ingestSource, IngestError } from "@/lib/brain/ingest";
import { ingestLimiter } from "@/lib/brain/limits";
import { toView, viewerFor } from "@/lib/brain/access";
import { COLLECTIONS, type CreateSourceResponse, type SourcesResponse } from "@/lib/brain/types";

type Ctx = { params: Promise<{ clientId: string }> };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => { const t = new Date(`${d}T00:00:00Z`); return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === d; });
const common = {
  collection: z.enum(COLLECTIONS),
  title: z.string().max(400).optional(),
  author: z.string().max(400).optional(),
  published_at: isoDate.optional(),
  rights: z.string().max(1000).optional(),
  scope: z.enum(["client", "tenant"]).default("client"),
};
const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("text"), text: z.string().max(400_000), original_url: z.string().max(2000).regex(/^https?:\/\/\S+$/i).optional(), ...common }),
  z.object({ kind: z.literal("csv"), text: z.string().max(400_000), ...common }),
  z.object({ kind: z.literal("url"), url: z.string().min(1).max(2000), ...common }),
]);

/** Any member of the agency can read the list. */
export async function GET(_request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  const deps = getBrainDeps();
  let rows;
  try {
    rows = await deps.store.listSources(a.ctx.tenantId, client.id);
  } catch {
    return json({ error: "Could not load the Brain right now. Try again in a moment." }, 502);
  }
  const body: SourcesResponse = { sources: rows.map((r) => toView(r, a.ctx.userId)), viewer: viewerFor(a.ctx.role), semantic_available: deps.embedder.available };
  return json(body);
}

/** Owner or manager. Body: { kind: "text"|"csv"|"url", collection, ... }. New sources are pending until reviewed. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "write_brain")) return json({ error: "Only owners and managers can add sources." }, 403);
  if (!ingestLimiter.hit(a.ctx.userId)) return json({ error: "Too many sources added in a short time. Wait a minute and try again." }, 429);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the form and try again." }, 400);
  const b = parsed.data;
  if (b.scope === "tenant" && !can(a.ctx.role, "approve")) return json({ error: "Only the agency owner can add sources for all clients." }, 403);

  try {
    const r = await ingestSource(getBrainDeps(), {
      tenantId: a.ctx.tenantId, clientId: b.scope === "tenant" ? null : client.id, userId: a.ctx.userId, collection: b.collection, kind: b.kind,
      text: b.kind === "url" ? undefined : b.text, url: b.kind === "url" ? b.url : undefined,
      title: b.title, author: b.author ?? null, publishedAt: b.published_at ?? null, rights: b.rights ?? null,
      originalUrl: b.kind === "text" ? b.original_url ?? null : null,
    });
    const body: CreateSourceResponse = { source: toView(r.source, a.ctx.userId), semantic: r.semantic, ...(r.embeddingError ? { embedding_error: r.embeddingError } : {}) };
    return json(body, 201);
  } catch (e) {
    if (e instanceof IngestError) return json({ error: e.message, ...(e.existingId ? { existing_id: e.existingId } : {}) }, e.status);
    return json({ error: "Could not save this source. Try again." }, 500);
  }
}
