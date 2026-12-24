import { json, UUID_RE } from "@/lib/api";
import { createLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";
import { eraseEvent, insertEvent, readCappedBody } from "@/lib/revenue/store";
import { cancelForWithdrawal, enqueueEvent } from "@/lib/revenue/meta-feedback";
import { handOverToEntylo, stopSharing } from "@/lib/leadbox/outcomes";
import { MAX_BODY_BYTES, deriveSecret, parseEvent, timestampOk, verifySignature } from "@/lib/revenue/webhook";

/**
 * ENTYLO revenue feedback. Machine to machine: no cookies, so no origin check. The signature is the login.
 * Every authentication failure (bad signature, stale timestamp, unknown client, client switched off) returns the
 * same 401 so the endpoint cannot be used to find out which clients exist.
 *
 * Nothing is sent to Meta from here. When the owner has opted this client in, a consented event is put in a queue
 * (see lib/revenue/meta-feedback); withdrawing consent takes it out again.
 */
// Before the signature is checked the only thing we trust is the network address, so that is the only thing limited
// there. A per-client limit exists too, but it is spent only by requests that proved they hold the client's secret, so
// an attacker who merely names a victim client id cannot use up the victim's allowance.
const perIp = createLimiter({ limit: 60, windowMs: 60_000 });
const perClient = createLimiter({ limit: 120, windowMs: 60_000 });

function callerIp(request: Request): string {
  const fwd = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (fwd || request.headers.get("x-real-ip")?.trim() || "unknown").slice(0, 64).toLowerCase();
}
const TOO_MANY = () => json({ error: "Too many requests." }, 429, { "retry-after": "60" });

const UNAUTHORIZED = () => json({ error: "Unauthorized." }, 401);

export async function POST(request: Request) {
  const master = process.env.ENTYLO_WEBHOOK_MASTER_KEY ?? "";
  if (master.length < 16) return json({ error: "This service is not available right now." }, 503);

  const clientId = (request.headers.get("x-entylo-client") ?? "").trim();
  if (!perIp.hit(`entylo-ip:${callerIp(request)}`)) return TOO_MANY();

  const raw = await readCappedBody(request, MAX_BODY_BYTES);
  if (raw === null) return json({ error: "Request too large." }, 413);

  const ts = request.headers.get("x-entylo-timestamp");
  const sig = request.headers.get("x-entylo-signature");
  const svc = createServiceClient();

  let tenantId: string | null = null;
  let secret = deriveSecret(master, "no-such-client", 0);       // dummy, so unknown clients cost the same work
  if (UUID_RE.test(clientId)) {
    const { data } = await svc.from("revenue_settings").select("tenant_id, enabled, secret_version").eq("client_id", clientId.toLowerCase()).maybeSingle();
    const row = data as { tenant_id?: string; enabled?: boolean; secret_version?: number } | null;
    if (row?.enabled === true && typeof row.tenant_id === "string" && Number.isInteger(row.secret_version) && (row.secret_version as number) >= 1) {
      tenantId = row.tenant_id;
      secret = deriveSecret(master, clientId.toLowerCase(), row.secret_version as number);
    }
  }
  const signatureOk = verifySignature(secret, ts ?? "", raw, sig);
  if (!tenantId || !signatureOk || !timestampOk(ts, Date.now())) return UNAUTHORIZED();
  if (!perClient.hit(`entylo-client:${clientId.toLowerCase()}`)) return TOO_MANY();

  let body: unknown;
  try { body = JSON.parse(raw); } catch { return json({ error: "The body is not valid JSON." }, 400); }

  const parsed = parseEvent(body, Date.now());
  if (!parsed.ok) return json({ error: "Some fields are missing, wrong or not accepted.", fields: parsed.fields }, 422);

  // No consent: acknowledge so ENTYLO does not retry, keep nothing, and erase the same event if we already hold it
  // (consent withdrawn after it was first sent). Only the exact (event_name, dedup_key) of this client is touched.
  if (!parsed.event.consent) {
    // Stop anything still waiting for Meta first: if the erase then fails, ENTYLO retries and nothing has gone out.
    const cancelled = await cancelForWithdrawal(svc, clientId.toLowerCase(), parsed.event);
    if (cancelled === null || !(await stopSharing(svc, clientId.toLowerCase(), parsed.event.meta_lead_id))) return json({ error: "Could not save the event." }, 500);
    const erased = await eraseEvent(svc, clientId.toLowerCase(), parsed.event.event_name, parsed.event.dedup_key);
    if (erased === null) return json({ error: "Could not save the event." }, 500);
    return json(erased > 0 ? { accepted: true, stored: false, erased: true } : { accepted: true, stored: false }, 202);
  }

  const result = await insertEvent(svc, tenantId, clientId.toLowerCase(), parsed.event);
  // The same stage marked in the lead inbox gives way to ENTYLO's event, so nobody is counted, or sent to Meta, twice.
  const inbox = result === "created" || result === "duplicate" ? await handOverToEntylo(svc, clientId.toLowerCase(), parsed.event) : "none";
  if (inbox === null) return json({ error: "Could not save the event." }, 500);
  // A failure here answers 500, so ENTYLO sends the event again and it is queued then (the event itself is a duplicate).
  if ((result === "created" || result === "duplicate")
    && !(await enqueueEvent(svc, tenantId, clientId.toLowerCase(), parsed.event, Date.now(), inbox === "told"))) return json({ error: "Could not save the event." }, 500);
  if (result === "created") return json({ ok: true }, 201);
  if (result === "duplicate") return json({ ok: true, duplicate: true }, 200);
  if (result === "conflict") return json({ error: "conflict" }, 409);
  return json({ error: "Could not save the event." }, 500);
}
