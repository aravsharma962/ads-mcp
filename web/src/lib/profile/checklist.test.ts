import { describe, it, expect, beforeEach } from "vitest";
import { FakeDb } from "@/test/fakeDb";
import { buildChecklist } from "./checklist";

const T = "11111111-1111-4111-8111-111111111111";
const T2 = "22222222-2222-4222-8222-222222222222";
const C = "ca000000-0000-4000-8000-000000000001";
const C2 = "cb000000-0000-4000-8000-000000000001";
let db: FakeDb;
beforeEach(() => { db = new FakeDb(); });
const run = () => buildChecklist(db as never, T, C);
const ids = (r: Awaited<ReturnType<typeof run>>, done: boolean) => r.items.filter((i) => i.done === done).map((i) => i.id);

describe("buildChecklist", () => {
  it("a brand new client has nothing done and is not audit ready", async () => {
    const r = await run();
    expect(r.items.map((i) => i.id)).toEqual(["ad_account", "tracking", "targets", "profile", "team"]);
    expect(ids(r, true)).toEqual([]);
    expect(r).toMatchObject({ done_count: 0, total: 5, audit_ready: false });
    expect(r.audit_readiness).toMatch(/^Not ready for an audit yet: connect an ad account first\. 0 of 5 setup steps are done\.$/);
  });
  it("each item turns done only from its own real table", async () => {
    db.rows("client_accounts").push({ client_id: C, platform: "meta", external_id: "act_1" });
    expect(ids(await run(), true)).toEqual(["ad_account"]);
    db.rows("sites").push({ id: "s1", client_id: C });
    db.rows("targets").push({ client_id: C, metric: "ctr", min_value: 1 });
    db.rows("business_profiles").push({ tenant_id: T, client_id: C, version: 1 });
    db.rows("memberships").push({ user_id: "u1", tenant_id: T, role: "owner" }, { user_id: "u2", tenant_id: T, role: "member" });
    const r = await run();
    expect(ids(r, true)).toEqual(["ad_account", "tracking", "targets", "profile", "team"]);
    expect(r).toMatchObject({ done_count: 5, audit_ready: true });
    expect(r.audit_readiness).toBe("Ready for a read-only audit. 5 of 5 setup steps are done.");
  });
  it("another client's or agency's data never counts", async () => {
    db.rows("client_accounts").push({ client_id: C2, platform: "meta", external_id: "act_9" });
    db.rows("sites").push({ id: "s9", client_id: C2 });
    db.rows("targets").push({ client_id: C2, metric: "ctr", min_value: 1 });
    db.rows("business_profiles").push({ tenant_id: T2, client_id: C, version: 1 });     // right client id, wrong tenant
    db.rows("memberships").push({ user_id: "u1", tenant_id: T, role: "owner" }, { user_id: "u9", tenant_id: T2, role: "owner" });
    expect(ids(await run(), true)).toEqual([]);
  });
  it("a team of one is not done", async () => {
    db.rows("memberships").push({ user_id: "u1", tenant_id: T, role: "owner" });
    expect(ids(await run(), true)).toEqual([]);
  });
  it("audit ready without a profile says drafts need one", async () => {
    db.rows("client_accounts").push({ client_id: C, platform: "meta", external_id: "act_1" });
    const r = await run();
    expect(r.audit_ready).toBe(true);
    expect(r.audit_readiness).toBe("Ready for a read-only audit. 1 of 5 setup steps are done. Add a business profile before drafting campaigns.");
  });
  it("every item has an actionable step and a link, done items say Done", async () => {
    db.rows("client_accounts").push({ client_id: C, platform: "meta", external_id: "act_1" });
    const r = await run();
    for (const i of r.items) { expect(i.next_step.length).toBeGreaterThan(4); expect(i.href.startsWith("/")).toBe(true); }
    expect(r.items.find((i) => i.id === "ad_account")?.next_step).toBe("Done.");
    expect(r.items.find((i) => i.id === "ad_account")?.href).toBe(`/clients/${C}/accounts`);
    expect(r.items.find((i) => i.id === "profile")?.href).toBe(`/clients/${C}/profile`);
    expect(r.items.find((i) => i.id === "team")?.href).toBe("/settings/team");
  });
  it("throws (never guesses) when a table cannot be read", async () => {
    (db as any).from = () => { const b: any = { select: () => b, eq: () => b, in: () => b, limit: () => b, then: (res: any) => Promise.resolve({ data: null, error: { message: "x" } }).then(res) }; return b; };
    await expect(run()).rejects.toThrow();
  });
});
