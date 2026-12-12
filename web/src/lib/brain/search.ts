import { MAX_QUERY, SEARCH_LIMIT, type ChunkHit, type SearchResult } from "./types";
import { normalizeText } from "./text";
import type { BrainDeps } from "./store";

export class BrainSearchError extends Error {
  constructor() { super("Search is unavailable right now."); this.name = "BrainSearchError"; }
}

const RRF_K = 60;
const EXCERPT_MAX = 600;

function excerptOf(content: string): string {
  const t = content.trim();
  if (t.length <= EXCERPT_MAX) return t;
  const cut = t.slice(0, EXCERPT_MAX);
  const ws = cut.search(/\s\S*$/);
  return (ws > EXCERPT_MAX * 0.6 ? cut.slice(0, ws) : cut).replace(/[\ud800-\udbff]$/, "").trimEnd() + "…";
}

/**
 * Hybrid retrieval. Keyword search always runs; meaning-based search is added when embeddings are configured.
 * The two ranked lists are merged by reciprocal rank fusion. Whatever the store returns is checked again here:
 * wrong tenant, another client's source, or a source that is not approved is dropped.
 */
export async function searchBrain(
  deps: Pick<BrainDeps, "store" | "embedder">,
  input: { tenantId: string; clientId: string; query: string; limit?: number },
): Promise<{ results: SearchResult[]; semantic: boolean }> {
  const query = normalizeText(input.query).replace(/\s+/g, " ").slice(0, MAX_QUERY);
  const limit = Math.min(Math.max(Math.floor(input.limit ?? SEARCH_LIMIT), 1), 20);
  if (query.length === 0) return { results: [], semantic: false };
  const fetchN = Math.min(limit * 3, 50);

  const semanticList = (async (): Promise<ChunkHit[] | null> => {
    if (!deps.embedder.available) return null;
    try {
      const [vec] = await deps.embedder.embed([query]);
      return await deps.store.matchChunks({ tenantId: input.tenantId, clientId: input.clientId, embedding: vec, limit: fetchN });
    } catch {
      return null;   // keyword search still answers
    }
  })();
  let keyword: ChunkHit[];
  try {
    keyword = await deps.store.searchChunks({ tenantId: input.tenantId, clientId: input.clientId, query, limit: fetchN });
  } catch {
    throw new BrainSearchError();
  }
  const sem = await semanticList;

  const allowed = (h: ChunkHit) =>
    h.tenant_id === input.tenantId && (h.client_id === null || h.client_id === input.clientId) && h.review_status === "approved";
  const scores = new Map<string, number>();
  const hits = new Map<string, ChunkHit>();
  for (const list of [sem ?? [], keyword]) {
    list.filter(allowed).forEach((h, rank) => {
      scores.set(h.chunk_id, (scores.get(h.chunk_id) ?? 0) + 1 / (RRF_K + rank + 1));
      if (!hits.has(h.chunk_id)) hits.set(h.chunk_id, h);
    });
  }
  const seen = new Set<string>();
  const results: SearchResult[] = [];
  for (const [id, h] of [...hits].sort((a, b) => scores.get(b[0])! - scores.get(a[0])! || a[1].source_id.localeCompare(b[1].source_id) || a[1].ord - b[1].ord)) {
    const key = `${h.source_id}:${h.ord}`;
    if (seen.has(key)) continue;
    seen.add(key);
    results.push({
      chunk_id: id, source_id: h.source_id, ord: h.ord, excerpt: excerptOf(h.content), score: Math.round(scores.get(id)! * 10_000) / 10_000,
      citation: {
        source_id: h.source_id, title: h.title, original_url: h.original_url, author: h.author, published_at: h.published_at,
        retrieved_at: h.retrieved_at, version: h.version, collection: h.collection, review_status: h.review_status,
      },
    });
    if (results.length >= limit) break;
  }
  return { results, semantic: sem !== null };
}
