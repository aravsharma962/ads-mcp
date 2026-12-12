import { describe, it, expect, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createSupabaseBrainStore } from "./supabaseStore";
import { DuplicateSourceError } from "./store";

const T = "11111111-1111-4111-8111-111111111111";
const C = "ca000000-0000-4000-8000-000000000001";
const S = "dddddddd-0000-4000-8000-000000000001";

/** A query builder that records every call and resolves to the given result, whatever the chain. */
function recorder(result: { data?: unknown; error?: { code?: string; message: string } | null } = { data: null, error: null }) {
  const log: { table?: string; rpc?: string; args?: unknown; calls: [string, unknown[]][] } [] = [];
  const mk = (entry: (typeof log)[number]) => {
    const proxy: any = new Proxy(() => {}, {
      get: (_t, k) => (k === "then" ? (res: (v: unknown) => unknown) => Promise.resolve({ data: result.data ?? null, error: result.error ?? null }).then(res) : (...args: unknown[]) => { entry.calls.push([String(k), args]); return proxy; }),
    });
    return proxy;
  };
  const db = {
    from: (table: string) => { const e = { table, calls: [] as [string, unknown[]][] }; log.push(e); return mk(e); },
    rpc: (rpc: string, args: unknown) => { const e = { rpc, args, calls: [] as [string, unknown[]][] }; log.push(e); return mk(e); },
  } as unknown as SupabaseClient;
  return { db, log };
}
const hasEq = (e: { calls: [string, unknown[]][] }, col: string, val: unknown) => e.calls.some(([m, a]) => m === "eq" && a[0] === col && a[1] === val);

describe("createSupabaseBrainStore", () => {
  it("filters every table query by tenant", async () => {
    const { db, log } = recorder({ data: [] });
    const s = createSupabaseBrainStore(db);
    await s.findByHash({ tenantId: T, clientId: C }, "h");
    await s.findByHash({ tenantId: T, clientId: null }, "h");
    await s.updateSource(T, S, { status: "ready" });
    await s.deleteChunks(T, S);
    await s.listSources(T, C);
    await s.getSource(T, C, S);
    await s.previewChunks(T, S, 3);
    expect(log).toHaveLength(7);
    for (const e of log) expect(hasEq(e, "tenant_id", T), `${e.table} ${JSON.stringify(e.calls.map((c) => c[0]))}`).toBe(true);
  });
  it("never reads deleted sources and scopes tenant-wide lookups to client_id is null", async () => {
    const { db, log } = recorder();
    const s = createSupabaseBrainStore(db);
    await s.findByHash({ tenantId: T, clientId: null }, "h");
    expect(log[0].calls.some(([m, a]) => m === "is" && a[0] === "client_id" && a[1] === null)).toBe(true);
    expect(log[0].calls.some(([m, a]) => m === "is" && a[0] === "deleted_at" && a[1] === null)).toBe(true);
    await s.listSources(T, C);
    expect(log[1].calls.some(([m, a]) => m === "or" && a[0] === `client_id.is.null,client_id.eq.${C}`)).toBe(true);
    await s.getSource(T, C, S);
    expect(log[2].calls.some(([m, a]) => m === "is" && a[0] === "deleted_at")).toBe(true);
  });
  it("calls the two database functions with tenant and client", async () => {
    const { db, log } = recorder({ data: [] });
    const s = createSupabaseBrainStore(db);
    await s.matchChunks({ tenantId: T, clientId: C, embedding: [0.1], limit: 5 });
    await s.searchChunks({ tenantId: T, clientId: C, query: "q", limit: 5 });
    expect(log[0]).toMatchObject({ rpc: "match_brain_chunks", args: { p_tenant: T, p_client: C, p_embedding: [0.1], p_limit: 5 } });
    expect(log[1]).toMatchObject({ rpc: "search_brain_chunks", args: { p_tenant: T, p_client: C, p_query: "q", p_limit: 5 } });
  });
  it("refuses ids that are not uuids before building any filter (no filter injection)", async () => {
    const { db, log } = recorder();
    const s = createSupabaseBrainStore(db);
    await expect(s.listSources(T, "x),client_id.not.is.null,(y")).rejects.toThrow("brain store error");
    await expect(s.getSource(T, C, "1 or 1=1")).rejects.toThrow();
    await expect(s.searchChunks({ tenantId: "nope", clientId: C, query: "q", limit: 1 })).rejects.toThrow();
    expect(log).toHaveLength(0);
  });
  it("maps a unique violation to DuplicateSourceError and hides every other database error", async () => {
    const dup = createSupabaseBrainStore(recorder({ error: { code: "23505", message: "duplicate key value violates unique constraint brain_sources_dedupe_uq" } }).db);
    await expect(dup.insertSource({ tenant_id: T } as never)).rejects.toBeInstanceOf(DuplicateSourceError);
    const bad = createSupabaseBrainStore(recorder({ error: { code: "42P01", message: 'relation "brain_sources" does not exist; password=hunter2' } }).db);
    const e = await bad.listSources(T, C).catch((x) => x);
    expect(e.message).toBe("brain store error");
  });
  it("does not call the database for an empty chunk list", async () => {
    const { db, log } = recorder();
    await createSupabaseBrainStore(db).insertChunks([]);
    expect(log).toHaveLength(0);
  });
  it("returns null for missing rows and empty lists for null data", async () => {
    const s = createSupabaseBrainStore(recorder({ data: null }).db);
    expect(await s.findByHash({ tenantId: T, clientId: C }, "h")).toBeNull();
    expect(await s.updateSource(T, S, {})).toBeNull();
    expect(await s.listSources(T, C)).toEqual([]);
    expect(await s.matchChunks({ tenantId: T, clientId: C, embedding: [], limit: 1 })).toEqual([]);
    void vi;
  });
});
