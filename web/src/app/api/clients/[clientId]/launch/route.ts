import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { LaunchBody, launch } from "@/lib/launch/launch";

type Ctx = { params: Promise<{ clientId: string }> };

/** Owner only. Creates a PAUSED campaign or ad set through the hub builder. Nothing is ever activated here. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: "Only the agency owner can create campaigns in Meta." }, 403);
  const parsed = LaunchBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the form: " + (parsed.error.issues[0]?.message ?? "invalid input") }, 400);
  const r = await launch(a, client, parsed.data);
  return json(r.body, r.status);
}
