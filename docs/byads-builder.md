# Builder (byadsco/meta-ads-mcp) ko hub se jodna

Kya hota hai: campaign / ad set / ad / audience **banane** ka kaam byadsco ka open-source server karta hai
(alag service). Hub beech me guard ki tarah baithta hai: sirf allowed tools, hamesha **PAUSED**, budget cap,
tenant ka apna account, aur har call audit me. Activate karna pehle ki tarah approval flow se hi hoga.

## 1. Files GitHub par upload (command line nahi)
1. Zip extract karo. Andar `src`, `tests`, `docs` folders milenge.
2. GitHub repo page -> **Add file -> Upload files** -> teeno folders drag karo -> **Commit changes** (main).
3. Vercel apne aap redeploy kar dega.

## 2. Builder service (Render, free)
1. https://github.com/byadsco/meta-ads-mcp par **Fork** dabao (apne account me copy). Auto-update ka risk kam rehta hai.
2. Render -> **New -> Web Service** -> apna fork chuno -> Language **Docker** -> Instance type **Free**.
3. **Auto-Deploy: Off** rakho (upstream ka naya code bina dekhe live na ho).
4. Environment variables (sirf ye 3):
   - `MCP_API_KEY` = 40+ random characters (password generator se)
   - `OAUTH_SECRET` = alag 32+ random characters
   - `SERVER_URL` = `https://<service-naam>.onrender.com` (service banne ke baad URL dikhta hai; set karke redeploy)
5. `META_APP_ID` / `META_APP_SECRET` **mat** daalo. Tab OAuth/Firestore band rehta hai aur API-key mode chalta hai.
6. Check: browser me `https://<service-naam>.onrender.com/health` kholo -> `{"status":"ok",...}` aana chahiye.
   Free instance neend se jagne me ~1 minute leta hai; pehli call "unreachable" bole to dobara try karo.

## 3. Hub (Vercel project) ke env vars
- `BYADS_URL` = `https://<service-naam>.onrender.com/mcp`
- `BYADS_API_KEY` = wahi `MCP_API_KEY`
- `BYADS_MAX_DAILY_BUDGET_MINOR` = daily budget ki upar-seema Meta ki minor unit me (INR me paise: `100000` = Rs 1,000/day). Set nahi hoga to budget wali har call refuse hogi.
- `ENABLE_META_WRITES=1` sirf tab, jab test account par sab dekh liya ho (pehle jaisa).
Redeploy karo.

## Guard kya-kya rokte hain
- Tool allowlist: create (campaign, ad set, ad, creative, image, custom/lookalike audience) + research (interests, geo, behaviors, demographics, audience size). Update/delete/activate/rules/budget-schedule tools nahi.
- Writes OFF hone par bhi sirf 5 look-up tools chalte hain (interests, behaviors, demographics, geo search, audience size). Ye Meta me kuch nahi badalte. Baaki sab, lead form list bhi, `ENABLE_META_WRITES=1` ke baad.
- Lead forms: `ads_get_lead_forms` aur `ads_create_lead_form` sirf tay arguments ke saath. Logon ke leads padhne wale tools allowed nahi. Form banne ke baad yahan se edit ya delete nahi hota.
- Videos: `ads_upload_ad_video` sirf hamari apni private library ki file leta hai (hub ka `SUPABASE_URL` host); `ads_get_video_details` se sirf processing status padha jata hai. Dono `ENABLE_META_WRITES=1` ke baad. Details: `docs/video-ads.md`.
- `status` PAUSED ke alawa kuch bhi (kisi bhi depth par) refuse. byadsco ka `X-Ads-Write-Mode: paused-only` bhi hamesha ON.
- `lifetime_budget` refuse; `daily_budget` cap se upar refuse.
- `account_id` hamesha tenant ka apna account; dusre ka account refuse.
- Public `/mcp` par `meta_build` dikhta hi nahi; sirf internal API (secret + tenant) se.
