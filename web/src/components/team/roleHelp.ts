import { can, CAPABILITIES, type AnyRole, type Capability } from "@/lib/roles/can";

/** Roles an owner can hand out. Owner is excluded on purpose: ownership is not assignable from the team page. */
export const ASSIGNABLE_ROLES = ["manager", "analyst", "creative_editor", "member"] as const;
export type AssignableRole = (typeof ASSIGNABLE_ROLES)[number];

export const ROLE_LABEL: Record<AnyRole, string> = {
  owner: "Owner", manager: "Manager", analyst: "Analyst", creative_editor: "Creative editor", member: "Member",
};

const PHRASE: Record<Capability, string> = {
  read: "view data",
  edit_profile: "edit the business profile",
  write_brain: "add to the Brain",
  write_competitors: "manage competitors",
  write_creative: "draft creative",
  write_experiments: "run experiments",
  manage_revenue: "manage revenue feedback",
  approve: "approve changes in Meta",
  manage_billing: "manage billing",
  manage_connections: "connect accounts",
  manage_team: "manage the team",
};

/** One line, built from the same table the server checks, so the text cannot drift from what is enforced. */
export function describeRole(role: AnyRole): string {
  if (role === "owner") return "Everything, including approving changes in Meta, billing, connections and the team.";
  const caps = CAPABILITIES.filter((c) => can(role, c));
  if (caps.length === 1) return role === "member" ? "Can view data only (the original read-only role)." : "Can view data only.";
  const rest = caps.filter((c) => c !== "read").map((c) => PHRASE[c]);
  return `Can view data, ${rest.length > 1 ? rest.slice(0, -1).join(", ") + " and " + rest[rest.length - 1] : rest[0]}.`;
}
