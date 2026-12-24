import "server-only";
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

/**
 * Contact details at rest: AES-256-GCM, a fresh random IV per value, key from LEADS_ENC_KEY (32 bytes, base64).
 * Stored as v1.<iv>.<tag>.<text>, all base64url. The client id, lead id and kind of value are bound in, so a value copied
 * to another lead, client or column does not open. Phone hashes and references use a separate key derived from the same one.
 */
type Kind = "contact" | "note";
type Keys = { enc: Buffer; mac: Buffer };
let cached: { raw: string; keys: Keys } | null = null;

export function keyState(): "ok" | "missing" | "bad" {
  const raw = (process.env.LEADS_ENC_KEY ?? "").trim();
  if (!raw) return "missing";
  return /^[A-Za-z0-9+/]{43}=$/.test(raw) ? "ok" : "bad";
}

function keys(): Keys {
  const raw = (process.env.LEADS_ENC_KEY ?? "").trim();
  if (cached?.raw === raw) return cached.keys;
  if (keyState() !== "ok") throw new Error("LEADS_ENC_KEY is not set correctly");
  const enc = Buffer.from(raw, "base64");
  const mac = Buffer.from(hkdfSync("sha256", enc, Buffer.alloc(0), "leadbox-mac-v1", 32));
  cached = { raw, keys: { enc, mac } };
  return cached.keys;
}

const aad = (kind: Kind, clientId: string, leadId: string) => Buffer.from(JSON.stringify(["v1", kind, clientId, leadId]));

export function seal(text: string, kind: Kind, clientId: string, leadId: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys().enc, iv);
  c.setAAD(aad(kind, clientId, leadId));
  const body = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

/** null when the value was changed, belongs elsewhere, or was saved with another key. */
export function open(value: string, kind: Kind, clientId: string, leadId: string): string | null {
  const [version, iv, tag, body, ...rest] = value.split(".");
  if (version !== "v1" || !iv || !tag || body === undefined || rest.length > 0) return null;
  try {
    const tagBytes = Buffer.from(tag, "base64url");
    if (tagBytes.length !== 16) return null;
    const d = createDecipheriv("aes-256-gcm", keys().enc, Buffer.from(iv, "base64url"), { authTagLength: 16 });
    d.setAAD(aad(kind, clientId, leadId));
    d.setAuthTag(tagBytes);
    return Buffer.concat([d.update(Buffer.from(body, "base64url")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

const mac = (parts: string[]) => createHmac("sha256", keys().mac).update(JSON.stringify(parts)).digest("hex");

/** Same number, same client, same hash. Useless without the key and never comparable between clients. */
export const phoneHash = (clientId: string, digits: string) => mac(["phone", clientId, digits]);
/** Our own name for a lead in conversion_events: always the same for one Meta lead, and says nothing about the person. */
export const inboxRef = (clientId: string, metaLeadId: string) => `inbox_${mac(["lead", clientId, metaLeadId]).slice(0, 32)}`;
