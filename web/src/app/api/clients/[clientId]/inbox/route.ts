import { z } from "zod";
import { json, readJson } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { PRIVATE, failure, inboxApi } from "@/lib/leadbox/http";
import { deleteLeads, loadInbox } from "@/lib/leadbox/store";
import { INBOX_STATUSES } from "@/lib/leadbox/types";

type Ctx = { params: Promise<{ clientId: string }> };
export const maxDuration = 60;
const Query = z.object({ status: z.enum(INBOX_STATUSES).nullable(), offset: z.coerce.number().int().min(0).max(100_000) });

/** Every member may open the inbox. Only owner and manager get names, numbers, answers and notes; others get rows without them. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "member");
  if (a instanceof Response) return a;
  const sp = new URL(request.url).searchParams;
  const q = Query.safeParse({ status: sp.get("status"), offset: sp.get("offset") ?? 0 });
  if (!q.success) return json({ error: "Choose a status from the list." }, 400);
  try {
    return json(await loadInbox(a.svc, a.client, a.role, q.data), 200, PRIVATE);
  } catch (e) {
    return failure(e, "Could not load the leads. Try again in a moment.");
  }
}

/** Deletes every lead of this client from this app. Meta keeps its own copy. */
export async function DELETE(request: Request, { params }: Ctx) {
  const a = await inboxApi(request, params, "owner");
  if (a instanceof Response) return a;
  if (!z.object({ delete_all: z.literal(true) }).strict().safeParse(await readJson(request)).success) return json({ error: "Confirm that all leads should be deleted." }, 400);
  if (isDemo(a.client)) return json({ error: DEMO_BLOCKED }, 409);
  try {
    return json(await deleteLeads(a.svc, a.client.id, null));
  } catch (e) {
    return failure(e, "Could not delete the leads. Try again in a moment.");
  }
}
