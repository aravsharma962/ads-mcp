# Lead inbox

Leads from Meta instant forms, inside the app, ready to call. Page: `/clients/<id>/inbox`. It only reads from Meta.

## Turn it on
1. Supabase, SQL Editor: run `supabase/migrations/021_lead_inbox.sql`.
2. On your own computer run `openssl rand -base64 32`. In Vercel, web project, add the line it prints as `LEADS_ENC_KEY`. Keep a copy in a password manager. Never paste it in a chat. If it is lost or changed, saved leads cannot be opened.
3. In Vercel, hub project, set `ENABLE_LEAD_SYNC` to `1`. Redeploy both projects.
4. The access token of the ad account needs these permissions: `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads`, `ads_management`. Its owner must manage the Page and have leads access in Meta Business settings. If Meta asks for app review of `leads_retrieval`, that has to be done first.
5. Open the inbox as the owner, press Choose forms, tick the forms and save.

New leads are read when the inbox is opened, with Get new leads, and by the schedule: `POST /api/cron/leads` with the header `x-cron-secret`, about every 30 minutes. The schedule also deletes old leads, so it is needed for that too.

## Faster (optional)
Set `META_WEBHOOK_VERIFY_TOKEN` (16 or more random characters you choose) and `META_APP_SECRET` in the web project. In the Meta app, Webhooks, Page: address `https://<your app>/api/webhooks/meta-leads`, the same verify token, field `leadgen`. The Page must be subscribed to the app. The message only marks the form as due. The lead is read the next time the inbox is opened or the schedule runs.

## Who sees what
| Role | Sees |
|---|---|
| Owner | Everything. Also chooses forms, downloads, deletes |
| Manager | Contact details, status, notes |
| Others | Counts and rows without the person |

## Personal data
- Name, phone, email, answers and notes are encrypted (AES-256-GCM). To find the same number twice, only a keyed hash is stored.
- Leads are deleted 180 days after the form was filled. The owner can choose 30 to 365.
- After deleting a lead, Meta's lead id and the time stay until then, so it does not come back. Meta keeps its own copy.
- The agency is responsible for having people's consent (India's DPDP Act).

## Statuses and costs
| Status | Counts as |
|---|---|
| Interested | qualified lead |
| Visit booked | qualified lead and appointment |
| Won | qualified lead and sale (amount optional) |

- These go to the same place as ENTYLO events. When ENTYLO reports the same stage with the same `meta_lead_id`, only ENTYLO's counts.
- If ENTYLO has never sent a `meta_lead_id` for the client, statuses are not added to the costs, because people could be counted twice.
- Choosing an earlier status takes the result back. If Meta was already told, Meta cannot forget it, and the app says so.
- Results go to Meta only when the owner ticks it in the inbox settings and it is also on under Revenue.
