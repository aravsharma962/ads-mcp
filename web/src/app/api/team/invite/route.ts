import { assertSameOrigin } from "@/lib/security/origin";
import { z } from "zod";
import { apiContext, json, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { createLimiter } from "@/lib/ratelimit";
import { ASSIGNABLE_ROLES, type AssignableRole } from "@/components/team/roleHelp";

// Anything that is not an assignable role (including "owner") falls back to "member", the least powerful role.
const Body = z.object({ email: z.string().trim().toLowerCase().email().max(254), role: z.unknown().optional() });
const roleFrom = (v: unknown): AssignableRole => ((ASSIGNABLE_ROLES as readonly unknown[]).includes(v) ? (v as AssignableRole) : "member");
// 20 invitations per hour per agency (best effort per server instance, like the other limiters).
const inviteLimiter = createLimiter({ limit: 20, windowMs: 60 * 60 * 1000 });
const PER_PAGE = 100;
const MAX_PAGES = 50;

async function findUserIdByEmail(svc: ReturnType<typeof createServiceClient>, email: string): Promise<string | null> {
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { data, error } = await svc.auth.admin.listUsers({ page, perPage: PER_PAGE });
    if (error) throw new Error("lookup failed");
    const users = data?.users ?? [];
    const hit = users.find((u) => u.email?.toLowerCase() === email);
    if (hit) return hit.id;
    if (users.length < PER_PAGE) return null;
  }
  return null;
}

export async function POST(request: Request) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can invite teammates." }, 403);
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Enter a valid email address." }, 400);
  const { email } = parsed.data;
  if (!inviteLimiter.hit(a.ctx.tenantId)) return json({ error: "Too many invitations. Try again in an hour." }, 429);
  const role = roleFrom(parsed.data.role);
  const svc = createServiceClient();

  try {
    // An email that already has an account gets exactly the same answer as a brand new one, so this form cannot be used
    // to find out who has an account. Nothing is sent and the account is never attached to this agency. The one
    // exception is someone already on THIS agency's team: the owner can see that list anyway, so they get a clear message.
    const existingId = await findUserIdByEmail(svc, email);
    if (existingId) {
      const { data: mine } = await svc.from("memberships").select("user_id").eq("tenant_id", a.ctx.tenantId).eq("user_id", existingId).limit(1);
      if (Array.isArray(mine) && mine.length > 0) return json({ error: "This person is already on your team." }, 409);
      return json({ ok: true, email }, 201);
    }
    const redirectTo = process.env.APP_URL ? `${process.env.APP_URL.replace(/\/+$/, "")}/login` : undefined;
    const { data, error } = await svc.auth.admin.inviteUserByEmail(email, redirectTo ? { redirectTo } : undefined);
    if (error || !data?.user) return json({ error: "Could not send the invitation. Try again later." }, 502);
    const userId = data.user.id;
    // The tenant is fixed server-side. The role is one of the assignable roles; owner can never be granted here.
    const { error: insErr } = await svc.from("memberships").insert({ user_id: userId, tenant_id: a.ctx.tenantId, role, created_at: new Date().toISOString() });
    if (insErr) return json({ error: "Could not add the teammate." }, 500);
    return json({ ok: true, email }, 201);
  } catch {
    return json({ error: "Could not process the invitation. Try again later." }, 502);
  }
}
