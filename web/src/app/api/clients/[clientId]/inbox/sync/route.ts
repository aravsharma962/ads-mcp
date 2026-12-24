import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { failure, inboxApi, keyMissing } from "@/lib/leadbox/http";
import { syncClient } from "@/lib/leadbox/sync";
import { createLimiter } from "@/lib/ratelimit";

export const maxDuration = 60;
type Ctx = { params: Promise<{ clientId: string }> };
const limiter = createLimiter({ limit: 40, windowMs: 60_000 });

/** Owner and manager. Reads the next few pages of leads; the browser calls again while `more` is true. */
export async function POST(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "contacts");
  if (a instanceof Response) return a;
  const body = z.object({ start: z.boolean().default(false) }).strict().safeParse((await readJson(request)) ?? {});
  if (!body.success) return json({ error: "Could not read this request." }, 400);
  if (isDemo(a.client)) return json({ added: 0, more: false });
  const off = keyMissing();
  if (off) return off;
  if (!limiter.hit(a.client.id)) return json({ error: "Leads were checked many times just now. Wait a minute, then try again." }, 429);
  try {
    return json(await syncClient(a.svc, a.client, body.data));
  } catch (e) {
    return failure(e, "Could not get new leads. Try again in a moment.");
  }
}
