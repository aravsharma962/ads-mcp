"""Google Ads: connect one Google login per agency and READ results. Nothing here creates, pauses or changes anything.

- The refresh token is stored encrypted in google_connections and never leaves the hub: not in a reply, log or error.
- No developer token: since September 2026 access belongs to the Google Cloud project that owns the OAuth client.
- All tools sit on the internal server (write_mcp), so the public /mcp never shows them.
"""
import hashlib
import math
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import date
from urllib.parse import urlencode, urlsplit

import requests

from store import get_store
from tenancy import current_tenant

SCOPE = "https://www.googleapis.com/auth/adwords"
AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
API = "https://googleads.googleapis.com"
# The web app waits 20 seconds for the hub, so every call here has to end before that.
DEADLINE = 17
CUSTOMER_RE = re.compile(r"^\d{10}$")
MAX_DAYS = 366
MAX_PAGES = 3
ROW_CAP = {"campaign": 1000, "ad_group": 1000, "keyword": 1000, "search_term": 5000}
TERM_CAP = 500
MAX_LOGIN_ROOTS = 20
MAX_ACCOUNTS = 1000
RESULT_TTL = 300

NOT_AVAILABLE = "Google Ads tools are not available on this connection."
NOT_CONFIGURED = "Google Ads is not switched on for this platform yet. The platform admin has to add the Google client ID and secret."
NOT_CONNECTED = "Google Ads is not connected yet. Connect it on the Accounts page."
RECONNECT = "Google has ended this connection. Connect Google Ads again on the Accounts page."
NO_ACCESS = "You do not have access to this account."
NO_ANSWER = "Google did not answer. Try again in a few minutes."


class GoogleError(Exception):
    """A plain sentence for the user. Never holds a token, a code or Google's raw text."""

    def __init__(self, message: str, code: str = ""):
        super().__init__(message)
        self.code = code


PLAIN = {
    "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION":
        "Google has not approved this platform for real accounts yet. The platform admin has to apply for Explorer access in Google Cloud.",
    "USER_PERMISSION_DENIED": "The connected Google login cannot open this Google Ads account. Ask for access to it, or connect another login.",
    "NOT_ADS_USER": "The connected Google login has no Google Ads account. Connect the login you use for Google Ads.",
    "CUSTOMER_NOT_ENABLED": "This Google Ads account is not active. Open it in Google Ads to finish its setup or switch it on again.",
    "CUSTOMER_NOT_FOUND": "Google does not know this Google Ads account number.",
    "SERVICE_DISABLED": "The Google Ads API is not switched on in Google Cloud. The platform admin has to enable it.",
    "RESOURCE_EXHAUSTED": "The number of Google Ads requests allowed for now is used up. Try again later.",
    "UNSUPPORTED_VERSION": "This version of the Google Ads API no longer works. The platform admin has to set a newer GOOGLE_ADS_API_VERSION.",
    "ACCESS_TOKEN_SCOPE_INSUFFICIENT": RECONNECT,
    "OAUTH_TOKEN_REVOKED": RECONNECT,
    "OAUTH_TOKEN_EXPIRED": RECONNECT,
}
for _same, _as in (("DEVELOPER_TOKEN_NOT_APPROVED", "CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION"),
                   ("RESOURCE_TEMPORARILY_EXHAUSTED", "RESOURCE_EXHAUSTED")):
    PLAIN[_same] = PLAIN[_as]


def _config() -> tuple[str, str]:
    cid, secret = os.environ.get("GOOGLE_ADS_CLIENT_ID", "").strip(), os.environ.get("GOOGLE_ADS_CLIENT_SECRET", "").strip()
    if not cid or not secret:
        raise GoogleError(NOT_CONFIGURED, "not_configured")
    return cid, secret


def is_configured() -> bool:
    try:
        return bool(_config())
    except GoogleError:
        return False


def _version() -> str:
    v = os.environ.get("GOOGLE_ADS_API_VERSION", "").strip() or "v26"
    if not re.fullmatch(r"v\d{1,3}", v):
        raise GoogleError("GOOGLE_ADS_API_VERSION must look like v26.", "not_configured")
    return v


def _json(resp) -> dict:
    try:
        d = resp.json()
    except ValueError:
        return {}
    return d if isinstance(d, dict) else {}


def _codes(body: dict) -> list[str]:
    """Machine codes of a Google error, the most exact first. Google's own sentences are never used."""
    err = body.get("error")
    if not isinstance(err, dict):
        return []
    out = []
    for d in err.get("details") or []:
        if not isinstance(d, dict):
            continue
        for e in d.get("errors") or []:
            code = e.get("errorCode") if isinstance(e, dict) else None
            if isinstance(code, dict):
                out += [v for v in code.values() if isinstance(v, str)]
        if isinstance(d.get("reason"), str):
            out.append(d["reason"])
    if isinstance(err.get("status"), str):
        out.append(err["status"])
    return [c for c in out if re.fullmatch(r"[A-Z][A-Z_]{2,80}", c)]


def explain(status: int, body: dict) -> GoogleError:
    codes = _codes(body)
    for c in codes:
        if c in PLAIN:
            return GoogleError(PLAIN[c], c)
    if status == 401:
        return GoogleError(RECONNECT, "UNAUTHENTICATED")
    if status == 429:
        return GoogleError(PLAIN["RESOURCE_EXHAUSTED"], "RESOURCE_EXHAUSTED")
    if status >= 500:
        return GoogleError(NO_ANSWER, "unavailable")
    return GoogleError(f"Google Ads refused the request ({codes[0] if codes else status}).", codes[0] if codes else str(status))


# ---------------------------------------------------------------- login

def auth_url(redirect_uri: str, state: str, code_challenge: str) -> str:
    cid, _ = _config()
    u = urlsplit(redirect_uri)
    if not (u.scheme == "https" or (u.scheme == "http" and u.hostname == "localhost")) or not u.path.endswith("/api/google/callback"):
        raise GoogleError("The web address of this app is not set up correctly (APP_URL).", "bad_input")
    if not re.fullmatch(r"[A-Za-z0-9._-]{20,300}", state) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", code_challenge):
        raise GoogleError("The request to connect was not valid. Start again.", "bad_input")
    return AUTH_URL + "?" + urlencode({
        "client_id": cid, "redirect_uri": redirect_uri, "response_type": "code", "scope": SCOPE,
        "access_type": "offline", "prompt": "consent", "state": state,
        "code_challenge": code_challenge, "code_challenge_method": "S256",
    })


def _token_call(data: dict) -> dict:
    cid, secret = _config()
    try:
        resp = requests.post(TOKEN_URL, data={**data, "client_id": cid, "client_secret": secret}, timeout=8, allow_redirects=False)
    except requests.RequestException:
        raise GoogleError(NO_ANSWER, "unavailable") from None
    body = _json(resp)
    if resp.status_code == 200 and isinstance(body.get("access_token"), str):
        return body
    err = body.get("error")
    if err == "invalid_grant":
        raise GoogleError(RECONNECT, "invalid_grant")
    if err in ("invalid_client", "unauthorized_client"):
        raise GoogleError("Google did not accept this platform's client ID or secret. The platform admin has to check them.", "invalid_client")
    if err == "redirect_uri_mismatch":
        raise GoogleError("The return address of this app is not allowed in Google Cloud. The platform admin has to add it.", "redirect_uri_mismatch")
    if err == "admin_policy_enforced":
        raise GoogleError("Your Google Workspace admin does not allow this connection.", "admin_policy_enforced")
    if resp.status_code >= 500:
        raise GoogleError(NO_ANSWER, "unavailable")
    raise GoogleError("Google did not accept the sign-in. Start again.", "refused")


def exchange_code(code: str, code_verifier: str, redirect_uri: str) -> str:
    """The one-time code from Google -> refresh token."""
    try:
        body = _token_call({"grant_type": "authorization_code", "code": code, "code_verifier": code_verifier, "redirect_uri": redirect_uri})
    except GoogleError as e:
        if e.code == "invalid_grant":
            raise GoogleError("This sign-in has expired. Start again.", "expired") from None
        raise
    # A person can untick the permission on Google's page and still press Continue.
    if SCOPE not in str(body.get("scope", "")).split():
        raise GoogleError("Google Ads permission was not given. Start again and leave the box ticked.", "no_permission")
    refresh = body.get("refresh_token")
    if not isinstance(refresh, str) or not refresh:
        raise GoogleError("Google did not send a lasting connection. Start again.", "no_refresh")
    return refresh


_lock = threading.Lock()
_access: dict[str, tuple[str, float]] = {}                 # key -> (access token, end time)
_results: dict[tuple, tuple[float, dict]] = {}             # finished answers, for RESULT_TTL seconds


def _key(tenant_id: str, refresh: str) -> str:
    return hashlib.sha256(f"{tenant_id}|{refresh}".encode()).hexdigest()


def _forget(tenant_id: str) -> None:
    with _lock:
        for k in [k for k in _results if k[0] == tenant_id]:
            del _results[k]


def access_token(tenant_id: str, refresh: str, fresh: bool = False) -> str:
    k = _key(tenant_id, refresh)
    with _lock:
        hit = _access.get(k)
    if hit and not fresh and hit[1] > time.time():
        return hit[0]
    body = _token_call({"grant_type": "refresh_token", "refresh_token": refresh})
    try:
        life = int(body.get("expires_in", 0))
    except (TypeError, ValueError):
        life = 0
    with _lock:
        if len(_access) > 500:
            _access.clear()
        _access[k] = (body["access_token"], time.time() + max(0, life - 120))
    return body["access_token"]


def revoke(refresh: str) -> bool:
    """Ends the grant at Google. This also ends it for every other use of the same login with this platform."""
    try:
        r = requests.post(REVOKE_URL, data={"token": refresh}, timeout=8, allow_redirects=False)
    except requests.RequestException:
        return False
    return r.status_code == 200 or (r.status_code == 400 and _json(r).get("error") == "invalid_token")   # already ended


# ---------------------------------------------------------------- reading

class Session:
    """Calls for one tenant. Ends before the web app stops waiting."""

    def __init__(self, tenant_id: str, refresh: str):
        self.tenant_id, self.refresh = tenant_id, refresh
        self.end = time.monotonic() + DEADLINE
        self.token = access_token(tenant_id, refresh)

    def _send(self, method: str, path: str, login: str | None, body: dict | None):
        left = self.end - time.monotonic()
        if left < 1:
            raise GoogleError(NO_ANSWER, "unavailable")
        headers = {"Authorization": f"Bearer {self.token}"}      # in a header, never in the address
        if login:
            headers["login-customer-id"] = login
        try:
            return requests.request(method, f"{API}/{_version()}/{path}", headers=headers, json=body,
                                    timeout=(5, max(1, left)), allow_redirects=False)
        except requests.RequestException:
            raise GoogleError(NO_ANSWER, "unavailable") from None

    def call(self, method: str, path: str, login: str | None = None, body: dict | None = None) -> dict:
        resp = self._send(method, path, login, body)
        if resp.status_code == 401:          # the short-lived token ended early: one new one, one more try
            self.token = access_token(self.tenant_id, self.refresh, fresh=True)
            resp = self._send(method, path, login, body)
        data = _json(resp)
        if resp.status_code != 200:
            raise explain(resp.status_code, data)
        return data

    def search(self, customer_id: str, query: str, login: str | None, cap: int) -> tuple[list[dict], bool]:
        """(rows, truncated). The query asks for cap + 1 rows, so one row too many means there is more."""
        rows: list[dict] = []
        page = None
        for _ in range(MAX_PAGES):
            body = {"query": f"{query} LIMIT {cap + 1}"}
            if page:
                body["pageToken"] = page
            data = self.call("POST", f"customers/{customer_id}/googleAds:search", login, body)
            rows += [r for r in data.get("results") or [] if isinstance(r, dict)]
            page = data.get("nextPageToken")
            if not page or len(rows) > cap:
                break
        return rows[:cap], len(rows) > cap or bool(page)


def _num(v) -> float:
    """Google sends whole numbers (int64) as text and the rest as numbers."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return 0.0
    return f if math.isfinite(f) else 0.0


def _obj(row: dict, key: str) -> dict:
    v = row.get(key)
    return v if isinstance(v, dict) else {}


def _text(v, cap: int = 200) -> str:
    return str(v)[:cap] if v is not None else ""


def list_accounts(s: Session) -> dict:
    """Every active account this login can read: its own ones and the ones under its manager accounts."""
    names = s.call("GET", "customers:listAccessibleCustomers").get("resourceNames") or []
    roots = sorted({n.split("/", 1)[1] for n in names if isinstance(n, str) and re.fullmatch(r"customers/\d{10}", n)})
    query = ("SELECT customer_client.id, customer_client.descriptive_name, customer_client.manager, customer_client.currency_code, "
             "customer_client.time_zone, customer_client.test_account FROM customer_client WHERE customer_client.status = 'ENABLED'")

    def one(root: str):
        try:
            return root, s.search(root, query, root, MAX_ACCOUNTS), None
        except GoogleError as e:
            return root, ([], False), e

    with ThreadPoolExecutor(max_workers=6) as pool:
        answers = list(pool.map(one, roots[:MAX_LOGIN_ROOTS]))
    errors = [e for _, _, e in answers if e]
    if errors and len(errors) == len(answers):
        raise errors[0]
    found: dict[str, dict] = {}
    truncated = len(roots) > MAX_LOGIN_ROOTS
    for root, (rows, more), _ in answers:
        truncated = truncated or more
        for r in rows:
            c = _obj(r, "customerClient")
            cid = _text(c.get("id"), 20)
            if not CUSTOMER_RE.match(cid) or c.get("manager") is True:       # manager accounts hold no ads
                continue
            if cid in found and cid != root:                                 # direct access wins over a manager
                continue
            found[cid] = {"customer_id": cid, "name": _text(c.get("descriptiveName")) or cid, "currency": _text(c.get("currencyCode"), 3).upper(),
                          "time_zone": _text(c.get("timeZone"), 64), "test": c.get("testAccount") is True,
                          "login_customer_id": None if cid == root else root}
    accounts = sorted(found.values(), key=lambda a: (a["name"].lower(), a["customer_id"]))
    return {"accounts": accounts, "unreadable": len(errors), "truncated": truncated}


METRICS = "metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value"
CAMPAIGN = "customer.currency_code, campaign.id, campaign.name"
LEVELS = {
    "campaign": ("campaign", f"{CAMPAIGN}, campaign.status, campaign.advertising_channel_type"),
    "ad_group": ("ad_group", f"{CAMPAIGN}, ad_group.id, ad_group.name, ad_group.status"),
    "keyword": ("keyword_view", f"{CAMPAIGN}, ad_group.id, ad_group.name, ad_group_criterion.criterion_id, "
                                "ad_group_criterion.keyword.text, ad_group_criterion.keyword.match_type, ad_group_criterion.status"),
    "search_term": ("search_term_view", f"{CAMPAIGN}, search_term_view.search_term, search_term_view.status"),
}


def build_query(level: str, date_from: str, date_to: str) -> str:
    if level not in LEVELS:
        raise GoogleError(f"Invalid level. Choose one of: {sorted(LEVELS)}", "bad_input")
    try:
        a, b = date.fromisoformat(date_from), date.fromisoformat(date_to)
    except (TypeError, ValueError):
        raise GoogleError("Dates must look like 2026-12-31.", "bad_input") from None
    if a > b or (b - a).days >= MAX_DAYS:
        raise GoogleError(f"Choose a period of 1 to {MAX_DAYS} days.", "bad_input")
    resource, fields = LEVELS[level]
    # Only our own words and re-printed dates go into the query, never text from outside.
    return (f"SELECT {fields}, {METRICS} FROM {resource} WHERE segments.date BETWEEN '{a.isoformat()}' AND '{b.isoformat()}' "
            "AND metrics.impressions > 0 ORDER BY metrics.cost_micros DESC")


def _metrics(r: dict) -> dict:
    m = _obj(r, "metrics")
    return {"spend": round(_num(m.get("costMicros")) / 1_000_000, 6), "impressions": int(_num(m.get("impressions"))), "clicks": int(_num(m.get("clicks"))),
            "conversions": round(_num(m.get("conversions")), 4), "conversion_value": round(_num(m.get("conversionsValue")), 4)}


def parse_row(r: dict, level: str) -> dict:
    c, g = _obj(r, "campaign"), _obj(r, "adGroup")
    row = {"campaign_id": _text(c.get("id"), 30), "campaign_name": _text(c.get("name")), **_metrics(r)}
    if level == "campaign":
        return {**row, "id": row["campaign_id"], "name": row["campaign_name"], "status": _text(c.get("status"), 40), "type": _text(c.get("advertisingChannelType"), 60)}
    if level == "search_term":
        t = _obj(r, "searchTermView")
        return {**row, "term": _text(t.get("searchTerm"), 500), "status": _text(t.get("status"), 40)}
    row.update(ad_group_id=_text(g.get("id"), 30), ad_group_name=_text(g.get("name")))
    if level == "ad_group":
        return {**row, "id": row["ad_group_id"], "name": row["ad_group_name"], "status": _text(g.get("status"), 40)}
    k = _obj(r, "adGroupCriterion")
    word = _obj(k, "keyword")
    return {**row, "id": f"{row['ad_group_id']}~{_text(k.get('criterionId'), 30)}", "name": _text(word.get("text")),
            "match_type": _text(word.get("matchType"), 20), "status": _text(k.get("status"), 40)}


def group_terms(rows: list[dict]) -> list[dict]:
    """Google splits one search over ad groups. Joined again, so a search that worked elsewhere does not look wasted."""
    out: dict[str, dict] = {}
    for r in rows:
        if not r["term"]:
            continue
        t = out.setdefault(r["term"], {"id": r["term"], "name": r["term"], "campaigns": [], "excluded": True, "spend": 0.0,
                                       "impressions": 0, "clicks": 0, "conversions": 0.0, "conversion_value": 0.0})
        for f in ("spend", "impressions", "clicks", "conversions", "conversion_value"):
            t[f] = round(t[f] + r[f], 6)
        t["excluded"] = t["excluded"] and r["status"] in ("EXCLUDED", "ADDED_EXCLUDED")
        if r["campaign_name"] and r["campaign_name"] not in t["campaigns"] and len(t["campaigns"]) < 3:
            t["campaigns"].append(r["campaign_name"])
    return sorted(out.values(), key=lambda t: -t["spend"])


def insights(s: Session, customer_id: str, login: str | None, date_from: str, date_to: str, level: str) -> dict:
    raw, truncated = s.search(customer_id, build_query(level, date_from, date_to), login, ROW_CAP[level])
    rows = [parse_row(r, level) for r in raw]
    if level == "search_term":
        rows = group_terms(rows)
        truncated = truncated or len(rows) > TERM_CAP
        rows = rows[:TERM_CAP]
    currency = next((_text(_obj(r, "customer").get("currencyCode"), 3) for r in raw if _obj(r, "customer").get("currencyCode")), None)
    return {"customer_id": customer_id, "level": level, "currency": currency, "rows": rows, "truncated": truncated}


# ---------------------------------------------------------------- tools

def register(server, internal_only) -> None:
    """Adds the tools to the internal server. internal_only is hosted_app's marker, True only inside /internal/tools/call."""

    def run(tool: str, args: dict, fn) -> dict:
        tenant, store = current_tenant(), get_store()

        def done(result: str, out: dict) -> dict:
            store.log_audit(tenant.id, tenant.key_label, tool, args, result)
            return out

        if not internal_only.get():
            return done("denied", {"error": NOT_AVAILABLE})
        try:
            return done("ok", fn(tenant.id, store))
        except GoogleError as e:
            return done("denied" if str(e) == NO_ACCESS else "error", {"error": str(e)})

    def refresh_of(store, tenant_id: str) -> str:
        _config()
        token = store.get_google_refresh(tenant_id)
        if token is None:
            raise GoogleError(NOT_CONNECTED, "not_connected")
        return token

    @server.tool()
    def google_status() -> dict:
        """Is Google Ads switched on for this platform (yes/no only). Read-only, internal API only."""
        return run("google_status", {}, lambda tid, store: {"configured": is_configured()})

    @server.tool()
    def google_auth_url(redirect_uri: str, state: str, code_challenge: str) -> dict:
        """The address of Google's permission page. Internal API only."""
        return run("google_auth_url", {}, lambda tid, store: {"url": auth_url(redirect_uri, state, code_challenge)})

    @server.tool()
    def google_connect(code: str, code_verifier: str, redirect_uri: str) -> dict:
        """Finish connecting: trades Google's one-time code and stores the connection encrypted. Internal API only."""
        def work(tid, store):
            refresh = exchange_code(code, code_verifier, redirect_uri)
            try:
                store.save_google_refresh(tid, refresh)
            except Exception:                         # a database message could quote the row
                raise GoogleError("The connection could not be saved. Try again.", "not_saved") from None
            _forget(tid)
            return {"ok": True}
        return run("google_connect", {}, work)       # the code is a secret, so the audit row holds nothing

    @server.tool()
    def google_disconnect() -> dict:
        """Ends the connection at Google and deletes the stored token. Internal API only."""
        def work(tid, store):
            try:
                token = store.get_google_refresh(tid)
            except Exception:                         # unreadable token (key changed): it must still be deletable
                token = None
            ended = revoke(token) if token else False
            deleted = store.delete_google_connection(tid)
            _forget(tid)
            return {"ok": True, "deleted": deleted, "revoked": ended}
        return run("google_disconnect", {}, work)

    @server.tool()
    def google_list_accounts() -> dict:
        """Google Ads accounts the connected login can read. Read-only, internal API only."""
        return run("google_list_accounts", {}, lambda tid, store: list_accounts(Session(tid, refresh_of(store, tid))))

    @server.tool()
    def google_ads_insights(customer_id: str, date_from: str, date_to: str, level: str = "campaign") -> dict:
        """Google Ads results of one linked account for a date range. Read-only, internal API only.

        customer_id: 10 digits. date_from/date_to: YYYY-MM-DD. level: campaign, ad_group, keyword or search_term.
        """
        cid = customer_id.replace("-", "").strip()
        ok = bool(CUSTOMER_RE.match(cid))

        def work(tid, store):
            link = store.google_link(tid, cid) if ok else None
            if link is None:
                raise GoogleError(NO_ACCESS)
            refresh = refresh_of(store, tid)
            key = (tid, _key(tid, refresh), cid, link["login_customer_id"], date_from, date_to, level)
            with _lock:
                hit = _results.get(key)
            if hit and hit[0] > time.time():
                return hit[1]
            out = insights(Session(tid, refresh), cid, link["login_customer_id"], date_from, date_to, level)
            with _lock:
                if len(_results) > 200:
                    _results.clear()
                _results[key] = (time.time() + RESULT_TTL, out)
            return out
        return run("google_ads_insights", {"customer_id": cid if ok else "invalid", "date_from": date_from[:10], "date_to": date_to[:10], "level": level[:20]}, work)
