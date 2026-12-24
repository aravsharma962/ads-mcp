import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * The proof that a visitor coming back from Google is the same person, in the same browser, who pressed Connect:
 *  - the state is random and signed for one user of one agency,
 *  - its hash is stored once and deleted on first use (lib/google/store.ts),
 *  - the browser holds a cookie with the PKCE secret, without which Google's code is worthless.
 */
export const STATE_MINUTES = 10;
export const COOKIE = "google_connect";
type Who = { userId: string; tenantId: string };

const b64 = (b: Buffer) => b.toString("base64url");
export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

function sign(nonce: string, who: Who): string {
  const secret = process.env.HUB_SERVICE_SECRET;
  if (!secret) throw new Error("HUB_SERVICE_SECRET is not set");
  const key = createHmac("sha256", secret).update("google-connect-state-v1").digest();
  return b64(createHmac("sha256", key).update(`${nonce}|${who.userId}|${who.tenantId}`).digest());
}

export function newState(who: Who) {
  const nonce = b64(randomBytes(32)), verifier = b64(randomBytes(32));
  const state = `${nonce}.${sign(nonce, who)}`;
  return { state, hash: sha256(state), verifier, challenge: b64(createHash("sha256").update(verifier).digest()) };
}

const same = (a: string, b: string) => {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** The PKCE secret when state and cookie belong together and to this person, else null. */
export function checkState(state: string | null, cookie: string | null, who: Who): { hash: string; verifier: string } | null {
  if (!state || !cookie || state.length > 200) return null;
  const [nonce, mac, extra] = state.split(".");
  if (!nonce || !mac || extra !== undefined || !same(mac, sign(nonce, who))) return null;
  const [hash, verifier] = cookie.split(".");
  if (!hash || !verifier || !/^[A-Za-z0-9_-]{43}$/.test(verifier) || !same(hash, sha256(state))) return null;
  return { hash, verifier };
}

const attrs = (secure: boolean, age: number) => `; Path=/api/google; HttpOnly; SameSite=Lax; Max-Age=${age}${secure ? "; Secure" : ""}`;
export const setCookie = (hash: string, verifier: string, secure: boolean) => `${COOKIE}=${hash}.${verifier}${attrs(secure, STATE_MINUTES * 60)}`;
export const clearCookie = (secure: boolean) => `${COOKIE}=${attrs(secure, 0)}`;
export function readCookie(request: Request): string | null {
  for (const part of (request.headers.get("cookie") ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

/** Where Google sends the person back. It must match the address in Google Cloud exactly, so it comes from APP_URL only. */
export function callbackUrl(): string | null {
  try {
    const u = new URL(process.env.APP_URL ?? "");
    if (u.protocol !== "https:" && u.hostname !== "localhost") return null;
    return `${u.origin}/api/google/callback`;
  } catch {
    return null;
  }
}
