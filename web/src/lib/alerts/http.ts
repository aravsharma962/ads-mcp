import { apiContext, getOwnedClient, json, notFound, type Api, type ClientRow } from "@/lib/api";
import { can } from "@/lib/roles/can";
import { assertSameOrigin } from "@/lib/security/origin";
import { dbFailure } from "./db";

export const problem = (e: unknown, fallback: string): Response => { const f = dbFailure(e, fallback); return json({ error: f.error }, f.status); };

/** Origin, sign-in, own client and role (owner or manager), in that order. */
export async function editor(request: Request, clientId: string): Promise<{ a: Api; client: ClientRow } | Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, clientId);
  if (!client) return notFound();
  if (!can(a.ctx.role, "edit_profile")) return json({ error: "Only an owner or manager can change alerts and rules." }, 403);
  return { a, client };
}

/** Origin (for changes), sign-in and owner. */
export async function owner(request: Request): Promise<Api | Response> {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  return a.ctx.role === "owner" ? a : json({ error: "Only the agency owner can manage where alerts go." }, 403);
}
