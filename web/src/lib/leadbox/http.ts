import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { apiContext, getOwnedClient, json, notFound, type ClientRow } from "@/lib/api";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";
import { keyState } from "./crypto";
import { NOT_SET_UP, NO_KEY, NotSetUpError } from "./db";
import { canSeeContacts } from "./store";

/** Contact details must not stay in any cache. */
export const PRIVATE = { "cache-control": "private, no-store" };
type Need = "member" | "contacts" | "owner";
export type InboxApi = { client: ClientRow; svc: SupabaseClient; role: string; userId: string };

/** Origin (for changes), session, client of this agency, role: in that order. The service client is used only after all four. */
export async function inboxApi(request: Request, params: Promise<{ clientId: string }>, need: Need): Promise<InboxApi | Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (need === "owner" && a.ctx.role !== "owner") return json({ error: "Only the agency owner can do this." }, 403);
  if (need === "contacts" && !canSeeContacts(a.ctx.role)) return json({ error: "Only the agency owner and managers can work with leads." }, 403);
  return { client, svc: createServiceClient() as unknown as SupabaseClient, role: a.ctx.role, userId: a.ctx.userId };
}

export const keyMissing = (): Response | null => (keyState() === "ok" ? null : json({ error: NO_KEY }, 409));

/** Never passes on what went wrong inside: that text could quote a lead. */
export function failure(e: unknown, message: string): Response {
  if (e instanceof NotSetUpError) return json({ error: NOT_SET_UP }, 503);
  console.error("lead inbox request failed");
  return json({ error: message }, 500);
}
