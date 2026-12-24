# Phase 1: ads judged against the client's target

No new database migration and no new environment variables. Writes to Meta stay OFF until you turn them on.

## Rules (`web/src/lib/actions/target-check.ts`)
The target is the client's cost per lead or signup (Setup > Targets). For e-commerce it is average sale value / minimum ROAS.

| Situation (last 7 days) | What the app says |
|---|---|
| No result, spent 2x the target | Warning |
| No result, spent 3x the target | Suggests a pause |
| 1.5x the target or more, 8 results or more | Suggests a pause |
| 1.5x or more, fewer than 8 results | Waits for more data |
| Within the target, 5 results or more | Suggests a 20% raise |
| No results on any ad | Says to check tracking first, suggests nothing |
| Under 1,000 impressions | Too early |

With no result in this period or the one before, both periods' spend is counted. The older warning signs (frequency, CTR, cost rise) still work.
Autopilot Live mode never pauses because of the target. Those pauses always need the owner's approval.

## Screens
- Today: cost against target, ads grouped by what to do, one-click approval. Approval does not change Meta; Approvals > Execute does, once writes are on.
- Create > New campaign: starts with target and budget. "Ask Meta to stay near this cost" sends COST_CAP. Works for Leads and Sales.
- The menu has four parts: Today, Results, Create, Setup. The old Dashboard is now Results > Dashboard (`/clients/<id>/dashboard`).

## Also changed
- The builder answers in plain text. The app now reads the new id from it; before, a created campaign was reported as "no id came back".
- The hub caps `bid_amount` the same way as `daily_budget`.
- New clients no longer get a CPM target of 13 to 14. Saved targets are not touched.

## Not in this phase
City targeting, lead forms, WhatsApp ads, a ROAS goal in Meta, lowering budgets from the app.
Nothing here has been run against a real Meta account yet.
