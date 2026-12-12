import type { SupabaseClient } from "@supabase/supabase-js";
import { UUID_RE } from "@/lib/api";
import { DuplicateSourceError, type BrainStore } from "./store";
import type { ChunkHit, SourceRow } from "./types";

/**
 * BrainStore on a service-role Supabase client. The service role bypasses RLS, so EVERY query here filters by
 * tenant itself. Errors are replaced by a generic one: no SQL text, table names or keys ever leave this file.
 */
const fail = (): never => { throw new Error("brain store error"); };
const must = (id: string) => { if (!UUID_RE.test(id)) fail(); return id; };

export function createSupabaseBrainStore(db: SupabaseClient): BrainStore {
  return {
    async findByHash(scope, hash) {
      must(scope.tenantId);
      let q = db.from("brain_sources").select("*").eq("tenant_id", scope.tenantId).eq("content_hash", hash).is("deleted_at", null);
      q = scope.clientId === null ? q.is("client_id", null) : q.eq("client_id", must(scope.clientId));
      const { data, error } = await q.maybeSingle();
      if (error) fail();
      return (data as SourceRow | null) ?? null;
    },
    async insertSource(row) {
      must(row.tenant_id);
      const { data, error } = await db.from("brain_sources").insert(row).select("*").single();
      if (error) {
        if (error.code === "23505") throw new DuplicateSourceError();
        fail();
      }
      return data as SourceRow;
    },
    async updateSource(tenantId, id, patch) {
      must(tenantId); must(id);
      const { data, error } = await db.from("brain_sources").update(patch).eq("id", id).eq("tenant_id", tenantId).select("*").maybeSingle();
      if (error) fail();
      return (data as SourceRow | null) ?? null;
    },
    async insertChunks(rows) {
      if (rows.length === 0) return;
      for (const r of rows) must(r.tenant_id);
      const { error } = await db.from("brain_chunks").insert(rows);
      if (error) fail();
    },
    async deleteChunks(tenantId, sourceId) {
      must(tenantId); must(sourceId);
      const { error } = await db.from("brain_chunks").delete().eq("source_id", sourceId).eq("tenant_id", tenantId);
      if (error) fail();
    },
    async listSources(tenantId, clientId) {
      must(tenantId); must(clientId);
      const { data, error } = await db.from("brain_sources").select("*").eq("tenant_id", tenantId).is("deleted_at", null)
        .or(`client_id.is.null,client_id.eq.${clientId}`).order("created_at", { ascending: false }).limit(500);
      if (error) fail();
      return (data ?? []) as SourceRow[];
    },
    async getSource(tenantId, clientId, id) {
      must(tenantId); must(clientId); must(id);
      const { data, error } = await db.from("brain_sources").select("*").eq("id", id).eq("tenant_id", tenantId).is("deleted_at", null)
        .or(`client_id.is.null,client_id.eq.${clientId}`).maybeSingle();
      if (error) fail();
      return (data as SourceRow | null) ?? null;
    },
    async previewChunks(tenantId, sourceId, n) {
      must(tenantId); must(sourceId);
      const { data, error } = await db.from("brain_chunks").select("content, ord").eq("source_id", sourceId).eq("tenant_id", tenantId).order("ord", { ascending: true }).limit(n);
      if (error) fail();
      return ((data ?? []) as { content: string }[]).map((r) => r.content);
    },
    async matchChunks({ tenantId, clientId, embedding, limit }) {
      must(tenantId); must(clientId);
      const { data, error } = await db.rpc("match_brain_chunks", { p_tenant: tenantId, p_client: clientId, p_embedding: embedding, p_limit: limit });
      if (error) fail();
      return (data ?? []) as ChunkHit[];
    },
    async searchChunks({ tenantId, clientId, query, limit }) {
      must(tenantId); must(clientId);
      const { data, error } = await db.rpc("search_brain_chunks", { p_tenant: tenantId, p_client: clientId, p_query: query, p_limit: limit });
      if (error) fail();
      return (data ?? []) as ChunkHit[];
    },
  };
}
