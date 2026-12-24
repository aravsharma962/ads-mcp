# First test with a real Meta account

For the day a Meta test account exists. Do one step, check it, then do the next. Everything the app creates is paused.
The one exception to "no spend" is step 8, and it is optional.

## Before you start
- Use a separate ad account with no live campaigns. Never use a client's account for this.
- In Meta, set an account spending limit to a small amount, for example ₹500 (Ads Manager > Billing > Account spending limit).
- Create a system user token with `ads_read` and `ads_management` for this ad account only. Do not paste it in a chat or a document.
- Run all database updates. Open **Setup check** (`/settings/health`): every Database line must say Yes.
- Keep both switches off for steps 1 to 3: `META_WRITES_ENABLED` (web project) and `ENABLE_META_WRITES` (hub project). Keep `AUTOPILOT_ENABLED` off for the whole test.

## With changes off
1. **Connect.** Add a real client (not the demo) in the account's currency. Open Accounts and connect the test account. Expected: it is listed. A wrong token must give an error and list nothing.
2. **Compare the numbers.** Open Results > Dashboard for the last 7 days and compare spend, impressions, link clicks and leads with Ads Manager for the same dates. A new account shows zeros in both.
3. **Prove that off means off.** Try to create a campaign. Expected: a message that creating campaigns is not enabled, and nothing new in Ads Manager.

## Switch changes on
4. In the hub project set `BYADS_MAX_DAILY_BUDGET_MINOR` to the smallest useful cap. It is in paise: `20000` is ₹200 a day. Meta has its own minimum; if it refuses the budget, raise this a little.
   Set `ENABLE_META_WRITES` to `1` in the hub project and `META_WRITES_ENABLED` to `1` in the web project. Redeploy both. Setup check must now say Yes for both switches.

## With changes on, one at a time
After each step open Ads Manager and look before you go on.

5. **Campaign.** Create one with the smallest budget Meta accepts. Expected in Ads Manager: one campaign, **Off**, with exactly the budget you typed. If the budget is 100 times too high or too low, stop and go to "Switch changes off".
6. **Ad set, then ad.** Create one of each. Expected: both **Off**, with the place, age and link you chose.
7. **Limits.** Try a budget above the cap. Expected: refused, nothing created.
8. **Pause, raise and lower (optional, costs a little money).** The app only changes ads it has a reason to change, so these need an ad with real results:
   - Turn the test ad on by hand in Ads Manager with the smallest budget. Let it run until Today suggests something.
   - Approve it on Today, then open Approvals and press Execute. Check the status or budget in Ads Manager. A raise or a cut must be 20%, not more.
   - Press nothing twice. A second raise or cut within 3 days must be refused.
   - Pause everything in Ads Manager when you are done.

If a change says **Check Meta**, the app does not know if it happened. Look in Ads Manager, then press "It was done in Meta" or "It was not done" in Approvals. The app never tries again by itself.

## Switch changes off
1. Set `ENABLE_META_WRITES` to `0` in the hub project and redeploy. This alone stops every change.
2. Set `META_WRITES_ENABLED` to `0` in the web project and redeploy.
3. Setup check must say Off for both.
4. This does not pause anything that is already running. Pause it in Ads Manager.

In an emergency, remove the system user token in Meta Business Settings. Everything stops at once, including reading.

## Write down
Date, which steps worked, the exact text of any error (never the token), and a screenshot from Ads Manager for steps 5 and 6. Only then use the app on a client's account, starting again from step 1.
