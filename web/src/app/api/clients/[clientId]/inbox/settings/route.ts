import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { check } from "@/lib/leadbox/db";
import { failure, inboxApi } from "@/lib/leadbox/http";
import { KEEP_DAYS } from "@/lib/leadbox/types";

type Ctx = { params: Promise<{ clientId: string }> };
const Body = z.object({
  keep_days: z.number().int().min(KEEP_DAYS.min).max(KEEP_DAYS.max), share_with_meta: z.boolean(), people_agreed: z.boolean().default(false),
}).strict();

/** Owner only. Sharing results with Meta needs the owner's word that people agreed; who said so and when is kept. */
export async function PUT(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  const body = Body.safeParse(await readJson(request));
  if (!body.success) return json({ error: `Keep leads for ${KEEP_DAYS.min} to ${KEEP_DAYS.max} days.` }, 400);
  if (isDemo(a.client)) return json({ error: DEMO_BLOCKED }, 409);
  const { keep_days, share_with_meta, people_agreed } = body.data;
  if (share_with_meta && !people_agreed) return json({ error: "Confirm that people agreed before sharing results with Meta." }, 400);
  const now = new Date().toISOString();
  try {
    const { error } = await a.svc.from("lead_inbox_settings").upsert({
      client_id: a.client.id, tenant_id: a.client.tenant_id, keep_days, share_with_meta, updated_at: now,
      confirmed_by: share_with_meta ? a.userId : null, confirmed_at: share_with_meta ? now : null,
    }, { onConflict: "client_id" });
    check(error);
    return json({ keep_days, share_with_meta });
  } catch (e) {
    return failure(e, "Could not save this. Try again in a moment.");
  }
}
