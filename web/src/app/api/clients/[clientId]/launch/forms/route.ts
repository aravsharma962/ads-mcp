import { assertSameOrigin } from "@/lib/security/origin";
import { apiContext, getOwnedClient, json, notFound, readJson } from "@/lib/api";
import { FormBody, FormsQuery, createForm, listForms } from "@/lib/launch/lookup";

type Ctx = { params: Promise<{ clientId: string }> };
const OWNER_ONLY = "Only the agency owner can use lead forms.";

/** Owner only. The active instant forms of a Page. Never the leads themselves. */
export async function GET(request: Request, { params }: Ctx) {
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: OWNER_ONLY }, 403);
  const parsed = FormsQuery.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return json({ error: "Enter the Page ID, numbers only." }, 400);
  const r = await listForms(a, client, parsed.data);
  return r.ok ? json({ forms: r.forms }) : json({ error: r.error }, r.status);
}

/** Owner only. Makes one instant form on the Page. Forms cannot be edited or deleted afterwards. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return json({ error: OWNER_ONLY }, 403);
  const parsed = FormBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: "Check the form: " + (parsed.error.issues[0]?.message ?? "invalid input") }, 400);
  const r = await createForm(a, client, parsed.data);
  return r.ok ? json({ id: r.id }, 201) : json({ error: r.error }, r.status);
}
