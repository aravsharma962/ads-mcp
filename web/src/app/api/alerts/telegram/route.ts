import { owner, problem } from "@/lib/alerts/http";
import { finishLink, loadAlertSettings, startLink, unlink } from "@/lib/alerts/settings";
import { TelegramError, botName, telegramConfigured } from "@/lib/alerts/telegram";
import { json } from "@/lib/api";
import { createLimiter } from "@/lib/ratelimit";
import { createServiceClient } from "@/lib/supabase/service";

const NO_STORE = { "cache-control": "no-store" };
const OFF = "Telegram is not switched on for this platform yet. The platform admin has to set TELEGRAM_BOT_TOKEN first.";
const perAgency = createLimiter({ limit: 30, windowMs: 10 * 60_000 });

async function ready(request: Request) {
  const a = await owner(request);
  if (a instanceof Response) return a;
  if (!telegramConfigured()) return json({ error: OFF }, 409);
  if (!perAgency.hit(a.ctx.tenantId)) return json({ error: "Too many tries. Wait 10 minutes and try again." }, 429);
  return a;
}
const telegramFailure = (e: unknown): Response => {
  if (!(e instanceof TelegramError)) return problem(e, "Could not connect Telegram. Try again in a moment.");
  if (e.status === 409) return json({ error: "The Telegram bot is being read by another program or another person right now. Wait a few seconds and try again." }, 409);
  return json({ error: "Telegram did not answer. Try again in a moment." }, 502);
};

/** Owner only. A one-time code to send to the bot, good for 15 minutes. */
export async function POST(request: Request) {
  const a = await ready(request);
  if (a instanceof Response) return a;
  try {
    const svc = createServiceClient();
    await loadAlertSettings(svc, a.ctx.tenantId);             // says so when the database update is missing
    const bot = await botName();
    return json({ code: await startLink(svc, a.ctx.tenantId, new Date()), bot }, 201, NO_STORE);
  } catch (e) {
    return telegramFailure(e);
  }
}

/** Owner only. Looks whether the code has arrived. */
export async function PUT(request: Request) {
  const a = await ready(request);
  if (a instanceof Response) return a;
  try {
    const svc = createServiceClient();
    if (await finishLink(svc, a.ctx.tenantId, new Date())) return json({ linked: true });
    // Someone else's check may have read our message a moment ago.
    const { data } = await svc.from("alert_settings").select("telegram_chat, link_code_hash").eq("tenant_id", a.ctx.tenantId).maybeSingle();
    const s = data as { telegram_chat: string | null; link_code_hash: string | null } | null;
    if (s?.telegram_chat && !s.link_code_hash) return json({ linked: true });
    return json({ error: "The code has not arrived yet. Send it to the bot, wait a few seconds and press the button again. A code works for 15 minutes." }, 404);
  } catch (e) {
    return telegramFailure(e);
  }
}

/** Owner only. Forgets the chat. */
export async function DELETE(request: Request) {
  const a = await owner(request);
  if (a instanceof Response) return a;
  try {
    const svc = createServiceClient();
    await loadAlertSettings(svc, a.ctx.tenantId);
    await unlink(svc, a.ctx.tenantId);
    return json({ linked: false });
  } catch (e) {
    return problem(e, "Could not disconnect Telegram.");
  }
}
