import { z } from "zod";
import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, json, notFound, readJson, UUID_RE } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { ASSIGNABLE_ROLES } from "@/components/team/roleHelp";

type Ctx = { params: Promise<{ userId: string }> };

// Strict: tenant, user and anything else in the body are refused, never trusted. "owner" is not in the list.
const Body = z.object({ role: z.enum(ASSIGNABLE_ROLES) }).strict();

/** Owner only. Changes a teammate's role within the caller's own agency. */
export async function PATCH(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can change roles." }, 403);
  const userId = (await params).userId;
  if (!UUID_RE.test(userId)) return notFound();

  const raw = await readJson(request);
  const parsed = Body.safeParse(raw);
  if (!parsed.success) {
    const wantsOwner = raw && typeof raw === "object" && (raw as { role?: unknown }).role === "owner";
    return json({ error: wantsOwner ? "Ownership cannot be assigned here." : "Choose a role: manager, analyst, creative editor or member." }, 400);
  }
  if (userId === a.ctx.userId) return json({ error: "You cannot change your own role." }, 400);

  const svc = createServiceClient();
  const { role } = parsed.data;
  try {
    // Tenant comes from the verified session; a user of another agency simply is not found.
    const { data: target } = await svc.from("memberships").select("user_id, role").eq("tenant_id", a.ctx.tenantId).eq("user_id", userId).maybeSingle();
    if (!target) return notFound();
    const was = (target as { role: string }).role;
    if (was === role) return json({ ok: true, user_id: userId, role });

    const owners = async () => {
      const { data } = await svc.from("memberships").select("user_id").eq("tenant_id", a.ctx.tenantId).eq("role", "owner");
      return (data ?? []) as { user_id: string }[];
    };
    if (was === "owner" && !(await owners()).some((o) => o.user_id !== userId)) {
      return json({ error: "The agency must keep at least one owner." }, 409);
    }
    const { error } = await svc.from("memberships").update({ role }).eq("tenant_id", a.ctx.tenantId).eq("user_id", userId);
    // Migration 017 also checks this in the database, which settles two demotions at the same moment.
    if (error && /last owner/i.test(error.message ?? "")) return json({ error: "The agency must keep at least one owner." }, 409);
    if (error) return json({ error: "Could not change the role. Try again." }, 500);

    // Two owners demoting each other at the same moment could leave nobody in charge: check again and put the role back.
    if (was === "owner" && (await owners()).length === 0) {
      await svc.from("memberships").update({ role: "owner" }).eq("tenant_id", a.ctx.tenantId).eq("user_id", userId);
      return json({ error: "The agency must keep at least one owner." }, 409);
    }
    return json({ ok: true, user_id: userId, role });
  } catch {
    return json({ error: "Could not change the role. Try again." }, 500);
  }
}
