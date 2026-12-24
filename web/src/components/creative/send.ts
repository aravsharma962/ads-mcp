export type Sent<T> = { ok: true; data: T } | { ok: false; error: string };

/** One request with a message that is ready to show when it fails. A Blob is sent as it is; anything else as JSON. */
export async function send<T = unknown>(url: string, method: string, body?: unknown): Promise<Sent<T>> {
  try {
    const file = body instanceof Blob;
    const res = await fetch(url, { method, headers: { "content-type": file ? body.type || "application/octet-stream" : "application/json" }, body: body === undefined ? undefined : file ? body : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, error: data.error ?? (res.status === 413 ? "The image is too large." : "Something went wrong. Try again.") };
    return { ok: true, data };
  } catch {
    return { ok: false, error: "Could not reach the server. Try again." };
  }
}
