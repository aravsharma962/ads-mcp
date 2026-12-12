# Security cleanup (do this before real agencies or real ad accounts)

Why: a Meta token was committed to git history earlier (commit bdd177d), and some secrets were shown in chat while setting up.
Anything that was ever pasted or committed must be treated as public. Rotating (replacing) it is the only real fix.
Rule: never paste a secret into chat, email or git. Generate it on your own computer and type it only into the Vercel / Render / Supabase screens.

## 0. Make the repo Private
GitHub > repository ads-mcp > Settings > General > scroll to "Danger Zone" > Change visibility > Make private.
(Vercel keeps deploying private repos from your own account.)

## 1. Generate new secrets on your computer (PowerShell)
Run each line and copy the output straight into the place named below. Do not paste it anywhere else.

```powershell
# random 64-character secret (HUB_SERVICE_SECRET, CRON_SECRET, MCP_API_KEY, OAUTH_SECRET, ADMIN_PASSWORD, ENTYLO_WEBHOOK_MASTER_KEY)
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); ($b | ForEach-Object { $_.ToString('x2') }) -join ''

# new TOKEN_ENC_KEY (Fernet format)
$b = New-Object byte[] 32; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); [Convert]::ToBase64String($b).Replace('+','-').Replace('/','_')
```

## 2. What to rotate, and where it lives
| Secret | Where to change it | Notes |
|---|---|---|
| Meta access token (the one from commit bdd177d) | Meta: revoke it first. Business Settings > System users (revoke / generate new token), or remove the app under Facebook "Apps and Websites" if it was a personal token. Then add the NEW token to the platform again. | Wording of Meta screens changes; the goal is "old token no longer works". Check by calling the old token once: it must fail. |
| Supabase service_role key | Supabase > Project Settings > API (JWT / API keys): generate a new secret key and disable the old one. | Update `SUPABASE_SERVICE_ROLE_KEY` in BOTH Vercel projects (Web and Hub), then redeploy both. |
| TOKEN_ENC_KEY | Hub (Vercel): set `TOKEN_ENC_KEY` = new key, `TOKEN_ENC_KEY_OLD` = old key. Redeploy. | Then run `python scripts/rotate_tokens.py` (check), then `python scripts/rotate_tokens.py --apply`. Only after "failed: 0" remove `TOKEN_ENC_KEY_OLD`. |
| HUB_SERVICE_SECRET | Same new value in Web (Vercel) AND Hub (Vercel). Redeploy both. | Web and Hub must match or every call returns 401. |
| ADMIN_PASSWORD, ADMIN_SESSION_SECRET | Hub (Vercel). Redeploy. | |
| MCP_API_KEY, OAUTH_SECRET | Render > meta-ads-mcp service > Environment. | Put the new MCP_API_KEY into Hub as `BYADS_API_KEY`. |
| CRON_SECRET | Vercel (Web) env AND GitHub > repository > Settings > Secrets and variables > Actions. | Both sides must match. |

After every change: redeploy, then open the app and check the Dashboard and Approvals tabs still load.

## 3. Check nothing else leaked
- Look at the repo for `.env` files: `git ls-files | Select-String "\.env"` should list only `.env.example` files with empty values.
- Optional: scan the history with gitleaks (`gitleaks detect`) and rotate anything it finds.
- Keep `ENABLE_META_WRITES` (Hub) and `META_WRITES_ENABLED` (Web) OFF until the test ad account is verified.

## 4. If a secret leaks again
Turn writes off first (`META_WRITES_ENABLED` and `ENABLE_META_WRITES` unset), revoke the Meta token, rotate the rest from the table above, then check Approvals and the action log for anything unexpected.
