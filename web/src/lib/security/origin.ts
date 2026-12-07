/**
 * Same-origin guard for cookie-authenticated mutating routes (CSRF defence in depth).
 * Browsers always send Origin on POST/PUT/PATCH/DELETE, so a mutating request with no Origin and no
 * Referer is not from our pages and is refused. Returns null when allowed, or a 403 Response.
 */
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

type Options = { allowMachine?: boolean };

function blocked(): Response {
  return new Response(JSON.stringify({ error: "cross_origin_blocked" }), {
    status: 403,
    headers: { "content-type": "application/json" },
  });
}

function ownHost(request: Request): string {
  const fwd = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  if (fwd) return fwd.toLowerCase();
  const host = request.headers.get("host")?.trim();
  if (host) return host.toLowerCase();
  try {
    return new URL(request.url).host.toLowerCase();
  } catch {
    return "";
  }
}

function extraOrigins(): string[] {
  return (process.env.APP_ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
}

export function assertSameOrigin(request: Request, opts: Options = {}): Response | null {
  if (!MUTATING.has(request.method.toUpperCase())) return null;

  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const raw = origin && origin !== "" ? origin : referer;

  if (!raw) {
    // No browser provenance. Only a trusted machine header may pass, and only if the route opted in.
    if (opts.allowMachine && request.headers.get("x-cron-secret")) return null;
    return blocked();
  }
  if (raw === "null") return blocked();

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return blocked();
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return blocked();

  const own = ownHost(request);
  if (own && parsed.host.toLowerCase() === own) return null;
  if (extraOrigins().includes(parsed.origin.toLowerCase())) return null;
  return blocked();
}
