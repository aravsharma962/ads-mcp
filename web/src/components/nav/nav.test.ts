import { describe, expect, it } from "vitest";
import { CLIENT_NAV_GROUPS } from "./groups";
import { isActivePath } from "./NavLink";

describe("client navigation", () => {
  const items = CLIENT_NAV_GROUPS.flatMap((g) => g.items);
  it("keeps every section reachable exactly once", () => {
    expect(items).toHaveLength(21);
    expect(new Set(items.map((i) => i.path)).size).toBe(21);
    expect(new Set(items.map((i) => i.label)).size).toBe(21);
  });
  it("marks the dashboard active only on its own path", () => {
    expect(isActivePath("/clients/c1", "/clients/c1", true)).toBe(true);
    expect(isActivePath("/clients/c1/leads", "/clients/c1", true)).toBe(false);
  });
  it("marks a section active on nested paths but not on look-alike prefixes", () => {
    expect(isActivePath("/clients/c1/leads/42", "/clients/c1/leads")).toBe(true);
    expect(isActivePath("/clients/c1/leadsx", "/clients/c1/leads")).toBe(false);
    expect(isActivePath(null, "/x")).toBe(false);
  });
});
