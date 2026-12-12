# Modules added in this release (v2)

All of these are read-only toward Meta. Nothing here creates, changes or pauses anything in Meta by itself.
The only path to a change in Meta is still: Approvals -> owner approves -> owner presses Execute, and that stays blocked while writes are OFF.

## Run these in the Supabase SQL Editor, in this order (each is safe to run twice)
1. `supabase/migrations/008_decisions.sql` (if not run yet)
2. `009_profile_roles.sql`  business profile + new roles
3. `010_brain.sql`  Brain (turns on the pgvector extension)
4. `011_competitors_creative.sql`
5. `012_growth_experiments.sql`
6. `013_revenue_plans.sql`
7. `014_tighten_writes.sql` (read-only roles cannot write targets / lead marks even directly)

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
- Sending conversions back to Meta (CAPI). It needs per-event consent and policy checks first.
- Applying budget cuts ("Reduce"). It is a suggestion only; Approvals supports pause and raise.
- Reading the Meta Ad Library automatically. Competitor ad notes are typed in by hand.

## Known limits
- Two experiments started at the exact same moment could both pass the overlap check (checked in app code, not by the database).
- Competitor pages that build their content with scripts are read incompletely.
- Brain SQL functions and the vector index were checked by static tests only, not against a live Postgres. Test with one real source after running 010.
- A crashed Execute can leave a decision stuck in "executing" (needs a manual look).

## ENTYLO webhook: behaviour after review
- An event is identified by (client, event_name, dedup_key). The identical event again → 200 duplicate. Same identity with a different amount, currency or time → 409 `{"error":"conflict"}`; the first event is kept.
- `consent:false` for an event we already hold erases that one event (202 `erased:true`); otherwise nothing is stored (202).
- Rate limits: per network address before the signature is checked, per client only after it is verified.
- Migration 013 gives every existing tenant the `agency_pro` plan (trial) so turning on `PLAN_ENFORCEMENT` later cannot lock anyone out.
- Known limit: a sender's own id that is 10–15 digits only is refused as "looks like a phone number"; a letter-prefixed phone number would pass.

## Known limits (not fixed)
- Last-owner guard in team role change is read-then-write (two simultaneous demotions could leave no owner).
- A running experiment's guardrails/treatment are protected in the app, not by a database trigger.
- Competitor daily cap and creative status changes are check-then-act (a burst can overshoot by a few).
