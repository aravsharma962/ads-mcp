/** Sends JSON and returns the answer; throws an Error with a message that can be shown. */
export async function send<T>(method: "POST" | "PUT" | "PATCH" | "DELETE", url: string, body?: unknown, fallback = "Could not save this. Try again in a moment."): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new Error("No connection. Check your internet and try again.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : fallback);
  return data as T;
}
export const messageOf = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong. Try again in a moment.");
