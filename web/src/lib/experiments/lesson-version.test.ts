import { describe, it, expect } from "vitest";
import { FakeDb } from "@/test/fakeDb";
import { reviewLesson, listLessons } from "./store";
import { TA, CA } from "@/test/harness";

const EXP = "e1111111-0000-4000-8000-000000000001";
const NEW = "f9999999-0000-4000-8000-000000000999";

/** 250 newer lessons without a version, and ONE old promoted lesson holding the highest version. The old one falls outside the newest 200. */
function seed() {
  const db = new FakeDb({ playbook_lessons: [], experiments: [] });
  const rows = db.rows("playbook_lessons");
  rows.push({ id: "f0000000-0000-4000-8000-000000000001", tenant_id: TA, client_id: CA, experiment_id: EXP, lesson: "Old promoted", verdict: "positive", status: "promoted", version: 300, created_at: "2026-01-01T00:00:00Z" });
  for (let i = 0; i < 250; i++) {
    rows.push({ id: `f1000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, tenant_id: TA, client_id: CA, experiment_id: EXP, lesson: `Rejected ${i}`, verdict: "negative", status: "rejected", version: null, created_at: `2026-06-${String((i % 28) + 1).padStart(2, "0")}T00:00:00Z` });
  }
  rows.push({ id: NEW, tenant_id: TA, client_id: CA, experiment_id: EXP, lesson: "New proposal", verdict: "positive", status: "proposed", version: null, created_at: "2026-12-01T00:00:00Z" });
  return db;
}

describe("playbook version with more than 200 lessons", () => {
  it("promote takes max(version)+1 even when the highest version is not in the newest 200 rows", async () => {
    const db = seed();
    const r = await reviewLesson(db as never, { clientId: CA, id: NEW, userId: null, decision: "promote", now: new Date("2026-12-12T00:00:00Z") });
    expect(r).toMatchObject({ ok: true, playbook_version: 301 });
    expect(db.rows("playbook_lessons").find((l) => l.id === NEW)).toMatchObject({ status: "promoted", version: 301 });
  });
  it("the list reports the real playbook version too", async () => {
    const db = seed();
    expect((await listLessons(db as never, CA)).playbook_version).toBe(300);
  });
  it("first promotion for a client with no versions is version 1", async () => {
    const db = new FakeDb({ playbook_lessons: [{ id: NEW, tenant_id: TA, client_id: CA, experiment_id: EXP, lesson: "x", verdict: "positive", status: "proposed", version: null, created_at: "2026-12-01T00:00:00Z" }], experiments: [] });
    const r = await reviewLesson(db as never, { clientId: CA, id: NEW, userId: null, decision: "promote", now: new Date() });
    expect(r).toMatchObject({ ok: true, playbook_version: 1 });
  });
});
