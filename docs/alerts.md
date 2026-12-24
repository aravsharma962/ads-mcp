# All clients on one screen, rules and alerts

The Clients page shows the last 7 full days of every client, the ones that need a look first. Rules tell you when something goes wrong. Nothing here changes an ad in Meta.

## Set up
1. Supabase, SQL Editor: run `supabase/migrations/020_overview_alerts.sql` (safe to run twice). Before that the Clients page still lists your clients.
2. Checks by the clock: call `POST https://<your web app>/api/cron/checks` every 30 minutes with the header `x-cron-secret` (the same `CRON_SECRET` as the other jobs). Without it, "Check now" still works.
3. Alerts in Telegram, optional: in Telegram open @BotFather, send `/newbot`, and put the token it gives you in Vercel (web project) as `TELEGRAM_BOT_TOKEN`. Redeploy. Use this bot for nothing else: a second program reading it would take away the codes.
4. Each agency owner opens Clients > "Get alerts on your phone", connects a chat or a group with a one-time code, and sets quiet hours and language.
5. Alerts to ENTYLO or PerfChat, optional: first turn on the webhook under Report branding (docs/reports.md), then switch on "Send alerts there too".

## How it works
- A client is read at most once an hour by the clock, and by hand after 5 minutes. If Meta cannot be read, the last good numbers stay with a plain reason.
- Rules are on the client's Alerts page, at most 20. Owner and manager can edit them. None is on until someone adds it.
- Days follow the client's time zone and end yesterday. "Today" works only for "spend is above", because today's numbers are not complete.
- One alert per rule, ad and day. It closes by itself when the condition ends. If it is still true the next day, a new alert replaces it.
- With no result yet, the cost counts as at least what was spent. Click rate and repetition skip ads with too few impressions (the client's "Min impressions").
- "Spend is below" looks only at ads that spent something in the last 7 days.
- "Suggest pausing" sends a proposal to Approvals only when the app's own check also says pause. An owner still has to approve and run it.
- Messages: quiet hours 21:00 to 08:00 by default, many alerts in one message, 3 tries at most. Alerts marked as seen or closed before sending are left out.
- Stored: messages 30 days, closed alerts 90 days. For Telegram only the chat number is kept.
- The demo client works fully but never sends anything.

## Webhook message
Same headers and signature as the daily summary (docs/reports.md):
```json
{ "event": "alert", "delivery_id": "uuid", "client_id": "uuid", "day": "2026-12-24", "language": "hinglish", "text": "..." }
```
