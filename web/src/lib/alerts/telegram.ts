import "server-only";
import { createHash, randomBytes } from "node:crypto";

/**
 * The platform's own Telegram bot. Messages are read by asking Telegram (getUpdates), so there is no public address to protect.
 * The token is part of the address, so an address or a network error is never logged or passed on.
 */
const HOST = "https://api.telegram.org";
const TIMEOUT_MS = 8000;
const token = (): string | null => { const t = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim(); return /^\d{5,20}:[A-Za-z0-9_-]{30,80}$/.test(t) ? t : null; };
export const telegramConfigured = (): boolean => token() !== null;

export class TelegramError extends Error {
  /** HTTP status, or 0 when Telegram could not be reached. */
  constructor(readonly status: number) { super("Telegram did not accept the request."); this.name = "TelegramError"; }
}

async function call<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const t = token();
  if (!t) throw new TelegramError(0);
  let res: Response;
  try {
    res = await fetch(`${HOST}/bot${t}/${method}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), redirect: "error", cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch { throw new TelegramError(0); }
  const data = (await res.json().catch(() => null)) as { ok?: unknown; result?: T } | null;
  if (!res.ok || data?.ok !== true) throw new TelegramError(res.ok ? 502 : res.status);
  return data.result as T;
}

/** Plain text: no parse mode, so nothing in an ad name can become formatting or a hidden link. */
export async function sendTelegram(chat: string, text: string): Promise<void> {
  await call("sendMessage", { chat_id: chat, text, link_preview_options: { is_disabled: true } });
}

let known: { token: string; name: string } | null = null;
export async function botName(): Promise<string> {
  const t = token() ?? "";
  if (known?.token === t) return known.name;
  const me = await call<{ username?: unknown }>("getMe", {});
  if (typeof me?.username !== "string" || !/^\w{3,40}$/.test(me.username)) throw new TelegramError(502);
  known = { token: t, name: me.username };
  return known.name;
}

const LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";       // 32 letters without I, O, 0 and 1
export const newCode = (): string => Array.from(randomBytes(16), (b) => LETTERS[b & 31]).join("");
export const hashCode = (code: string): string => createHash("sha256").update(`telegram-link:${code}`).digest("hex");
const CODE = /^(?:\/start(?:@\w{3,40})?\s+)?([A-HJ-NP-Z2-9]{16})$/;

export type Linked = { hash: string; chat: string };
/** The code and the chat id of one update; everything else in it (names, text) is dropped here. */
export function readUpdate(u: unknown): Linked | null {
  const m = (u as { message?: { text?: unknown; chat?: { id?: unknown } } } | null)?.message;
  const code = typeof m?.text === "string" ? CODE.exec(m.text.trim())?.[1] : undefined;
  const id = m?.chat?.id;
  return code && typeof id === "number" && Number.isSafeInteger(id) && id !== 0 ? { hash: hashCode(code), chat: String(id) } : null;
}

const PAGE = 100, MAX_PAGES = 5;
/**
 * Reads the waiting messages and hands every code in them to `use`, whichever agency it belongs to: a message can be read only once.
 * A page is confirmed to Telegram after `use` has finished with it, so a failure half way loses nothing.
 */
export async function readCodes(use: (l: Linked) => Promise<void>): Promise<void> {
  let offset: number | undefined;
  for (let i = 0; i < MAX_PAGES; i++) {
    const list = await call<{ update_id?: unknown }[]>("getUpdates", { limit: PAGE, timeout: 0, allowed_updates: ["message"], ...(offset === undefined ? {} : { offset }) });
    if (!Array.isArray(list) || list.length === 0) return;
    for (const u of list) { const l = readUpdate(u); if (l) await use(l); }
    const last = Math.max(...list.map((u) => (typeof u.update_id === "number" ? u.update_id : 0)));
    if (last <= 0) return;
    offset = last + 1;
    if (list.length < PAGE) { await call("getUpdates", { offset, limit: 1, timeout: 0 }); return; }
  }
  await call("getUpdates", { offset, limit: 1, timeout: 0 });
}
