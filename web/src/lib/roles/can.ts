/**
 * One place for "who may do what". Every new module checks `can(ctx.role, "...")`.
 * Unknown roles can do nothing, so a typo or a future role fails closed.
 * Today's two stored roles map as: owner = everything, member = read only (same as analyst).
 * Approving and executing changes in Meta stays owner-only until delegated limits exist.
 */
export const ROLES = ["owner", "manager", "analyst", "creative_editor", "member"] as const;
export type AnyRole = (typeof ROLES)[number];

export const CAPABILITIES = [
  "read", "edit_profile", "write_brain", "write_competitors", "write_creative", "write_experiments",
  "manage_revenue", "approve", "manage_billing", "manage_connections", "manage_team",
] as const;
export type Capability = (typeof CAPABILITIES)[number];

const GRANTS: Record<AnyRole, readonly Capability[]> = {
  owner: CAPABILITIES,
  manager: ["read", "edit_profile", "write_brain", "write_competitors", "write_creative", "write_experiments"],
  analyst: ["read"],
  member: ["read"],
  creative_editor: ["read", "write_creative"],
};

export function can(role: string | null | undefined, cap: Capability): boolean {
  if (!role || !(ROLES as readonly string[]).includes(role)) return false;
  return GRANTS[role as AnyRole].includes(cap);
}
