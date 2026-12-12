import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, UUID_RE, type Api, type ClientRow } from "@/lib/api";
import { can, type Capability } from "@/lib/roles/can";

export type Guarded = { a: Api; client: ClientRow };

/**
 * Shared front door for the experiments and lessons routes: same-origin check on writes, tenant from the session,
 * client lookup (a foreign client is a 404), then the role check. Returns a Response to send back, or the checked context.
 */
export async function guard(request: Request, params: Promise<{ clientId: string }>, opts: { mutate: boolean; cap?: Capability }): Promise<Guarded | Response> {
  if (opts.mutate) {
    const blocked = assertSameOrigin(request);
    if (blocked) return blocked;
  }
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (opts.cap && !can(a.ctx.role, opts.cap)) {
    return json({ error: opts.cap === "edit_profile" ? "Only the agency owner or a manager can review lessons." : "You do not have permission to change experiments." }, 403);
  }
  return { a, client };
}

export const isUuid = (s: string) => UUID_RE.test(s);
