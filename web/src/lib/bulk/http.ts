import { json, notFound, UUID_RE } from "@/lib/api";
import { guard, type Guarded } from "@/lib/experiments/http";

const OWNER_ONLY = "Only the agency owner can plan and create ads in bulk.";

/** Same origin on writes, tenant from the session, client of that tenant (else 404), then the owner check. Any member may read. */
export async function bulkGate(request: Request, params: Promise<{ clientId: string; jobId?: string }>, mutate: boolean): Promise<Guarded | Response> {
  const g = await guard(request, params, { mutate });
  if (g instanceof Response) return g;
  if (mutate && g.a.ctx.role !== "owner") return json({ error: OWNER_ONLY }, 403);
  const { jobId } = await params;
  return jobId !== undefined && !UUID_RE.test(jobId) ? notFound() : g;
}
export const NOT_READABLE = "The plan could not be read. Check that no box holds an extremely long text, then try again.";
