# Bulk ads

Pair up to 10 pictures with up to 5 texts and make all the ads in one go, for example 5 x 3 = 15. Page: Create > Bulk ads (`/clients/<id>/launch/bulk`). Every ad, and the new campaign, starts **Off (paused)**.

## Set up
1. Supabase, SQL Editor: run `supabase/migrations/018_bulk_ads.sql` (safe to run twice). Before that you can try the plan but not save it.
2. Creating needs the same two switches as New campaign: `META_WRITES_ENABLED=1` (web) and `ENABLE_META_WRITES=1` (hub), and a budget cap in the hub. With the switches off you can still plan and save a draft. There are no new variables.

## How it works
- Only the agency owner plans, saves and creates. Others in the agency can look at earlier runs.
- The daily budget is for all the ads together, not for each ad. The page warns when it is too small to test that many ads.
- One run makes at most 50 ads. Meta allows 50 ads in one ad set.
- Texts can be typed, taken from Creative, or pasted from a spreadsheet. The first row must say: text, headline, description.
- You can add ads to an ad set that an earlier bulk run made. Ad sets made elsewhere are not offered, because the app does not store their IDs.
- The open page asks the server for one small step at a time: pictures, campaign, ad set, then each ad. Close the page and it pauses. Open it again and it goes on.

## When something goes wrong
- **Not made**: Meta said no and nothing was created. "Try the failed parts again" repeats only those parts.
- **Check Meta**: no clear answer came back. The app never sends it again by itself. Look in Ads Manager, then say if it is there.
- Three problems in a row stop the run. So does a campaign or ad set that could not be made.
- "Cancel the rest" stops what is left. It deletes nothing in Meta.
