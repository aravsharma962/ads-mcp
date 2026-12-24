import { z } from "zod";
import { UUID_RE, json, notFound, readJson } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { failure, inboxApi, keyMissing } from "@/lib/leadbox/http";
import { deleteLeads, saveLead } from "@/lib/leadbox/store";
import { INBOX_STATUSES, NOTE_MAX, type SaveResponse } from "@/lib/leadbox/types";

type Ctx = { params: Promise<{ clientId: string; leadId: string }> };
const Body = z.object({
  status: z.enum(INBOX_STATUSES).optional(),
  amount: z.number().min(0).max(1e9).nullable().optional(),
  note: z.string().transform((s) => s.replace(/\r\n?/g, "\n").trim()).pipe(z.string().max(NOTE_MAX)).nullable().optional(),
}).strict().refine((v) => v.status !== undefined || v.amount !== undefined || v.note !== undefined);

/** Owner and manager: status, sale amount, note. */
export async function PATCH(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "contacts");
  if (a instanceof Response) return a;
  const body = Body.safeParse(await readJson(request));
  if (!body.success) return json({ error: `Choose a status from the list. A sale amount is a number, and a note has at most ${NOTE_MAX} characters.` }, 400);
  if (isDemo(a.client)) return json({ status: body.data.status ?? "new", sale_amount: body.data.amount ?? null, counted: "no", told_meta: false, demo: true } satisfies SaveResponse);
  const { leadId } = await params;
  if (!UUID_RE.test(leadId)) return notFound();
  const off = keyMissing();
  if (off) return off;
  try {
    const r = await saveLead(a.svc, a.client, leadId, body.data);
    if (r === null) return json({ error: "This lead is not here any more. Reload the page." }, 404);
    if (r === "changed") return json({ error: "Someone else changed this lead a moment ago. Reload the page, then try again." }, 409);
    return json(r);
  } catch (e) {
    return failure(e, "Could not save this. Try again in a moment.");
  }
}

/** Owner only: removes the person's details and the results recorded for this lead. */
export async function DELETE(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  if (isDemo(a.client)) return json({ error: DEMO_BLOCKED }, 409);
  const { leadId } = await params;
  if (!UUID_RE.test(leadId)) return notFound();
  try {
    const { deleted } = await deleteLeads(a.svc, a.client.id, leadId);
    return deleted > 0 ? json({ ok: true }) : json({ error: "This lead is not here any more. Reload the page." }, 404);
  } catch (e) {
    return failure(e, "Could not delete this lead. Try again in a moment.");
  }
}
