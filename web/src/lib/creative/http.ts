import { json } from "@/lib/api";
import { guard, type Guarded } from "@/lib/experiments/http";
import { can, type Capability } from "@/lib/roles/can";

/** Front door of the concept and image routes: same origin on writes, session tenant, client (foreign = 404), role. */
export async function gate(request: Request, params: Promise<{ clientId: string }>, opts: { mutate?: boolean; cap?: Capability; denied?: string } = {}): Promise<Guarded | Response> {
  const g = await guard(request, params, { mutate: !!opts.mutate });
  if (g instanceof Response) return g;
  if (opts.cap && !can(g.a.ctx.role, opts.cap)) return json({ error: opts.denied ?? "Your role cannot do that." }, 403);
  return g;
}

export const NOT_SET_UP = "This part is not set up yet. Ask the platform admin to run the database update 016_creative_images.sql.";

/** True when a table, function or bucket from migration 016 does not exist yet. Any other database error is a real failure. */
export function isMissing(error: unknown): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (!e) return false;
  return ["42P01", "42883", "PGRST202", "PGRST205"].includes(e.code ?? "") || /bucket not found/i.test(e.message ?? "");
}

export type Result<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
export const dbError = (error: unknown): { ok: false; status: number; error: string } =>
  isMissing(error) ? { ok: false, status: 409, error: NOT_SET_UP } : { ok: false, status: 500, error: "Could not reach the saved data. Try again." };
