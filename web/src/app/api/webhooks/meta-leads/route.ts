import { json } from "@/lib/api";
import { MAX_WEBHOOK_BYTES, answerChallenge, formsIn, signatureOk } from "@/lib/leadbox/webhook";
import { readCappedBody } from "@/lib/revenue/store";
import { createServiceClient } from "@/lib/supabase/service";

/**
 * Optional: Meta calls this when someone fills a form. The message holds ids only. It just marks the followed form as due,
 * so the next reading takes it first. Off without META_WEBHOOK_VERIFY_TOKEN and META_APP_SECRET.
 * The answer is always the same, so it says nothing about which forms are followed here.
 */
export async function GET(request: Request) {
  const token = process.env.META_WEBHOOK_VERIFY_TOKEN ?? "";
  if (token.length < 16) return json({ error: "Not found." }, 404);
  const answer = answerChallenge(new URL(request.url).searchParams, token);
  if (answer === null) return json({ error: "Forbidden." }, 403);
  return new Response(answer, { headers: { "content-type": "text/plain; charset=utf-8", "x-content-type-options": "nosniff", "cache-control": "no-store" } });
}

export async function POST(request: Request) {
  const secret = process.env.META_APP_SECRET ?? "";
  if (secret.length < 16) return json({ error: "Not found." }, 404);
  const raw = await readCappedBody(request, MAX_WEBHOOK_BYTES);
  if (raw === null) return json({ error: "Request too large." }, 413);
  if (!signatureOk(secret, raw, request.headers.get("x-hub-signature-256"))) return json({ error: "Unauthorized." }, 401);
  let body: unknown = null;
  try { body = JSON.parse(raw); } catch { /* signed but unreadable: nothing to do */ }
  const forms = formsIn(body);
  if (forms.length > 0) {
    // A missed mark is harmless, because every form is read on schedule anyway. So Meta is never asked to repeat it.
    try {
      const { error } = await createServiceClient().from("lead_inbox_forms").update({ due_at: new Date().toISOString() }).in("form_id", forms).eq("following", true);
      if (error) console.error("a lead notice could not be noted");
    } catch { console.error("a lead notice could not be noted"); }
  }
  return json({ ok: true });
}
