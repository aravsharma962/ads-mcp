import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { buildChecklist } from "@/lib/profile/checklist";
import { getLatestProfile, getProfileHistory, saveProfile } from "@/lib/profile/store";
import { ProfileInput, type ProfileResponse, type ProfileSaveResponse } from "@/lib/profile/types";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };

/** Any member of the agency can read the profile and the setup checklist. */
export async function GET(_req: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  try {
    const [profile, history, checklist] = await Promise.all([
      getLatestProfile(a.db, a.ctx.tenantId, client.id),
      getProfileHistory(a.db, a.ctx.tenantId, client.id),
      buildChecklist(createServiceClient(), a.ctx.tenantId, client.id, { demo: client.is_demo === true }),
    ]);
    const body: ProfileResponse = { profile, history, checklist, can_edit: can(a.ctx.role, "edit_profile"), default_currency: client.currency };
    return json(body);
  } catch {
    return json({ error: "Could not load the business profile. Try again." }, 500);
  }
}

/** Needs edit_profile (owner or manager). Always appends a new version; the browser never names tenant, client or version. */
export async function PUT(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "edit_profile")) return json({ error: "You do not have permission to change the business profile." }, 403);

  const raw = await readJson(request);
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return json({ error: "Send the profile as a JSON object." }, 400);
  const parsed = ProfileInput.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, string> = {};
    for (const i of parsed.error.issues) fields[i.path.join(".") || "_"] ??= i.message;
    return json({ error: "Check the fields below and try again.", fields }, 400);
  }

  const svc = createServiceClient();
  try {
    const owner = parsed.data.approval_owner;
    if (owner) {
      const { data } = await svc.from("memberships").select("user_id").eq("tenant_id", a.ctx.tenantId).eq("user_id", owner).maybeSingle();
      if (!data) return json({ error: "Check the fields below and try again.", fields: { approval_owner: "Choose someone from your own team." } }, 400);
    }
    const r = await saveProfile(svc, { tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId, defaultCurrency: client.currency, input: parsed.data });
    if (!r.ok) return json({ error: r.error }, r.error.startsWith("Another change") ? 409 : 500);
    const body: ProfileSaveResponse = { profile: r.profile, created: r.created };
    return json(body, r.created ? 201 : 200);
  } catch {
    return json({ error: "Could not save the profile. Try again." }, 500);
  }
}
