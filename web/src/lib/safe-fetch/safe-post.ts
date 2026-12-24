import "server-only";
import http from "node:http";
import https from "node:https";
import { SafeFetchError, guardedLookup, validatePublicUrl, type SafeFetchOptions } from "./safe-fetch";

/** https only, on the normal port. Throws SafeFetchError with a message that is safe to show. */
export function validateWebhookUrl(raw: string): URL {
  const u = validatePublicUrl(raw);
  if (u.protocol !== "https:" || u.port) throw new SafeFetchError("invalid_url", "Use an https address without a port number.");
  return u;
}

type PostOptions = Pick<SafeFetchOptions, "timeoutMs" | "_lookup" | "_isAllowedIp"> & { /** Test seam only. */ _allowPlainHttp?: boolean };

/**
 * Sends JSON to a user-supplied address with the same private-address protection as safeFetchText.
 * Redirects are never followed, and the answer's body is thrown away. Resolves with the status code.
 */
export async function safePostJson(raw: string, body: string, headers: Record<string, string>, opts: PostOptions = {}): Promise<number> {
  const u = opts._allowPlainHttp ? validatePublicUrl(raw, true) : validateWebhookUrl(raw);
  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
    const req = (u.protocol === "https:" ? https : http).request(u, {
      method: "POST", lookup: guardedLookup(opts), agent: false,
      headers: { ...headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(body)), "user-agent": "AdsPlatformBot/1.0" },
    }, (res) => {
      const status = res.statusCode ?? 0;
      done(() => resolve(status));
      res.on("error", () => { /* the answer is not read */ });
      res.destroy();
    });
    const timer = setTimeout(() => { req.destroy(); done(() => reject(new SafeFetchError("timeout", "That address took too long to answer."))); }, opts.timeoutMs ?? 8000);
    req.on("error", (e) => done(() => reject(e instanceof SafeFetchError ? e : new SafeFetchError("failed", "Could not reach that address."))));
    req.end(body);
  });
}
