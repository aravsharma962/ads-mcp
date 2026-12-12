import { describe, it, expect } from "vitest";
import { planCreate, planEdit, planStatusChange, latestOfChains, KIND_MAX_LENGTH, type AssetRow } from "./assets";

const row = (o: Partial<AssetRow> = {}): AssetRow => ({
  id: "r1", tenant_id: "t", client_id: "c", root_id: "r1", parent_id: null, version: 1, kind: "headline", content: "Fresh coffee, delivered",
  angle: null, status: "draft", ad_id: null, policy_flags: [], created_by: "u", created_at: "2026-12-01T00:00:00Z", updated_at: "2026-12-01T00:00:00Z", ...o,
});
const FLAGGED = [{ category: "health_claim", severity: "needs_human_review", message: "m", match: "cure" }];

describe("planCreate", () => {
  it("creates a draft version 1 for any role that can write creative", () => {
    for (const role of ["owner", "manager", "creative_editor"]) {
      const r = planCreate(role, { kind: "headline", content: "Hello there" });
      expect(r).toMatchObject({ ok: true, row: { status: "draft", version: 1, parent_id: null } });
    }
  });
  it("refuses read-only roles", () => {
    for (const role of ["analyst", "member", "weird"]) expect(planCreate(role, { kind: "headline", content: "x" })).toMatchObject({ ok: false, status: 403 });
  });
  it("trims content, rejects empty and over-long content per kind", () => {
    expect(planCreate("owner", { kind: "headline", content: "   " })).toMatchObject({ ok: false, status: 400 });
    const tooLong = "a".repeat(KIND_MAX_LENGTH.cta + 1);
    expect(planCreate("owner", { kind: "cta", content: tooLong })).toMatchObject({ ok: false, status: 400 });
    expect(planCreate("owner", { kind: "headline", content: "  Hi  " })).toMatchObject({ ok: true, row: { content: "Hi" } });
  });
  it("stores the policy flags found in the text", () => {
    const r = planCreate("owner", { kind: "primary_text", content: "Guaranteed cure for diabetes" });
    expect(r.ok && r.row.policy_flags.map((f) => f.category)).toEqual(expect.arrayContaining(["guaranteed_results", "health_claim"]));
  });
});

describe("planEdit (new version)", () => {
  it("adds version n+1 linked to the latest, as a draft, and keeps the root", () => {
    const latest = row({ id: "r2", root_id: "r1", version: 2, status: "approved" });
    const r = planEdit("manager", latest, { content: "New words" });
    expect(r).toMatchObject({ ok: true, row: { version: 3, parent_id: "r2", root_id: "r1", status: "draft", content: "New words", kind: "headline" } });
  });
  it("a creative editor can edit drafts only", () => {
    expect(planEdit("creative_editor", row({ status: "draft" }), { content: "x y" })).toMatchObject({ ok: true });
    expect(planEdit("creative_editor", row({ status: "approved" }), { content: "x y" })).toMatchObject({ ok: false, status: 403 });
    expect(planEdit("creative_editor", row({ status: "retired" }), { content: "x y" })).toMatchObject({ ok: false, status: 403 });
  });
  it("read only roles cannot edit", () => {
    expect(planEdit("analyst", row(), { content: "x" })).toMatchObject({ ok: false, status: 403 });
  });
  it("an edit with identical text is refused instead of piling up versions", () => {
    expect(planEdit("owner", row({ content: "Same" }), { content: " Same " })).toMatchObject({ ok: false, status: 409 });
  });
  it("re-runs the policy check on the new text", () => {
    const r = planEdit("owner", row({ policy_flags: FLAGGED as never }), { content: "Plain friendly text" });
    expect(r.ok && r.row.policy_flags).toEqual([]);
  });
});

describe("planStatusChange", () => {
  it("owner and manager can approve a draft", () => {
    for (const role of ["owner", "manager"]) expect(planStatusChange(role, row(), { status: "approved" })).toMatchObject({ ok: true, status: "approved" });
  });
  it("creative editors and read only roles cannot change status", () => {
    for (const role of ["creative_editor", "analyst", "member"]) expect(planStatusChange(role, row(), { status: "approved" })).toMatchObject({ ok: false, status: 403 });
  });
  it("needs_human_review text cannot be approved without acknowledge_review", () => {
    const r = row({ content: "Guaranteed cure for diabetes" });
    expect(planStatusChange("owner", r, { status: "approved" })).toMatchObject({ ok: false, status: 409 });
    expect(planStatusChange("owner", r, { status: "approved", acknowledge_review: false })).toMatchObject({ ok: false, status: 409 });
    expect(planStatusChange("owner", r, { status: "approved", acknowledge_review: true })).toMatchObject({ ok: true });
  });
  it("uses fresh flags from the text, not the stored ones", () => {
    const stale = row({ content: "Plain friendly text", policy_flags: FLAGGED as never });
    expect(planStatusChange("owner", stale, { status: "approved" })).toMatchObject({ ok: true });
    const hidden = row({ content: "Cure for diabetes", policy_flags: [] });
    expect(planStatusChange("owner", hidden, { status: "approved" })).toMatchObject({ ok: false, status: 409 });
  });
  it("allows only sensible transitions", () => {
    expect(planStatusChange("owner", row({ status: "approved" }), { status: "retired" })).toMatchObject({ ok: true });
    expect(planStatusChange("owner", row({ status: "draft" }), { status: "retired" })).toMatchObject({ ok: true });
    expect(planStatusChange("owner", row({ status: "retired" }), { status: "draft" })).toMatchObject({ ok: true });
    expect(planStatusChange("owner", row({ status: "approved" }), { status: "draft" })).toMatchObject({ ok: false, status: 409 });
    expect(planStatusChange("owner", row({ status: "retired" }), { status: "approved" })).toMatchObject({ ok: false, status: 409 });
    expect(planStatusChange("owner", row({ status: "draft" }), { status: "draft" })).toMatchObject({ ok: false, status: 409 });
  });
  it("only the latest version can change status", () => {
    expect(planStatusChange("owner", row(), { status: "approved" }, { isLatest: false })).toMatchObject({ ok: false, status: 409 });
  });
});

describe("latestOfChains", () => {
  it("keeps the highest version of each chain, newest chain first", () => {
    const rows = [
      row({ id: "a1", root_id: "a1", version: 1, created_at: "2026-12-01T00:00:00Z" }),
      row({ id: "a2", root_id: "a1", version: 2, parent_id: "a1", created_at: "2026-12-03T00:00:00Z" }),
      row({ id: "b1", root_id: "b1", version: 1, created_at: "2026-12-02T00:00:00Z" }),
    ];
    expect(latestOfChains(rows).map((r) => r.id)).toEqual(["a2", "b1"]);
  });
  it("copes with an empty list", () => {
    expect(latestOfChains([])).toEqual([]);
  });
});
