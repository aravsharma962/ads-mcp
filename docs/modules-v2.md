# Modules

All of these are read-only toward Meta. Nothing here creates, changes or pauses anything in Meta by itself.
The only path to a change in Meta is still: Approvals -> owner approves -> owner presses Execute, and that stays blocked while writes are OFF.

## Run these in the Supabase SQL Editor, in this order (each is safe to run twice)
1. `supabase/migrations/008_decisions.sql` (if not run yet)
2. `009_profile_roles.sql`  business profile + new roles
3. `010_brain.sql`  Brain (turns on the pgvector extension)
4. `011_competitors_creative.sql`
5. `012_growth_experiments.sql`
6. `013_revenue_plans.sql`
7. `014_lead_quality.sql`  cost per qualified lead, results back to Meta
8. `015_reports.sql`  branding, share links, daily summaries
9. `016_creative_images.sql`  ad ideas, image library (creates a private storage bucket)
10. `017_demo_reduce.sql`  demo client, budget cuts through Approvals, setup check. Run it again if you ever run 008 again.

## Tabs
| Tab | What it does | Who can change things |
|---|---|---|
| Profile | Business interview, brand memory (versioned), setup checklist | owner, manager |
| Growth | 2X/5X/10X goal, scenario forecast (ranges, not promises), strategy advice | owner, manager |
| Experiments | Hypothesis, guardrails, outcomes, lessons (private to the client) | owner, manager; lesson approval owner, manager |
| Creative | Copy library with versions, policy pre-check, fatigue view, AI drafts | creative editor drafts; owner, manager approve |
| Competitors | Landing-page facts, manual ad notes, original test ideas | owner, manager |
| Brain | Knowledge sources, search with citations, review before use | owner, manager (owner for agency-wide) |
| Revenue | ENTYLO sales and qualified-lead feedback, cost per sale, ROAS | owner sets up |
| Plan | Plan, usage and limits (payment not connected) | read only |
| Autopilot | Dry-run recommendations, "Send to Approvals" for scale and pause | owner |

## Roles
owner: everything. manager: strategy and content, cannot approve changes, bill or manage the team. analyst and member: read only
(member can still edit Targets, as before). creative_editor: read and draft creative. Unknown roles can do nothing.

## New environment variables
| Name | Where | Needed for | Notes |
|---|---|---|---|
| `ENTYLO_WEBHOOK_MASTER_KEY` | Web (Vercel) | Revenue webhook | 16+ random characters. Without it the webhook answers 503. Generate locally, never paste in chat. |
| `PLAN_ENFORCEMENT` | Web | Account limits | Leave unset. `1` blocks adding ad accounts past the plan limit. Run migration 013 first. |
| `OPENAI_API_KEY`, `EMBEDDING_MODEL` | Web | Brain meaning-based search | Optional. Without them Brain uses keyword search. Model must return 1536 numbers (text-embedding-3-small). |
| `AI_PROVIDER`, `AI_MODEL_CLAUDE` or `AI_MODEL_OPENAI`, `ANTHROPIC_API_KEY` or `OPENAI_API_KEY`, `AI_MONTHLY_TOKEN_CAP` | Web | Competitor hypotheses, creative drafts, Assistant | Optional. Features say clearly when AI is not set up. |

## What is deliberately NOT built
- Online payment (needs a Razorpay or Stripe account). Plans are changed by the platform admin in `tenant_subscriptions`.
- Reading the Meta Ad Library automatically. Competitor ad notes are typed in by hand.

## Known limits
- Two experiments started at the exact same moment could both pass the overlap check (checked in app code, not by the database).
- Competitor pages that build their content with scripts are read incompletely.
- Brain SQL functions and the vector index were checked by static tests only, not against a live Postgres. Test with one real source after running 010.

## ENTYLO webhook: behaviour after review
- An event is identified by (client, event_name, dedup_key). The identical event again → 200 duplicate. Same identity with a different amount, currency or time → 409 `{"error":"conflict"}`; the first event is kept.
- `consent:false` for an event we already hold erases that one event (202 `erased:true`); otherwise nothing is stored (202).
- Rate limits: per network address before the signature is checked, per client only after it is verified.
- Migration 013 gives every existing tenant the `agency_pro` plan (trial) so turning on `PLAN_ENFORCEMENT` later cannot lock anyone out.
- Known limit: a sender's own id that is 10–15 digits only is refused as "looks like a phone number"; a letter-prefixed phone number would pass.

## Known limits (not fixed)
- A running experiment's guardrails/treatment are protected in the app, not by a database trigger.
- Competitor daily cap and creative status changes are check-then-act (a burst can overshoot by a few).

## Added in December 2026
See also `phase-1-targets.md`, `reports.md`, `entylo-webhook.md`, `first-meta-test.md`.

| Part | Where |
|---|---|
| Cities, radius, interests; lead forms; WhatsApp ads | Create > New campaign |
| Cost per qualified lead, results back to Meta | Results > Revenue |
| Client report with your brand, share link, daily summary | Results > Report, Clients > Branding |
| Ad ideas, image library, ad image maker | Create > Creative |
| Demo client, setup check | Clients |

| New variable | Where | Needed for |
|---|---|---|
| `ENABLE_META_CAPI` | Web and hub | Lead results back to Meta. Also needs the two write switches. Leave unset for now. |
| `REPORT_WEBHOOK_MASTER_KEY` | Web | Sending daily summaries to another tool. Optional. |
| `IMAGE_GENERATION_ENABLED`, `AI_IMAGE_MODEL`, `AI_MONTHLY_IMAGE_CAP` | Web | AI pictures. Costs money on your OpenAI account, off unless set to `1`. |
| `LEADS_ENC_KEY` | Web | Locks leads' names and phone numbers. The lead inbox is off without it. Keep a copy: without it saved leads cannot be opened. |
| `ENABLE_LEAD_SYNC` | Hub | `1` lets the app read leads of Meta forms |
| `TELEGRAM_BOT_TOKEN` | Web | Alerts on the phone |
| `GOOGLE_ADS_CLIENT_ID`, `GOOGLE_ADS_CLIENT_SECRET` | Hub | Google Ads, read only |

## Phase 2 (migrations 018 to 022)
| Part | Where | Guide |
|---|---|---|
| Bulk ads | Create > Bulk ads | bulk-ads.md |
| Video and Reel ads | Create > Creative > Videos, and New campaign | video-ads.md |
| All clients, own rules, alerts | Clients; Today > Alerts | alerts.md |
| Leads of Meta forms | Today > Lead inbox | leads-inbox.md |
| Google Ads (read only) | Results > Google Ads | google-ads.md |
| Schedules | GitHub Actions | schedules.md |
