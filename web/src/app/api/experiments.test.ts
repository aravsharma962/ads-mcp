import { describe, it, expect, vi, beforeEach } from "vitest";
import { seedDb, req, params, UA_OWNER, UA_MEMBER, UB_OWNER, CA, CB, TA, TB } from "@/test/harness";
import type { FakeDb } from "@/test/fakeDb";

const state = vi.hoisted(() => ({ db: null as any, user: null as string | null }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => state.db.session(state.user) }));
vi.mock("@/lib/supabase/service", () => ({ createServiceClient: () => state.db }));
vi.mock("@/lib/hub", () => ({ HubError: class extends Error {}, callTool: vi.fn() }));

import { GET as listGet, POST as createPost } from "./clients/[clientId]/experiments/route";
import { GET as oneGet, PATCH as onePatch } from "./clients/[clientId]/experiments/[id]/route";
import { POST as startPost } from "./clients/[clientId]/experiments/[id]/start/route";
import { POST as cancelPost } from "./clients/[clientId]/experiments/[id]/cancel/route";
import { POST as outcomePost } from "./clients/[clientId]/experiments/[id]/outcomes/route";
import { GET as lessonsGet, POST as lessonPost } from "./clients/[clientId]/lessons/route";
import { POST as promotePost } from "./clients/[clientId]/lessons/[id]/promote/route";
import { POST as rejectPost } from "./clients/[clientId]/lessons/[id]/reject/route";
import { addDaysIso, todayUtc } from "@/lib/experiments/store";

let db: FakeDb;
const E1 = "e1111111-0000-4000-8000-000000000001";
const E2 = "e2222222-0000-4000-8000-000000000002";
const L1 = "f1111111-0000-4000-8000-000000000001";
const today = () => todayUtc(new Date());
const GUARD = [{ name: "Frequency", higher_is_better: false, max_worsen_pct: 10 }];

const mk = (url: string, method = "GET", body?: unknown, origin?: string | null) => {
  const r = req(url, { method, body });
  if (origin === undefined) return r;
  const h = new Headers(r.headers);
  if (origin === null) h.delete("origin"); else h.set("origin", origin);
  return new Request(r.url, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
};
const base = (c = CA) => `/api/clients/${c}`;
const list = (c = CA) => listGet(mk(`${base(c)}/experiments`), params({ clientId: c }));
const create = (body: unknown, c = CA, origin?: string | null) => createPost(mk(`${base(c)}/experiments`, "POST", body, origin), params({ clientId: c }));
const one = (id = E1, c = CA) => oneGet(mk(`${base(c)}/experiments/${id}`), params({ clientId: c, id }));
const patch = (body: unknown, id = E1, c = CA) => onePatch(mk(`${base(c)}/experiments/${id}`, "PATCH", body), params({ clientId: c, id }));
const start = (id = E1, c = CA) => startPost(mk(`${base(c)}/experiments/${id}/start`, "POST"), params({ clientId: c, id }));
const cancel = (id = E1, c = CA) => cancelPost(mk(`${base(c)}/experiments/${id}/cancel`, "POST"), params({ clientId: c, id }));
const outcome = (body: unknown, id = E1, c = CA) => outcomePost(mk(`${base(c)}/experiments/${id}/outcomes`, "POST", body), params({ clientId: c, id }));
const lessons = (c = CA) => lessonsGet(mk(`${base(c)}/lessons`), params({ clientId: c }));
const propose = (body: unknown, c = CA) => lessonPost(mk(`${base(c)}/lessons`, "POST", body), params({ clientId: c }));
const promote = (id = L1, c = CA) => promotePost(mk(`${base(c)}/lessons/${id}/promote`, "POST"), params({ clientId: c, id }));
const reject = (id = L1, c = CA) => rejectPost(mk(`${base(c)}/lessons/${id}/reject`, "POST"), params({ clientId: c, id }));

const seedExp = (o: Record<string, unknown> = {}) => db.rows("experiments").push({
  id: E1, tenant_id: TA, client_id: CA, name: "Hook test", hypothesis: "A shorter hook raises CTR", primary_metric: "ctr", guardrails: GUARD,
  treatment: {}, baseline: {}, scope_ids: ["ad-1"], attribution_window_days: 7, min_sample: 1000, duration_days: 14, stopping_rules: "Stop at 14 days",
  start_date: null, status: "draft", created_by: UA_OWNER, created_at: "2026-12-01T00:00:00Z", concluded_at: null, ...o,
});
const running = (daysAgo: number, o: Record<string, unknown> = {}) => seedExp({ status: "running", start_date: addDaysIso(today(), -daysAgo), ...o });
const winBody = { control: { n: 5000, conversions: 250 }, treatment: { n: 5000, conversions: 350 }, guardrails: [{ name: "Frequency", control: 2, treatment: 2.1 }] };

beforeEach(() => {
  db = seedDb();
  state.db = db;
  state.user = UA_OWNER;
});

describe("access and tenancy", () => {
  it("401 signed out on every route", async () => {
    state.user = null;
    for (const r of [await list(), await create({ name: "x" }), await one(), await patch({ name: "y" }), await start(), await cancel(), await outcome(winBody), await lessons(), await propose({}), await promote(), await reject()]) {
      expect(r.status).toBe(401);
    }
  });
  it("404 for another agency's client on every route, and nothing is written", async () => {
    seedExp({ client_id: CB, tenant_id: TB });
    db.rows("playbook_lessons").push({ id: L1, tenant_id: TB, client_id: CB, experiment_id: E1, lesson: "x", verdict: "positive", status: "proposed", created_at: "2026-12-01" });
    for (const r of [await list(CB), await create({ name: "x" }, CB), await one(E1, CB), await patch({ name: "y" }, E1, CB), await start(E1, CB), await cancel(E1, CB), await outcome(winBody, E1, CB), await lessons(CB), await propose({ experiment_id: E1, lesson: "hello world" }, CB), await promote(L1, CB), await reject(L1, CB)]) {
      expect(r.status).toBe(404);
    }
    expect(db.rows("experiments")).toHaveLength(1);
    expect(db.rows("experiments")[0].status).toBe("draft");
    expect(db.rows("playbook_lessons")[0].status).toBe("proposed");
  });
  it("another agency's owner cannot touch this client's experiment", async () => {
    seedExp();
    state.user = UB_OWNER;
    expect((await one(E1, CA)).status).toBe(404);
    expect((await start(E1, CA)).status).toBe(404);
    expect(db.rows("experiments")[0].status).toBe("draft");
  });
  it("an experiment id from client B is invisible through client A (same tenant)", async () => {
    db.rows("clients").push({ id: "ca000000-0000-4000-8000-0000000000aa", tenant_id: TA, name: "A2", currency: "INR", timezone: "UTC", roas_source: "tracking" });
    seedExp({ client_id: "ca000000-0000-4000-8000-0000000000aa" });
    expect((await one(E1, CA)).status).toBe(404);
    expect((await start(E1, CA)).status).toBe(404);
  });
  it("members can read but not write; origin is checked", async () => {
    seedExp();
    state.user = UA_MEMBER;
    const l = await (await list()).json();
    expect(l).toMatchObject({ can_write: false, can_review: false });
    expect(l.experiments).toHaveLength(1);
    expect((await create({ name: "x" })).status).toBe(403);
    expect((await patch({ name: "y" })).status).toBe(403);
    expect((await start()).status).toBe(403);
    expect((await cancel()).status).toBe(403);
    expect((await outcome(winBody)).status).toBe(403);
    expect((await propose({ experiment_id: E1, lesson: "hello world" })).status).toBe(403);
    expect((await promote()).status).toBe(403);
    state.user = UA_OWNER;
    expect((await create({ name: "x" }, CA, "https://evil.example")).status).toBe(403);
    expect((await create({ name: "x" }, CA, null)).status).toBe(403);
    expect(db.rows("experiments")).toHaveLength(1);
  });
  it("a malformed id is a 404, not an error", async () => {
    expect((await one("not-a-uuid")).status).toBe(404);
    expect((await start("not-a-uuid")).status).toBe(404);
  });
});

describe("create and edit drafts", () => {
  it("creates a draft from just a name, owned by the tenant and user", async () => {
    const r = await create({ name: "  Hook test  " });
    expect(r.status).toBe(201);
    expect((await r.json()).experiment).toMatchObject({ name: "Hook test", status: "draft" });
    expect(db.rows("experiments")[0]).toMatchObject({ tenant_id: TA, client_id: CA, created_by: UA_OWNER, status: "draft" });
  });
  it.each([
    ["no name", {}], ["blank name", { name: "  " }], ["status smuggled", { name: "x", status: "running" }], ["tenant smuggled", { name: "x", tenant_id: TB }],
    ["bad metric", { name: "x", primary_metric: "vibes" }], ["negative sample", { name: "x", min_sample: -1 }], ["fractional days", { name: "x", duration_days: 1.5 }],
    ["huge window", { name: "x", attribution_window_days: 500 }], ["bad guardrail", { name: "x", guardrails: [{ name: "f", higher_is_better: true, max_worsen_pct: 500 }] }],
    ["too many scope ids", { name: "x", scope_ids: Array.from({ length: 51 }, (_, i) => `a${i}`) }], ["long name", { name: "x".repeat(121) }],
  ])("400 on %s and saves nothing", async (_n, body) => {
    expect((await create(body)).status).toBe(400);
    expect(db.rows("experiments")).toHaveLength(0);
  });
  it("edits a draft but never a running experiment", async () => {
    seedExp();
    const ok = await patch({ hypothesis: "New idea", min_sample: 2000 });
    expect(ok.status).toBe(200);
    expect(db.rows("experiments")[0]).toMatchObject({ hypothesis: "New idea", min_sample: 2000 });
    expect((await patch({})).status).toBe(400);
    expect((await patch({ status: "concluded" })).status).toBe(400);
    db.rows("experiments")[0].status = "running";
    const r = await patch({ hypothesis: "Changed after seeing results" });
    expect(r.status).toBe(409);
    expect(db.rows("experiments")[0].hypothesis).toBe("New idea");
  });
  it("detail returns the experiment and its outcomes", async () => {
    seedExp();
    const r = await (await one()).json();
    expect(r.experiment.id).toBe(E1);
    expect(r.outcomes).toEqual([]);
  });
});

describe("start: completeness and overlap", () => {
  it("422 naming everything still missing", async () => {
    seedExp({ hypothesis: "", primary_metric: "", guardrails: [], min_sample: 0, duration_days: 0, stopping_rules: "", scope_ids: [] });
    const r = await start();
    expect(r.status).toBe(422);
    const e = (await r.json()).error;
    for (const w of ["hypothesis", "primary metric", "guardrail", "minimum sample", "duration", "stopping rules", "campaign, ad set or ad ids"]) expect(e).toContain(w);
    expect(db.rows("experiments")[0].status).toBe("draft");
  });
  it("needs an attribution window of at least one day", async () => {
    seedExp({ attribution_window_days: 0 });
    const r = await start();
    expect(r.status).toBe(422);
    expect((await r.json()).error).toContain("attribution window");
  });
  it("starts a complete draft and records today as the start date", async () => {
    seedExp();
    const r = await start();
    expect(r.status).toBe(200);
    expect((await r.json()).experiment).toMatchObject({ status: "running", start_date: today() });
  });
  it("409 when another running experiment shares any scope id", async () => {
    seedExp({ id: E2, name: "Other", status: "running", start_date: today(), scope_ids: ["ad-9", "ad-1"] });
    seedExp({ scope_ids: ["ad-1", "ad-2"] });
    const r = await start();
    expect(r.status).toBe(409);
    expect((await r.json()).error).toMatch(/Other.*already running/);
    expect(db.rows("experiments").find((e) => e.id === E1)!.status).toBe("draft");
  });
  it("no clash when scopes differ, when the other is finished, or when it belongs to another client", async () => {
    seedExp({ id: E2, status: "running", start_date: today(), scope_ids: ["ad-7"] });
    seedExp({ scope_ids: ["ad-1"] });
    expect((await start()).status).toBe(200);
    db.rows("experiments").find((e) => e.id === E1)!.status = "draft";
    db.rows("experiments").find((e) => e.id === E2)!.status = "concluded";
    db.rows("experiments").find((e) => e.id === E2)!.scope_ids = ["ad-1"];
    expect((await start()).status).toBe(200);
  });
  it("409 when starting something that is not a draft", async () => {
    running(1);
    expect((await start()).status).toBe(409);
  });
  it("cancels a draft or running experiment, but not a finished one", async () => {
    seedExp();
    expect((await cancel()).status).toBe(200);
    expect(db.rows("experiments")[0].status).toBe("cancelled");
    expect((await cancel()).status).toBe(409);
    expect((await start()).status).toBe(409);
  });
});

describe("outcomes", () => {
  it("422 too early until the attribution window has passed", async () => {
    running(3);
    const r = await outcome(winBody);
    expect(r.status).toBe(422);
    expect((await r.json()).error).toMatch(/Too early.*on or after/);
    expect(db.rows("experiment_outcomes")).toHaveLength(0);
    expect(db.rows("experiments")[0].status).toBe("running");
  });
  it("allowed exactly on the first day after the window", async () => {
    running(7);
    expect((await outcome(winBody)).status).toBe(201);
  });
  it("analyses on the server, stores it append-only and concludes the experiment", async () => {
    running(10);
    const r = await outcome({ ...winBody, notes: "clean run" });
    expect(r.status).toBe(201);
    const b = await r.json();
    expect(b.outcome.verdict).toBe("positive");
    expect(b.outcome.analysis.z).toBeGreaterThan(3);
    expect(b.outcome.analysis.caveat).toMatch(/correlation is not causation/i);
    expect(b.experiment).toMatchObject({ status: "concluded", latest_verdict: "positive" });
    expect(db.rows("experiment_outcomes")).toHaveLength(1);
    expect(db.rows("experiment_outcomes")[0]).toMatchObject({ tenant_id: TA, client_id: CA, experiment_id: E1, recorded_by: UA_OWNER, notes: "clean run" });
    expect(db.rows("experiments")[0].concluded_at).toBeTruthy();
  });
  it("a second submit is refused because the experiment is already concluded (double click)", async () => {
    running(10);
    expect((await outcome(winBody)).status).toBe(201);
    expect((await outcome(winBody)).status).toBe(409);
    expect(db.rows("experiment_outcomes")).toHaveLength(1);
  });
  it("conclude:false keeps it running so more data can be added", async () => {
    running(10);
    const r = await outcome({ ...winBody, conclude: false });
    expect((await r.json()).experiment.status).toBe("running");
    expect(db.rows("experiments")[0].status).toBe("running");
  });
  it("a small sample is recorded honestly as inconclusive", async () => {
    running(10);
    const b = await (await outcome({ control: { n: 100, conversions: 5 }, treatment: { n: 100, conversions: 30 }, guardrails: [{ name: "Frequency", control: 2, treatment: 2 }] })).json();
    expect(b.outcome.verdict).toBe("inconclusive");
    expect(b.outcome.analysis.sample_ok).toBe(false);
  });
  it("a breached guardrail makes a win inconclusive", async () => {
    running(10);
    const b = await (await outcome({ ...winBody, guardrails: [{ name: "Frequency", control: 2, treatment: 3 }] })).json();
    expect(b.outcome.verdict).toBe("inconclusive");
    expect(b.outcome.analysis.guardrail_breaches).toEqual(["Frequency"]);
  });
  it("422 for a guardrail the experiment does not define", async () => {
    running(10);
    const r = await outcome({ ...winBody, guardrails: [{ name: "Made up", control: 1, treatment: 1 }] });
    expect(r.status).toBe(422);
    expect(db.rows("experiment_outcomes")).toHaveLength(0);
  });
  it("cost metrics need spend for both arms", async () => {
    running(10, { primary_metric: "cpl" });
    expect((await outcome(winBody)).status).toBe(422);
    const ok = await outcome({ control: { n: 5000, conversions: 100, spend: 50000 }, treatment: { n: 5000, conversions: 100, spend: 30000 }, guardrails: [{ name: "Frequency", control: 2, treatment: 2 }] });
    expect((await ok.json()).outcome.verdict).toBe("positive");
  });
  it("ROAS needs revenue for both arms", async () => {
    running(10, { primary_metric: "roas" });
    expect((await outcome({ control: { n: 5000, conversions: 100, spend: 10000 }, treatment: { n: 5000, conversions: 100, spend: 10000 } })).status).toBe(422);
  });
  it.each([
    ["negative conversions", { control: { n: 10, conversions: -1 }, treatment: { n: 10, conversions: 1 } }],
    ["fractional sample", { control: { n: 10.5, conversions: 1 }, treatment: { n: 10, conversions: 1 } }],
    ["a verdict from the browser", { ...winBody, verdict: "positive" }],
    ["missing arm", { control: { n: 10, conversions: 1 } }],
    ["negative spend", { control: { n: 10, conversions: 1, spend: -5 }, treatment: { n: 10, conversions: 1 } }],
  ])("400 on %s", async (_n, body) => {
    running(10);
    expect((await outcome(body)).status).toBe(400);
    expect(db.rows("experiment_outcomes")).toHaveLength(0);
  });
  it("409 when the experiment is a draft, and impossible numbers never crash", async () => {
    seedExp();
    expect((await outcome(winBody)).status).toBe(409);
    db.rows("experiments")[0].status = "running";
    db.rows("experiments")[0].start_date = addDaysIso(today(), -10);
    const r = await outcome({ control: { n: 10, conversions: 50 }, treatment: { n: 10, conversions: 1 }, guardrails: [{ name: "Frequency", control: 0, treatment: 1 }] });
    expect(r.status).toBe(201);
    expect((await r.json()).outcome.verdict).toBe("inconclusive");
  });
});

describe("lessons and the playbook", () => {
  const concluded = (verdict = "positive") => {
    seedExp({ status: "concluded", start_date: addDaysIso(today(), -20), concluded_at: "2026-12-05T00:00:00Z" });
    db.rows("experiment_outcomes").push({ id: "o1", experiment_id: E1, tenant_id: TA, client_id: CA, recorded_at: "2026-12-05T00:00:00Z", control: {}, treatment: {}, analysis: {}, verdict });
  };
  it("a lesson needs a concluded experiment with an outcome", async () => {
    running(10);
    expect((await propose({ experiment_id: E1, lesson: "Short hooks win here" })).status).toBe(409);
    db.rows("experiments")[0].status = "concluded";
    expect((await propose({ experiment_id: E1, lesson: "Short hooks win here" })).status).toBe(409);
    expect(db.rows("playbook_lessons")).toHaveLength(0);
  });
  it.each([["too short", { experiment_id: E1, lesson: "no" }], ["bad uuid", { experiment_id: "x", lesson: "long enough text" }], ["status smuggled", { experiment_id: E1, lesson: "long enough text", status: "promoted" }]])("400 on %s", async (_n, body) => {
    concluded();
    expect((await propose(body)).status).toBe(400);
    expect(db.rows("playbook_lessons")).toHaveLength(0);
  });
  it("proposes a lesson with the verdict taken from the outcome, once only", async () => {
    concluded("negative");
    const r = await propose({ experiment_id: E1, lesson: "Long hooks lose on this audience" });
    expect(r.status).toBe(201);
    expect((await r.json()).lesson).toMatchObject({ verdict: "negative", status: "proposed", version: null, experiment_name: "Hook test" });
    expect(db.rows("playbook_lessons")[0]).toMatchObject({ tenant_id: TA, client_id: CA, proposed_by: UA_OWNER });
    expect((await propose({ experiment_id: E1, lesson: "Again, the same lesson" })).status).toBe(409);
    expect(db.rows("playbook_lessons")).toHaveLength(1);
  });
  it("promote bumps the playbook version; reject closes without a version; both are final", async () => {
    concluded();
    db.rows("playbook_lessons").push({ id: L1, tenant_id: TA, client_id: CA, experiment_id: E1, lesson: "Short hooks win", verdict: "positive", status: "proposed", version: null, created_at: "2026-12-06T00:00:00Z" });
    db.rows("playbook_lessons").push({ id: "f2222222-0000-4000-8000-000000000002", tenant_id: TA, client_id: CA, experiment_id: E2, lesson: "Older promoted lesson", verdict: "positive", status: "promoted", version: 4, created_at: "2026-11-01T00:00:00Z" });
    const p = await promote();
    expect(p.status).toBe(200);
    const b = await p.json();
    expect(b.lesson).toMatchObject({ status: "promoted", version: 5 });
    expect(b.playbook_version).toBe(5);
    expect(db.rows("playbook_lessons").find((l) => l.id === L1)).toMatchObject({ status: "promoted", version: 5, reviewed_by: UA_OWNER });
    expect((await promote()).status).toBe(409);
    expect((await reject()).status).toBe(409);

    db.rows("playbook_lessons").push({ id: "f3333333-0000-4000-8000-000000000003", tenant_id: TA, client_id: CA, experiment_id: E2, lesson: "A weak idea", verdict: "inconclusive", status: "proposed", created_at: "2026-12-07T00:00:00Z" });
    const rj = await reject("f3333333-0000-4000-8000-000000000003");
    expect((await rj.json()).lesson).toMatchObject({ status: "rejected", version: null });
    const list = await (await lessons()).json();
    expect(list.playbook_version).toBe(5);
  });
  it("lessons are private to the agency: another client's lessons never show up", async () => {
    db.rows("playbook_lessons").push({ id: L1, tenant_id: TB, client_id: CB, experiment_id: E1, lesson: "Agency B secret", verdict: "positive", status: "promoted", version: 9, created_at: "2026-12-01" });
    const b = await (await lessons()).json();
    expect(b.lessons).toEqual([]);
    expect(b.playbook_version).toBe(0);
    state.user = UB_OWNER;
    expect((await (await lessons(CB)).json()).lessons).toHaveLength(1);
  });
  it("there is no route that shares a lesson across agencies", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const root = path.resolve(__dirname, "clients/[clientId]/lessons");
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const names = walk(root).map((f) => path.relative(root, f));
    expect(names.some((n) => /global|share|publish/i.test(n))).toBe(false);
  });
});
