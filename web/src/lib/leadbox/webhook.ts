import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/** Meta tells us that a form has a new lead. The message holds ids only; the lead itself is read later, in the normal way. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

const sameText = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

/** Meta's one-time check of the address. Returns the text to send back, or null. */
export function answerChallenge(params: URLSearchParams, token: string): string | null {
  const challenge = params.get("hub.challenge") ?? "";
  if (params.get("hub.mode") !== "subscribe" || !sameText(params.get("hub.verify_token") ?? "", token)) return null;
  return /^[A-Za-z0-9_-]{1,200}$/.test(challenge) ? challenge : null;
}

export function signatureOk(secret: string, rawBody: string, header: string | null): boolean {
  if (!header || !/^sha256=[0-9a-f]{64}$/.test(header)) return false;
  const want = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  return timingSafeEqual(want, Buffer.from(header.slice(7), "hex"));
}

const id = (v: unknown) => { const s = typeof v === "number" || typeof v === "string" ? String(v) : ""; return /^\d{5,30}$/.test(s) ? s : null; };

/** The form ids named in the message. Everything else in it is ignored. */
export function formsIn(body: unknown): string[] {
  const b = body as { object?: unknown; entry?: unknown } | null;
  if (!b || b.object !== "page" || !Array.isArray(b.entry)) return [];
  const out = new Set<string>();
  for (const e of b.entry.slice(0, 1000)) {
    const changes = (e as { changes?: unknown } | null)?.changes;
    for (const c of Array.isArray(changes) ? changes.slice(0, 1000) : []) {
      if ((c as { field?: unknown } | null)?.field !== "leadgen") continue;
      const form = id((c as { value?: { form_id?: unknown } }).value?.form_id);
      if (form) out.add(form);
    }
  }
  return [...out].slice(0, 100);
}
