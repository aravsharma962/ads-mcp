import { describe, expect, it } from "vitest";
import { CLIENT_NAV_GROUPS, groupForPath } from "./groups";
import { isActivePath } from "./NavLink";

describe("client navigation", () => {
  const items = CLIENT_NAV_GROUPS.flatMap((g) => g.items);
  it("keeps every section reachable exactly once", () => {
    expect(items).toHaveLength(26);
    expect(new Set(items.map((i) => i.path)).size).toBe(26);
    expect(new Set(items.map((i) => i.label)).size).toBe(26);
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
  it("has four parts and finds the part of any page", () => {
    expect(CLIENT_NAV_GROUPS.map((g) => g.title)).toEqual(["Today", "Results", "Create", "Setup"]);
    const title = (p: string | null) => CLIENT_NAV_GROUPS[groupForPath(p, "/clients/c1")].title;
    expect(title("/clients/c1")).toBe("Today");
    expect(title("/clients/c1/dashboard")).toBe("Results");
    expect(title("/clients/c1/launch")).toBe("Create");
    expect(title("/clients/c1/launch/bulk")).toBe("Create");
    expect(title("/clients/c1/inbox")).toBe("Today");
    expect(title("/clients/c1/targets")).toBe("Setup");
    expect(title("/clients/c1/plan")).toBe("Setup");
    expect(title(null)).toBe("Today");
  });
});
