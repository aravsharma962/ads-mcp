import { apiContext, getOwnedClient } from "@/lib/api";
import { isDemo } from "@/lib/demo/guard";
import { googleTool } from "@/lib/google/load";
import { callbackUrl, checkState, clearCookie, readCookie } from "@/lib/google/state";
import { takeState } from "@/lib/google/store";
import { noticeFor, type NoticeCode } from "@/lib/google/notices";
import { createServiceClient } from "@/lib/supabase/service";

const HEADERS = { "cache-control": "no-store", "referrer-policy": "no-referrer" };
const secure = () => callbackUrl()?.startsWith("https:") ?? true;
const go = (path: string) => new Response(null, { status: 303, headers: { ...HEADERS, location: path, "set-cookie": clearCookie(secure()) } });
const stop = (status: number, text: string) =>
  new Response(text, { status, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "set-cookie": clearCookie(secure()) } });

/** Google sends the owner back here. Only codes from a fixed list go into the address we send them on to. */
export async function GET(request: Request) {
  const a = await apiContext();
  if (a instanceof Response) return a.status === 401 ? go("/login") : stop(a.status, "You cannot connect Google Ads with this sign-in.");
  const q = new URL(request.url).searchParams;
  const ok = checkState(q.get("state"), readCookie(request), { userId: a.ctx.userId, tenantId: a.ctx.tenantId });
  const EXPIRED = "This request to connect Google Ads has expired or was already used. Go back to the client's Accounts page and press Connect Google Ads again.";
  if (!ok) return stop(400, EXPIRED);
  let clientId: string | null;
  try { clientId = await takeState(createServiceClient(), { hash: ok.hash, tenantId: a.ctx.tenantId, userId: a.ctx.userId }); } catch { return stop(500, "Something went wrong. Go back and try again."); }
  const client = clientId ? await getOwnedClient(a.db, a.ctx.tenantId, clientId) : null;
  if (!client || isDemo(client)) return stop(400, EXPIRED);
  const back = (code: NoticeCode) => go(`/clients/${client.id}/accounts?google=${code}`);
  if (a.ctx.role !== "owner") return back("not_owner");
  const code = q.get("code"), redirect_uri = callbackUrl();
  if (q.get("error")) return back(q.get("error") === "access_denied" ? "cancelled" : "failed");
  if (!code || code.length > 2000 || !redirect_uri) return back("failed");
  try {
    await googleTool(a.ctx.tenantId, client, "connect", { code, code_verifier: ok.verifier, redirect_uri });
    return back("connected");
  } catch (e) {
    return back(noticeFor(e instanceof Error ? e.message : ""));
  }
}
