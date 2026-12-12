import { describe, it, expect } from "vitest";
import { ASSIGNABLE_ROLES, ROLE_LABEL, describeRole } from "./roleHelp";
import { can, CAPABILITIES, ROLES } from "@/lib/roles/can";

describe("roleHelp", () => {
  it("owner is never assignable here, everything else is", () => {
    expect(ASSIGNABLE_ROLES).toEqual(["manager", "analyst", "creative_editor", "member"]);
    expect(ASSIGNABLE_ROLES).not.toContain("owner");
  });
  it("every role has a label and a one line description", () => {
    for (const r of ROLES) {
      expect(ROLE_LABEL[r].length).toBeGreaterThan(2);
      const d = describeRole(r);
      expect(d.length).toBeGreaterThan(10);
      expect(d).not.toContain("\n");
    }
  });
  it("descriptions follow the permission table", () => {
    expect(describeRole("owner")).toMatch(/everything/i);
    expect(describeRole("analyst")).toBe("Can view data only.");
    expect(describeRole("member")).toMatch(/view data only/i);
    expect(describeRole("creative_editor")).toMatch(/draft creative/);
    expect(describeRole("creative_editor")).not.toMatch(/approve|billing/);
    expect(describeRole("manager")).toMatch(/business profile/);
    expect(describeRole("manager")).not.toMatch(/approve changes|billing|team/);
  });
  it("a description mentions a power only when can() grants it", () => {
    const words: Record<string, RegExp> = { approve: /approve/, manage_billing: /billing/, manage_team: /manage the team/ };
    for (const r of ROLES.filter((x) => x !== "owner")) {
      for (const c of CAPABILITIES) {
        const re = words[c];
        if (re && !can(r, c)) expect(describeRole(r)).not.toMatch(re);
      }
    }
  });
});
