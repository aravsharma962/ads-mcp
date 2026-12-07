# Autopilot (apne aap pause) — setup, command line ke bina

Kya karta hai: har 3 ghante me platform dekhta hai ki Actions page par kaun se ads **Pause** (high confidence) hain,
aur unhe pause karta hai (ya dry run me sirf likh deta hai). Budget **nahi** badhata, kuch **resume nahi** karta.
Limits: har run me aur har din me kitne ads pause ho sakte hain (aap set karte ho).

## 1. Database (Supabase)
1. Supabase -> SQL Editor -> New query.
2. Repo ki `supabase/migrations/007_autopilot.sql` file ka poora text paste karo -> **Run**.

## 2. Vercel (web project) env vars
- `AUTOPILOT_ENABLED` = `1`   (platform ka master switch)
- `CRON_SECRET` = 40+ random characters (password generator se; ye GitHub me bhi lagega)
- `META_WRITES_ENABLED` = `1` aur hub me `ENABLE_META_WRITES` = `1` (Live ke liye; pehle se set ho to rehne do)
Phir Redeploy.

## 3. GitHub Secrets
Repo -> Settings -> Secrets and variables -> Actions -> New repository secret:
- `CRON_SECRET` = Vercel wala same value
- `AUTOPILOT_URL` = `https://<aapka-web-domain>/api/cron/autopilot`

## 4. Schedule file (GitHub web se)
Repo -> **Add file -> Create new file**. Naam ki jagah ye path likho (slash type karne par folder ban jate hain):

`.github/workflows/autopilot.yml`

Andar ye paste karo, phir **Commit changes**:

```yaml
name: autopilot
on:
  schedule:
    - cron: "20 */3 * * *"
  workflow_dispatch:

jobs:
  run:
    runs-on: ubuntu-latest
    steps:
      - name: Call autopilot
        env:
          CRON_SECRET: ${{ secrets.CRON_SECRET }}
          AUTOPILOT_URL: ${{ secrets.AUTOPILOT_URL }}
        run: |
          curl -fsS --max-time 120 -X POST -H "x-cron-secret: $CRON_SECRET" "$AUTOPILOT_URL"
```
Test: repo -> Actions -> autopilot -> **Run workflow**. Green tick = platform ne call le liya. Fail hone par GitHub email bhejta hai.

## 5. Chalane ka tareeka (is order me)
1. Client ke **Autopilot** tab me mode **Dry run** rakho, limits 1-3 / 3-5. Save.
2. 3-4 din rukho. Table me "Would pause" wale ads ko Meta me khud dekho: kya sach me kharab the?
3. Theek lage to mode **Live**, "I understand..." tick karo, limit pehle **1 per run** rakho. Save.
4. Roz table dekho. Galat pause hua ho to Actions page se Resume karo.

## 6. Turant band karna
- Vercel me `AUTOPILOT_ENABLED` = `0` karke Redeploy (sab clients ke liye band), ya
- Client ke Autopilot tab me mode **Off** -> Save (sirf us client ke liye).

Dhyan: Meta ke numbers me purchase attribution late aata hai, isliye abhi-abhi shuru hue ads ko system "too early" bolta hai aur chhodta hai.
