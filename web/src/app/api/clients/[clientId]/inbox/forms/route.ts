import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { MAX_FORMS, followForms, listForms, listPages, unfollow } from "@/lib/leadbox/forms";
import { failure, inboxApi, keyMissing } from "@/lib/leadbox/http";
import { createLimiter } from "@/lib/ratelimit";

export const maxDuration = 60;
type Ctx = { params: Promise<{ clientId: string }> };
const limiter = createLimiter({ limit: 30, windowMs: 60_000 });
const TOO_MANY = "That was a lot of requests. Wait a minute, then try again.";
const Account = z.string().regex(/^act_\d{1,30}$/);
const Id = z.string().regex(/^\d{5,30}$/);

/** Owner only. Without a page: the Pages this ad account may use. With one: its lead forms. No leads are read here. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  if (isDemo(a.client)) return json({ error: DEMO_BLOCKED }, 409);
  const sp = new URL(request.url).searchParams;
  const q = z.object({ account: Account, page: Id.nullable() }).safeParse({ account: sp.get("account"), page: sp.get("page") });
  if (!q.success) return json({ error: "Choose an ad account and a Page." }, 400);
  if (!limiter.hit(a.client.id)) return json({ error: TOO_MANY }, 429);
  try {
    const r = q.data.page ? await listForms(a.svc, a.client, q.data.account, q.data.page) : await listPages(a.svc, a.client, q.data.account);
    return r.ok ? json(r) : json({ error: r.error }, r.status);
  } catch (e) {
    return failure(e, "Could not load this. Try again in a moment.");
  }
}

const Body = z.object({ account: Account, page_id: Id, form_ids: z.array(Id).max(MAX_FORMS).transform((v) => [...new Set(v)]) }).strict();

export async function PUT(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  const body = Body.safeParse(await readJson(request));
  if (!body.success) return json({ error: "Choose an ad account, a Page and its forms." }, 400);
  if (isDemo(a.client)) return json({ error: DEMO_BLOCKED }, 409);
  const off = keyMissing();
  if (off) return off;
  if (!limiter.hit(a.client.id)) return json({ error: TOO_MANY }, 429);
  try {
    const r = await followForms(a.svc, a.client, body.data);
    return r.ok ? json(r) : json({ error: r.error }, r.status);
  } catch (e) {
    return failure(e, "Could not save this. Try again in a moment.");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  const body = z.object({ id: z.uuid() }).strict().safeParse(await readJson(request));
  if (!body.success) return json({ error: "Choose a form." }, 400);
  if (isDemo(a.client)) return json({ error: DEMO_BLOCKED }, 409);
  try {
    return (await unfollow(a.svc, a.client.id, body.data.id)) ? json({ ok: true }) : json({ error: "That form is not followed." }, 404);
  } catch (e) {
    return failure(e, "Could not save this. Try again in a moment.");
  }
}
