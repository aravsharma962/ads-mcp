# Google Ads (read only)

Shows a client's Google Ads results next to the same target used for Meta, and lists searches that cost money without a result.
It only reads. Nothing in this app creates, pauses or changes anything in Google Ads. Suggestions are for a person to copy.

## Words used here
- **Google Cloud project**: a folder at console.cloud.google.com that holds the keys of this app.
- **OAuth client**: an ID and a secret. With them Google knows which app is asking for permission.
- **Consent screen**: the page where Google asks "allow this app to see your Google Ads?".
- **Manager account** (MCC): one Google Ads account that can open many client accounts.
- **Refresh token**: the lasting key Google gives after you allow it. The hub stores it encrypted. The browser never gets it.

A developer token is not needed. Google ended them on 9 September 2026; access now belongs to the Cloud project.

## Set up, once for the platform
Menu names in Google Cloud can change a little.
1. **Database**: Supabase, SQL Editor, run `supabase/migrations/022_google_ads.sql`. Running it twice is safe.
2. **Project**: open console.cloud.google.com and create a project.
3. **Switch on the API**: APIs & Services, Library, search "Google Ads API", press Enable.
4. **Consent screen**: APIs & Services, OAuth consent screen.
   - User type: External. (Internal works only for logins of your own Google Workspace.)
   - Add the scope `https://www.googleapis.com/auth/adwords`. A scope is one permission.
   - Publishing status: while it says **Testing**, add your own login as a test user. In Testing the connection **ends after 7 days**, and you have to connect again.
   - For daily use press Publish so it says **In production**. Google may ask to verify the app, and may show a warning page until then.
5. **OAuth client**: APIs & Services, Credentials, Create credentials, OAuth client ID.
   - Type: **Web application**.
   - Authorized redirect URI (the address Google sends people back to), exactly: `https://<your web app>/api/google/callback`.
     It must be the same as `APP_URL` plus `/api/google/callback`: same https, same spelling, no slash at the end.
   - Copy the ID and the secret straight into Vercel. Do not paste the secret in a chat or an email.
6. **Settings in Vercel**, then redeploy both projects:

| Name | Project | Value |
|---|---|---|
| `GOOGLE_ADS_CLIENT_ID` | hub | from step 5 |
| `GOOGLE_ADS_CLIENT_SECRET` | hub | from step 5 |
| `GOOGLE_ADS_API_VERSION` | hub | optional, `v26` when empty |
| `APP_URL` | web | `https://<your web app>` |

7. **Real accounts**: a new project may only read test accounts. In Google Cloud open the Google Ads API **Overview** page and apply for **Explorer access** (under "Upgrade access level"). It allows 2,880 requests a day on real accounts, for the whole platform together. Until then the app says that Google has not approved it for real accounts yet.

## Connect a client
1. Open the client, Accounts, and press **Connect Google Ads**. Only the owner can.
2. Choose the Google login that can open the client's account, and leave the Google Ads box ticked.
3. Back in the app, press **Choose an account** and pick this client's account. Its currency must be the client's currency.
4. Results are on the client's **Google Ads** page.

One agency has one Google login. Use a login of your **manager account**, so it reaches every client: in Google Ads (manager), Accounts, link the client's account, and let the client accept.
"Sign in to Google again" replaces the login. Accounts already chosen stay, but work only if the new login can open them too.

## Reading the page
- A conversion is whatever the account counts as a main ("primary") conversion in Google Ads. If page views count as conversions there, the cost looks too good.
- Meta and Google are shown side by side and never added up, because both may count the same person.
- A search is listed when it cost more than one target result and had no conversion. Already blocked searches are left out.
- The list is copied as exact-match negative keywords, like `[free dental implants]`, so only that search is blocked. Read it before pasting.
- Performance Max searches are not in the list. Google also hides searches made by very few people.
- Numbers are kept for 5 minutes, to save requests.
- The client report shows Google Ads for the same days. Untick "Show Google Ads in this report" to leave it out.

## Disconnect
"Disconnect Google Ads" ends the permission at Google, deletes the stored token and removes the chosen accounts of **all** your clients.
Google ends the permission for that login in the whole app, so another agency that used the same login has to connect again.

## When something is wrong
| Message | What to do |
|---|---|
| Google has ended this connection | Connect again. If it happens every week, the consent screen is still in Testing (step 4). |
| Google has not approved this platform for real accounts | Step 7 |
| Return address not known | Step 5: the redirect URI is not exactly the same |
| The login cannot open this account | Ask the client for access, or link the account to your manager account |
| Not switched on in Google Cloud | Step 3 |

Google's own pages: [access levels](https://developers.google.com/google-ads/api/docs/api-policy/access-levels), [common errors](https://developers.google.com/google-ads/api/docs/get-started/common-errors), [how long a refresh token lives](https://developers.google.com/identity/protocols/oauth2).
