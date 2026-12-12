import { json, notFound } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";
import { guard, isUuid } from "@/lib/experiments/http";
import { reviewLesson } from "@/lib/experiments/store";

type Ctx = { params: Promise<{ clientId: string; id: string }> };

/** Owner or manager only. A reviewed lesson can never change again. */
export async function POST(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: true, cap: "edit_profile" });
  if (g instanceof Response) return g;
  const { id } = await params;
  if (!isUuid(id)) return notFound();
  const r = await reviewLesson(createServiceClient(), { clientId: g.client.id, id, userId: g.a.ctx.userId, decision: "promote", now: new Date() });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ lesson: r.lesson, playbook_version: r.playbook_version });
}
