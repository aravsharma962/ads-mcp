import { json, readJson } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { createServiceClient } from "@/lib/supabase/service";
import { guard } from "@/lib/experiments/http";
import { listLessons, proposeLesson } from "@/lib/experiments/store";
import { LessonBodySchema, type LessonsResponse } from "@/lib/experiments/types";

type Ctx = { params: Promise<{ clientId: string }> };

/** Lessons are private to this agency. There is no cross-tenant listing and no global promotion. */
export async function GET(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: false });
  if (g instanceof Response) return g;
  const body: LessonsResponse = { ...(await listLessons(g.a.db, g.client.id)), can_write: can(g.a.ctx.role, "write_experiments"), can_review: can(g.a.ctx.role, "edit_profile") };
  return json(body);
}

export async function POST(request: Request, { params }: Ctx) {
  const g = await guard(request, params, { mutate: true, cap: "write_experiments" });
  if (g instanceof Response) return g;
  const parsed = LessonBodySchema.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Send the experiment and a lesson of at least a few words." }, 400);
  const r = await proposeLesson(createServiceClient(), { tenantId: g.a.ctx.tenantId, clientId: g.client.id, userId: g.a.ctx.userId, experimentId: parsed.data.experiment_id, lesson: parsed.data.lesson });
  if (!r.ok) return json({ error: r.error }, r.status);
  return json({ lesson: r.lesson }, 201);
}
