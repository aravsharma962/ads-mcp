import { describe, it, expect, vi } from "vitest";
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}) }));
import { getMembership } from "./tenant";

const sb = (role: unknown) => ({
  from: () => { const b: any = { select: () => b, eq: () => b, maybeSingle: async () => ({ data: { tenant_id: "t1", role }, error: null }) }; return b; },
});

describe("getMembership with the wider role list", () => {
  it.each(["owner", "manager", "analyst", "creative_editor", "member"])("accepts %s", async (role) => {
    await expect(getMembership(sb(role) as any, "u1")).resolves.toEqual({ tenantId: "t1", role });
  });
  it.each(["admin", "Owner", "OWNER", "", null, undefined, 1, {}])("rejects %s", async (role) => {
    await expect(getMembership(sb(role) as any, "u1")).resolves.toBeNull();
  });
});
