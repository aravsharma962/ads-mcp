# Client reports

What an agency sends to its clients: a branded report, a read-only link, and a short daily text for WhatsApp.
Everything here only reads ads data. Nothing changes anything in Meta.

## Set up
1. Supabase, SQL Editor: run `supabase/migrations/015_reports.sql` (safe to run twice). Before that the Report page still works, and the new parts say what is missing.
2. Daily summaries by themselves: in GitHub, Settings > Secrets and variables > Actions, add `DAILY_SUMMARY_URL` = `https://<your web app>/api/cron/daily-summary`. `CRON_SECRET` is the same one autopilot uses (GitHub and Vercel). A cron job is a task that runs by the clock; this one is `.github/workflows/daily-summary.yml`.
3. Optional, to pass summaries to ENTYLO or PerfChat: set `REPORT_WEBHOOK_MASTER_KEY` in Vercel (web project), 16 or more random characters. Without it the webhook stays off.

| Name | Where | Needed for |
|---|---|---|
| `CRON_SECRET` | Vercel (web) and GitHub | Morning job. Without it the route answers 404. |
| `DAILY_SUMMARY_URL` | GitHub | Morning job |
| `REPORT_WEBHOOK_MASTER_KEY` | Vercel (web) | Outgoing webhook only |

## Who can do what
| Action | Who |
|---|---|
| See the report and the daily summaries | everyone in the agency |
| Turn daily summaries on, choose the language, write one now | owner, manager |
| Branding, share links, webhook | owner |

## Report
- The first line answers "did we hit the target". Lead and signup clients are judged on cost per result, e-commerce on ROAS.
- "What we changed" lists only changes made from this app that Meta confirmed. Changes made in Ads Manager are not listed.
- "What we will do next" is what the agency types. The app's own suggestions are shown only to the agency.
- Print or save as PDF uses the browser's print window. Turn off "Headers and footers" there for a clean page.
- Branding is at `/settings/branding`. A colour too light to read on white is replaced by the standard blue. A logo from a web address is downloaded once and stored.

## Share links
- The link holds a random 32-byte token. The database keeps only its SHA-256, so a lost link cannot be shown again. Make a new one.
- It opens a stored copy. Later changes in numbers, names or branding do not reach it. It has no account ids or suggestions, but it does show ad names.
- It works for 7, 30 or 90 days, or until it is stopped. At most 10 working links per client. Stopping a link also deletes its stored numbers.
- Wrong, expired and stopped links give the same "not found" page. Search engines are asked not to list it.
- Anyone who has the link can read the report. The address also appears in the hosting provider's request logs.

## Daily summary
- Covers yesterday in the client's time zone. One per client per day; running the job again changes nothing.
- "Ads that need a decision" are the same suggestions as on Today, without the ones already approved.
- If ads data cannot be read, nothing is written and the next run tries again (three runs each morning). After that the day is skipped. "Write yesterday's now" on the Report page does it by hand.
- One run starts new clients for 30 seconds. The answer has `not_reached` for clients left for the next run. If it stays above 0 in the last run, add more runs to the workflow.

## Webhook for ENTYLO or PerfChat
POST, JSON, https only:
```json
{ "event": "daily_summary", "delivery_id": "uuid", "client_id": "uuid", "day": "2026-12-23", "language": "hinglish", "text": "..." }
```
Headers: `x-report-timestamp` (Unix seconds), `x-report-delivery` (same as `delivery_id`), `x-report-signature`.

To check a message:
1. Take the raw body, before reading it as JSON.
2. Work out `sha256=` + hex HMAC-SHA256 of `{timestamp}.{raw body}` with the signing secret from `/settings/branding`.
3. Compare it with `x-report-signature`, and refuse timestamps older than 5 minutes.
4. Ignore a `delivery_id` you already handled. In rare cases one message can arrive twice.

Answer with any 2xx within 8 seconds. Anything else counts as failed. A message is tried 3 times at most, once per run. Redirects are not followed. No phone number is sent: the receiving tool decides who gets the text.
