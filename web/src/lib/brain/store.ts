import type { ChunkHit, ChunkInsert, Collection, SourceKind, SourceRow } from "./types";

/** All database access for the Brain goes through this interface, so tests can inject a fake. Every method takes the tenant. */
export type Scope = { tenantId: string; clientId: string | null };

export type NewSource = {
  tenant_id: string; client_id: string | null; collection: Collection; title: string; kind: SourceKind;
  original_url: string | null; author: string | null; published_at: string | null; content_hash: string;
  rights: string | null; created_by: string | null;
};
export type SourcePatch = Partial<Pick<SourceRow, "status" | "error" | "chunk_count" | "review_status" | "deleted_at">>;

export class DuplicateSourceError extends Error {
  constructor() { super("duplicate source"); this.name = "DuplicateSourceError"; }
}

export interface BrainStore {
  /** A non-deleted source with this hash in exactly this scope (tenant-wide when clientId is null). */
  findByHash(scope: Scope, hash: string): Promise<SourceRow | null>;
  /** Throws DuplicateSourceError when the same hash already exists in the scope. */
  insertSource(row: NewSource): Promise<SourceRow>;
  updateSource(tenantId: string, id: string, patch: SourcePatch): Promise<SourceRow | null>;
  insertChunks(rows: ChunkInsert[]): Promise<void>;
  deleteChunks(tenantId: string, sourceId: string): Promise<void>;
  /** Sources of this client plus tenant-wide ones, newest first, never deleted ones. */
  listSources(tenantId: string, clientId: string): Promise<SourceRow[]>;
  /** One source visible to this client (its own or tenant-wide). Null otherwise. */
  getSource(tenantId: string, clientId: string, id: string): Promise<SourceRow | null>;
  previewChunks(tenantId: string, sourceId: string, n: number): Promise<string[]>;
  matchChunks(p: { tenantId: string; clientId: string; embedding: number[]; limit: number }): Promise<ChunkHit[]>;
  searchChunks(p: { tenantId: string; clientId: string; query: string; limit: number }): Promise<ChunkHit[]>;
}

export interface Embedder {
  /** False when no embedding provider is configured: the Brain then works with keyword search only. */
  available: boolean;
  /** One vector of EMBED_DIMS numbers per input text, in order. Throws on any provider problem. */
  embed(texts: string[]): Promise<number[][]>;
}

export type FetchedPage = { url: string; status: number; contentType: string; text: string };
export type BrainDeps = { store: BrainStore; embedder: Embedder; fetchUrl: (url: string) => Promise<FetchedPage> };
