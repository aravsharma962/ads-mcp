import { apiContext, getOwnedClient, json, notFound } from "@/lib/api";
import { DEMO_BLOCKED, isDemo } from "@/lib/demo/guard";
import { googleFailure, googleTool } from "@/lib/google/load";
import { callbackUrl, newState, setCookie } from "@/lib/google/state";
import { saveState, unlinkAll } from "@/lib/google/store";
import { createLimiter } from "@/lib/ratelimit";
import { assertSameOrigin } from "@/lib/security/origin";
import { createServiceClient } from "@/lib/supabase/service";

type Ctx = { params: Promise<{ clientId: string }> };
const FORBIDDEN = () => json({ error: "Only the agency owner can connect or disconnect Google Ads." }, 403);
const perUser = createLimiter({ limit: 20, windowMs: 10 * 60_000 });

/** Owner only. Answers with the address of Google's own permission page. */
export async function POST(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return FORBIDDEN();
  if (isDemo(client)) return json({ error: DEMO_BLOCKED }, 409);
  if (!perUser.hit(a.ctx.userId)) return json({ error: "Too many tries. Wait a few minutes, then try again." }, 429);
  const back = callbackUrl();
  if (!back) return json({ error: "The web address of this app is not set yet. The platform admin has to set APP_URL." }, 409);
  const home = new URL(back).origin;
  // The browser must come back to the same address it left from, or its cookie would be missing there.
  if (request.headers.get("origin") !== home) return json({ error: `Open the app at ${home} and connect from there.` }, 409);
  const s = newState({ userId: a.ctx.userId, tenantId: a.ctx.tenantId });
  try {
    const [r] = await Promise.all([
      googleTool(a.ctx.tenantId, client, "auth_url", { redirect_uri: back, state: s.state, code_challenge: s.challenge }),
      saveState(createServiceClient(), { hash: s.hash, tenantId: a.ctx.tenantId, clientId: client.id, userId: a.ctx.userId }),
    ]);
    if (typeof r?.url !== "string" || !r.url.startsWith("https://accounts.google.com/")) throw new Error("unexpected address");
    return json({ url: r.url }, 200, { "set-cookie": setCookie(s.hash, s.verifier, home.startsWith("https:")), "cache-control": "no-store" });
  } catch (e) {
    return googleFailure(e, "Could not start the connection. Try again in a moment.");
  }
}

/** Owner only. Ends the agency's Google connection, for every client. */
export async function DELETE(request: Request, { params }: Ctx) {
  const blocked = assertSameOrigin(request);
  if (blocked) return blocked;
  const a = await apiContext();
  if (a instanceof Response) return a;
  const client = await getOwnedClient(a.db, a.ctx.tenantId, (await params).clientId);
  if (!client) return notFound();
  if (a.ctx.role !== "owner") return FORBIDDEN();
  if (isDemo(client)) return json({ error: DEMO_BLOCKED }, 409);
  try {
    const r = await googleTool(a.ctx.tenantId, client, "disconnect");
    await unlinkAll(createServiceClient(), a.ctx.tenantId);
    return json({ ok: true, ended_at_google: r?.revoked === true });
  } catch (e) {
    return googleFailure(e, "Could not disconnect Google Ads. Try again in a moment.");
  }
}
