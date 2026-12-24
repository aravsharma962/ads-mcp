import { editor, problem } from "@/lib/alerts/http";
import { RuleBody } from "@/lib/alerts/rules";
import { deleteRule, updateRule } from "@/lib/alerts/store";
import { UUID_RE, json, notFound, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string; ruleId: string }> };

/** Owner or manager. Replaces one rule, also to switch it on or off. Its open alerts are closed. */
export async function PUT(request: Request, { params }: Ctx) {
  const { clientId, ruleId } = await params;
  const e = await editor(request, clientId);
  if (e instanceof Response) return e;
  if (!UUID_RE.test(ruleId)) return notFound();
  const parsed = RuleBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: parsed.error.issues.find((i) => i.code === "custom")?.message ?? "Enter a number above 0, and check the other choices." }, 400);
  try {
    const rule = await updateRule(createServiceClient(), e.client.id, ruleId, parsed.data);
    return rule ? json({ rule }) : notFound();
  } catch (err) {
    return problem(err, "Could not save the rule.");
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const { clientId, ruleId } = await params;
  const e = await editor(request, clientId);
  if (e instanceof Response) return e;
  if (!UUID_RE.test(ruleId)) return notFound();
  try {
    return (await deleteRule(createServiceClient(), e.client.id, ruleId)) ? json({ ok: true }) : notFound();
  } catch (err) {
    return problem(err, "Could not delete the rule.");
  }
}
