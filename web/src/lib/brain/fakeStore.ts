import { DuplicateSourceError, type BrainStore, type NewSource, type Scope, type SourcePatch } from "./store";
import type { ChunkHit, ChunkInsert, SourceRow } from "./types";

/**
 * In-memory BrainStore for tests. It applies the same visibility rules as the SQL functions
 * (tenant, client scope, not deleted, approved, ready), so tests can check isolation without a database.
 */
export function createFakeStore() {
  const sources: SourceRow[] = [];
  const chunks: ChunkInsert[] = [];
  let seq = 0;
  const calls = { insertChunks: 0, match: 0, search: 0 };
  const tokens = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const cos = (a: number[], b: number[]) => {
    let d = 0, x = 0, y = 0;
    for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
    return x && y ? d / Math.sqrt(x * y) : 0;
  };
  const visible = (s: SourceRow, tenantId: string, clientId: string) =>
    s.tenant_id === tenantId && (s.client_id === null || s.client_id === clientId) && s.deleted_at === null;
  const hit = (c: ChunkInsert, s: SourceRow, score: number): ChunkHit => ({
    chunk_id: `${s.id}:${c.ord}`, source_id: s.id, tenant_id: c.tenant_id, client_id: c.client_id, ord: c.ord, content: c.content, score,
    title: s.title, original_url: s.original_url, author: s.author, published_at: s.published_at, retrieved_at: s.retrieved_at,
    version: s.version, collection: s.collection, review_status: s.review_status,
  });
  const usable = (s: SourceRow) => s.review_status === "approved" && s.status === "ready";

  const store: BrainStore = {
    async findByHash(scope: Scope, hash) {
      return sources.find((s) => s.tenant_id === scope.tenantId && s.client_id === scope.clientId && s.content_hash === hash && s.deleted_at === null) ?? null;
    },
    async insertSource(row: NewSource) {
      if (sources.some((s) => s.tenant_id === row.tenant_id && s.client_id === row.client_id && s.content_hash === row.content_hash && s.deleted_at === null)) throw new DuplicateSourceError();
      const s: SourceRow = {
        ...row, id: `00000000-0000-4000-8000-${String(++seq).padStart(12, "0")}`, retrieved_at: new Date(1_700_000_000_000 + seq * 1000).toISOString(),
        version: 1, review_status: "pending", status: "processing", error: null, chunk_count: 0, created_at: new Date(1_700_000_000_000 + seq * 1000).toISOString(), deleted_at: null,
      };
      sources.push(s);
      return { ...s };
    },
    async updateSource(tenantId, id, patch: SourcePatch) {
      const s = sources.find((x) => x.id === id && x.tenant_id === tenantId);
      if (!s) return null;
      Object.assign(s, patch);
      return { ...s };
    },
    async insertChunks(rows) { calls.insertChunks++; chunks.push(...rows.map((r) => ({ ...r }))); },
    async deleteChunks(tenantId, sourceId) {
      for (let i = chunks.length - 1; i >= 0; i--) if (chunks[i].source_id === sourceId && chunks[i].tenant_id === tenantId) chunks.splice(i, 1);
    },
    async listSources(tenantId, clientId) {
      return sources.filter((s) => visible(s, tenantId, clientId)).sort((a, b) => (a.created_at < b.created_at ? 1 : -1)).map((s) => ({ ...s }));
    },
    async getSource(tenantId, clientId, id) {
      const s = sources.find((x) => x.id === id && visible(x, tenantId, clientId));
      return s ? { ...s } : null;
    },
    async previewChunks(tenantId, sourceId, n) {
      return chunks.filter((c) => c.source_id === sourceId && c.tenant_id === tenantId).sort((a, b) => a.ord - b.ord).slice(0, n).map((c) => c.content);
    },
    async matchChunks({ tenantId, clientId, embedding, limit }) {
      calls.match++;
      return chunks
        .filter((c) => c.embedding && c.tenant_id === tenantId && (c.client_id === null || c.client_id === clientId))
        .map((c) => ({ c, s: sources.find((x) => x.id === c.source_id)! }))
        .filter(({ s }) => s && visible(s, tenantId, clientId) && usable(s))
        .map(({ c, s }) => hit(c, s, cos(c.embedding!, embedding)))
        .sort((a, b) => b.score - a.score).slice(0, limit);
    },
    async searchChunks({ tenantId, clientId, query, limit }) {
      calls.search++;
      const q = new Set(tokens(query));
      return chunks
        .filter((c) => c.tenant_id === tenantId && (c.client_id === null || c.client_id === clientId))
        .map((c) => ({ c, s: sources.find((x) => x.id === c.source_id)!, n: tokens(c.content).filter((t) => q.has(t)).length }))
        .filter(({ s, n }) => n > 0 && s && visible(s, tenantId, clientId) && usable(s))
        .map(({ c, s, n }) => hit(c, s, n))
        .sort((a, b) => b.score - a.score).slice(0, limit);
    },
  };
  return { store, sources, chunks, calls };
}

/** Marks a source approved and ready, as the review flow does. */
export function approve(fake: ReturnType<typeof createFakeStore>, id: string) {
  const s = fake.sources.find((x) => x.id === id)!;
  s.review_status = "approved";
  s.status = "ready";
}
