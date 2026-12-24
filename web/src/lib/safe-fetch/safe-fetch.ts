import "server-only";
import { lookup as dnsLookup } from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/**
 * SSRF-safe fetcher for user-supplied public URLs (Brain sources, competitor and landing pages).
 * - http/https only, default ports only, no credentials in the URL
 * - the address is checked at connect time, so DNS rebinding cannot swap in a private address
 * - redirects are followed by hand (max 3) and every hop is checked again
 * - 8 second timeout, 1 MB body cap, text-like content types only
 * Errors carry a short, safe message. Nothing about the internal network is ever reported.
 */

export class SafeFetchError extends Error {
  constructor(public code: "invalid_url" | "blocked" | "too_large" | "timeout" | "bad_type" | "failed" | "too_many_redirects", message: string) {
    super(message);
  }
}

export type SafeFetchResult = { url: string; status: number; contentType: string; text: string };
export type SafeFetchOptions = {
  maxBytes?: number; timeoutMs?: number; maxRedirects?: number;
  /** Test seams only. Never wired to user input. */
  _lookup?: typeof dnsLookup; _isAllowedIp?: (ip: string) => boolean; _allowPlainPorts?: boolean;
};

const ALLOWED_TYPES = /^(text\/(html|plain|csv|markdown|xml)|application\/(xhtml\+xml|xml|json))\b/i;

function ipv4Blocked(p: number[]): boolean {
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 0) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51) || (a === 203 && b === 0) || a >= 224;
}

/** Expands any valid IPv6 text form (compressed, long, trailing dotted IPv4, zone id) into 8 numbers, or null. */
function ipv6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const dotted = s.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted) {
    const q = dotted[2].split(".").map(Number);
    if (q.length !== 4 || q.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
    s = `${dotted[1]}${((q[0] << 8) | q[1]).toString(16)}:${((q[2] << 8) | q[3]).toString(16)}`;
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part === "" ? [] : part.split(":"));
  const head = parse(halves[0]);
  const tail = halves.length === 2 ? parse(halves[1]) : [];
  const fill = 8 - head.length - tail.length;
  if (halves.length === 2 ? fill < 1 : fill !== 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? fill : 0).fill("0"), ...tail];
  if (all.length !== 8 || all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

/** True for any address that is not a normal public unicast address. */
export function isBlockedIp(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 4) return ipv4Blocked(ip.split(".").map(Number));
  if (v !== 6) return true;   // not an IP at all
  const g = ipv6Groups(ip);
  if (!g) return true;
  const [a, b, c, d, e, f, x, y] = g;
  // IPv4-mapped (::ffff:a.b.c.d): judged as the IPv4 address it carries.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0xffff) return ipv4Blocked([x >> 8, x & 255, y >> 8, y & 255]);
  // ::/96 covers "::", "::1" and every deprecated IPv4-compatible form (::a.b.c.d). None of it is public.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 && f === 0) return true;
  if ((a & 0xfe00) === 0xfc00) return true;                 // fc00::/7 unique local
  if ((a & 0xffc0) === 0xfe80) return true;                 // fe80::/10 link-local
  if ((a & 0xffc0) === 0xfec0) return true;                 // fec0::/10 site-local (deprecated)
  if ((a & 0xff00) === 0xff00) return true;                 // ff00::/8 multicast
  if (a === 0x2001 && b === 0) return true;                 // 2001::/32 Teredo
  if (a === 0x2001 && b === 0x0db8) return true;            // 2001:db8::/32 documentation
  if (a === 0x2002) return true;                            // 2002::/16 6to4 (can embed any IPv4)
  if (a === 0x0064 && b === 0xff9b) return true;            // 64:ff9b::/32 NAT64 (embeds IPv4)
  if (a === 0x0100 && b === 0 && c === 0 && d === 0) return true;   // 100::/64 discard-only
  return false;
}

/** Parses and checks the URL shape. Throws SafeFetchError("invalid_url" | "blocked"). */
export function validatePublicUrl(raw: string, allowAnyPort = false): URL {
  let u: URL;
  try { u = new URL(raw); } catch { throw new SafeFetchError("invalid_url", "That is not a valid web address."); }
  if (u.protocol !== "http:" && u.protocol !== "https:") throw new SafeFetchError("invalid_url", "Only http and https addresses are allowed.");
  if (u.username || u.password) throw new SafeFetchError("invalid_url", "Addresses with a username or password are not allowed.");
  if (!allowAnyPort && u.port && u.port !== "80" && u.port !== "443") throw new SafeFetchError("blocked", "That address cannot be fetched.");
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal") || (!host.includes(".") && !net.isIP(host))) {
    throw new SafeFetchError("blocked", "That address cannot be fetched.");
  }
  if (net.isIP(host) && isBlockedIp(host)) throw new SafeFetchError("blocked", "That address cannot be fetched.");
  return u;
}

/** DNS lookup that refuses private addresses. Runs at connect time on the address that will really be used. */
export function guardedLookup(o: Pick<SafeFetchOptions, "_lookup" | "_isAllowedIp">): typeof dnsLookup {
  const allowed = o._isAllowedIp ?? ((ip: string) => !isBlockedIp(ip));
  const base = o._lookup ?? dnsLookup;
  return ((hostname: string, options: unknown, cb: (...a: unknown[]) => void) => {
    (base as (h: string, o: unknown, c: (...a: unknown[]) => void) => void)(hostname, { ...(options as object), all: true }, (err: unknown, addrs: unknown) => {
      if (err) return cb(err);
      const list = addrs as { address: string; family: number }[];
      if (!list.length || list.some((a) => !allowed(a.address))) return cb(new SafeFetchError("blocked", "That address cannot be fetched."));
      if ((options as { all?: boolean })?.all) return cb(null, list);
      return cb(null, list[0].address, list[0].family);
    });
  }) as unknown as typeof dnsLookup;
}

type Kind = { types: RegExp; accept: string; badType: string };
const TEXT: Kind = { types: ALLOWED_TYPES, accept: "text/html,text/plain,text/csv,application/json;q=0.8", badType: "That address is not a web page or text file." };
const IMAGE: Kind = { types: /^image\/(png|jpeg|webp)\b/i, accept: "image/png,image/jpeg,image/webp", badType: "That address is not a PNG, JPEG or WebP image." };

function once(u: URL, o: Required<Pick<SafeFetchOptions, "maxBytes" | "timeoutMs">> & SafeFetchOptions, kind: Kind): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  const lookup = guardedLookup(o);
  return new Promise((resolve, reject) => {
    const mod = u.protocol === "https:" ? https : http;
    let settled = false;
    const done = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn(); } };
    const req = mod.request(u, { method: "GET", lookup, headers: { "user-agent": "AdsPlatformBot/1.0", accept: kind.accept } }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); return done(() => resolve({ status, headers: res.headers, body: Buffer.alloc(0) })); }
      const ct = String(res.headers["content-type"] ?? "");
      if (!kind.types.test(ct)) { res.resume(); req.destroy(); return done(() => reject(new SafeFetchError("bad_type", kind.badType))); }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on("data", (c: Buffer) => {
        size += c.length;
        if (size > o.maxBytes) { req.destroy(); done(() => reject(new SafeFetchError("too_large", "That page is too large."))); return; }
        chunks.push(c);
      });
      res.on("end", () => done(() => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) })));
      res.on("error", () => done(() => reject(new SafeFetchError("failed", "Could not read that address."))));
    });
    const timer = setTimeout(() => { req.destroy(); done(() => reject(new SafeFetchError("timeout", "That address took too long to answer."))); }, o.timeoutMs);
    req.on("error", (e) => done(() => reject(e instanceof SafeFetchError ? e : new SafeFetchError("failed", "Could not reach that address."))));
    req.end();
  });
}

export async function safeFetchText(raw: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResult> {
  const { body, ...rest } = await follow(raw, opts, TEXT);
  return { ...rest, text: body.toString("utf8") };
}

/** Downloads a PNG, JPEG or WebP. The declared type is not proof: the caller must still check the bytes. */
export async function safeFetchImage(raw: string, opts: SafeFetchOptions = {}): Promise<Buffer> {
  return (await follow(raw, opts, IMAGE)).body;
}

async function follow(raw: string, opts: SafeFetchOptions, kind: Kind): Promise<Omit<SafeFetchResult, "text"> & { body: Buffer }> {
  const o = { maxBytes: 1_000_000, timeoutMs: 8000, maxRedirects: 3, ...opts };
  let url = validatePublicUrl(raw, !!opts._allowPlainPorts);
  for (let hop = 0; hop <= o.maxRedirects; hop++) {
    const r = await once(url, o, kind);
    if (r.status >= 300 && r.status < 400) {
      const loc = r.headers.location;
      if (!loc) throw new SafeFetchError("failed", "Could not read that address.");
      let next: URL;
      try { next = new URL(loc, url); } catch { throw new SafeFetchError("invalid_url", "That address redirects somewhere invalid."); }
      url = validatePublicUrl(next.toString(), !!opts._allowPlainPorts);
      continue;
    }
    if (r.status < 200 || r.status >= 300) throw new SafeFetchError("failed", `That address answered with status ${r.status}.`);
    return { url: url.toString(), status: r.status, contentType: String(r.headers["content-type"] ?? ""), body: r.body };
  }
  throw new SafeFetchError("too_many_redirects", "That address redirects too many times.");
}
