import { editor, problem } from "@/lib/alerts/http";
import { MAX_RULES, RuleBody } from "@/lib/alerts/rules";
import { createRule } from "@/lib/alerts/store";
import { json, readJson } from "@/lib/api";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };

/** Owner or manager. Adds one rule. It is used from the next check on. */
export async function POST(request: Request, { params }: Ctx) {
  const e = await editor(request, (await params).clientId);
  if (e instanceof Response) return e;
  const parsed = RuleBody.safeParse(await readJson(request));
  if (!parsed.success) return json({ error: ruleError(parsed.error.issues) }, 400);
  try {
    const rule = await createRule(createServiceClient(), { tenantId: e.a.ctx.tenantId, clientId: e.client.id, userId: e.a.ctx.userId }, parsed.data);
    return rule ? json({ rule }, 201) : json({ error: `A client can have ${MAX_RULES} rules. Delete one first.` }, 409);
  } catch (err) {
    return problem(err, "Could not save the rule.");
  }
}

const ruleError = (issues: { code: string; message: string }[]) => issues.find((i) => i.code === "custom")?.message ?? "Enter a number above 0, and check the other choices.";
