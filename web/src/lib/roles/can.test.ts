import { describe, it, expect } from "vitest";
import { can, CAPABILITIES, ROLES } from "./can";

describe("can", () => {
  it("owner can do everything", () => {
    for (const c of CAPABILITIES) expect(can("owner", c)).toBe(true);
  });
  it("member and analyst are read only", () => {
    for (const r of ["member", "analyst"]) for (const c of CAPABILITIES) expect(can(r, c)).toBe(c === "read");
  });
  it("manager works on strategy but never approves, bills, connects or manages the team", () => {
    expect(can("manager", "write_brain")).toBe(true);
    expect(can("manager", "edit_profile")).toBe(true);
    for (const c of ["approve", "manage_billing", "manage_connections", "manage_team", "manage_revenue"] as const) expect(can("manager", c)).toBe(false);
  });
  it("creative editor only drafts creative", () => {
    expect(CAPABILITIES.filter((c) => can("creative_editor", c))).toEqual(["read", "write_creative"]);
  });
  it("unknown, empty or missing roles can do nothing", () => {
    for (const r of ["admin", "", "OWNER", null, undefined]) for (const c of CAPABILITIES) expect(can(r as never, c)).toBe(false);
  });
  it("every listed role has an entry", () => {
    for (const r of ROLES) expect(can(r, "read")).toBe(true);
  });
});
