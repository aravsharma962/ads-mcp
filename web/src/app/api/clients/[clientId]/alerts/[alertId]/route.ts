import { z } from "zod";
import { editor, problem } from "@/lib/alerts/http";
import { setAlertStatus } from "@/lib/alerts/store";
import { UUID_RE, json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; alertId: string }> };
const Body = z.object({ status: z.enum(["seen", "closed"]) }).strict();

/** Owner or manager. Marks one alert as seen or closes it. */
export async function PUT(request: Request, { params }: Ctx) {
  const { clientId, alertId } = await params;
  const e = await editor(request, clientId);
  if (e instanceof Response) return e;
  if (!UUID_RE.test(alertId)) return notFound();
  const parsed = Body.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Choose seen or closed." }, 400);
  try {
    const n = await setAlertStatus(createServiceClient(), e.client.id, alertId, parsed.data.status);
    return n === 1 ? json({ ok: true }) : json({ error: "This alert has already changed. Reload the page." }, 409);
  } catch (err) {
    return problem(err, "Could not save this.");
  }
}
