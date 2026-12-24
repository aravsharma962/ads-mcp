"""Google Ads module (read only). Everything is faked, no call leaves. Run: python tests/test_google_ads.py"""
import inspect
import json
import os
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.parse import parse_qs, urlsplit

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))
os.environ["STORE"] = "memory"
from cryptography.fernet import Fernet
os.environ["TOKEN_ENC_KEY"] = Fernet.generate_key().decode()
SECRET = "hub-secret-for-tests-0123456789abcdef"
os.environ["HUB_SERVICE_SECRET"] = SECRET

import requests  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
import google_ads  # noqa: E402
import hosted_app  # noqa: E402
from store import get_store  # noqa: E402

store = get_store()
A, B, M = (store.create_tenant(n) for n in "ABM")
KEY_A = store.create_api_key(A.id)
CA, CB = store.create_client(A.id, "CA", "INR"), store.create_client(B.id, "CB", "INR")
ACC, MGR, ACC_B = "1112223334", "9998887776", "5556667778"
store.add_client_account(CA["id"], "google", ACC, MGR)
store.add_client_account(CB["id"], "google", ACC_B)
REFRESH_A, REFRESH_B, CODE = "1//REFRESH_A_SECRET", "1//REFRESH_B_SECRET", "4/ONE_TIME_CODE"
CLIENT_SECRET = "GOCSPX-client-secret"
BACK = "https://app.example/api/google/callback"
OK_TOKEN = {"access_token": "ya29.ACCESS", "expires_in": 3599, "scope": google_ads.SCOPE, "refresh_token": REFRESH_A}
replies = []
c = TestClient(hosted_app.app)


def resp(data, status=200):
    m = MagicMock(status_code=status)
    m.json.return_value = data
    return m


def failure(code, status=403, top="PERMISSION_DENIED"):
    return resp({"error": {"code": status, "status": top, "message": "RAW GOOGLE TEXT", "details": [
        {"@type": "type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure", "errors": [{"errorCode": {"authorizationError": code}, "message": "RAW GOOGLE TEXT"}]}]}}, status)


class Google:
    """Fake Google: token() answers sign-in posts, api() answers Google Ads calls."""

    def __init__(self, api=None, token=None):
        self.api, self.token = api or (lambda *a: resp({})), token or (lambda url, data: resp(OK_TOKEN))
        self.posts, self.calls = [], []

    def post(self, url, data=None, timeout=None, allow_redirects=None):
        self.posts.append((url, data))
        assert timeout and allow_redirects is False
        return self.token(url, data)

    def request(self, method, url, headers=None, json=None, timeout=None, allow_redirects=None):
        self.calls.append((method, url, headers, json))
        assert timeout and allow_redirects is False
        return self.api(method, url, headers, json)

    def __enter__(self):
        google_ads._access.clear(); google_ads._results.clear()
        os.environ.update(GOOGLE_ADS_CLIENT_ID="cid.apps.googleusercontent.com", GOOGLE_ADS_CLIENT_SECRET=CLIENT_SECRET)
        self.p = [patch("google_ads.requests.post", side_effect=self.post), patch("google_ads.requests.request", side_effect=self.request)]
        for p in self.p:
            p.start()
        return self

    def __exit__(self, *a):
        for p in self.p:
            p.stop()


def call(name, tenant=A, **args):
    r = c.post("/internal/tools/call", headers={"X-Hub-Secret": SECRET, "X-Tenant-Id": tenant.id}, json={"name": name, "arguments": args})
    replies.append(r.text)
    return r.json().get("result", r.json())


def connect(tenant=A, refresh=REFRESH_A):
    store.save_google_refresh(tenant.id, refresh)


def read(level="campaign", cid=ACC, tenant=A, **kw):
    return call("google_ads_insights", tenant, customer_id=cid, date_from=kw.get("a", "2026-12-01"), date_to=kw.get("b", "2026-12-07"), level=level)


def row(cost, conv=0, name="Brand", cid="1", **extra):
    return {"customer": {"currencyCode": "INR"}, "campaign": {"id": cid, "name": name, "status": "ENABLED", "advertisingChannelType": "SEARCH"},
            "metrics": {"costMicros": str(cost), "impressions": "1000", "clicks": "50", "conversions": conv, "conversionsValue": 12.5}, **extra}


# ---------------------------------------------------------------- where the tools are

def test_tools_are_internal_only_and_read_only():
    names = {t.name for t in __import__("anyio").run(hosted_app.write_mcp.list_tools)}
    mine = {n for n in names if n.startswith("google_")}
    assert mine == {"google_status", "google_auth_url", "google_connect", "google_disconnect", "google_list_accounts", "google_ads_insights"}
    public = {t.name for t in __import__("anyio").run(hosted_app.mcp.list_tools)}
    assert not any("google" in n for n in public)
    src = inspect.getsource(google_ads)
    assert ":mutate" not in src and "developer-token" not in src
    # Outside /internal/tools/call the tools answer nothing, even with a tenant.
    ctx = hosted_app.set_current(A)
    try:
        out = __import__("anyio").run(hosted_app.write_mcp.call_tool, "google_list_accounts", {})
    finally:
        hosted_app.reset_current(ctx)
    assert google_ads.NOT_AVAILABLE in str(out)


def test_off_without_settings():
    os.environ.pop("GOOGLE_ADS_CLIENT_ID", None); os.environ.pop("GOOGLE_ADS_CLIENT_SECRET", None)
    connect()
    assert call("google_status") == {"configured": False}
    for out in (read(), call("google_list_accounts"), call("google_auth_url", redirect_uri=BACK, state="s" * 30, code_challenge="c" * 43)):
        assert out == {"error": google_ads.NOT_CONFIGURED}, out


# ---------------------------------------------------------------- connecting

def test_permission_page_address():
    with Google():
        u = urlsplit(call("google_auth_url", redirect_uri=BACK, state="s" * 30, code_challenge="c" * 43)["url"])
        q = {k: v[0] for k, v in parse_qs(u.query).items()}
        assert (u.scheme, u.netloc) == ("https", "accounts.google.com")
        assert q["scope"] == google_ads.SCOPE and q["access_type"] == "offline" and q["prompt"] == "consent"
        assert q["code_challenge_method"] == "S256" and q["redirect_uri"] == BACK and "client_secret" not in q
        for bad in ("http://app.example/api/google/callback", "https://app.example/other", "javascript:alert(1)"):
            assert "error" in call("google_auth_url", redirect_uri=bad, state="s" * 30, code_challenge="c" * 43), bad


def test_connect_stores_the_token_encrypted_and_never_returns_it():
    store.google.clear()
    with Google() as g:
        assert call("google_connect", code=CODE, code_verifier="v" * 43, redirect_uri=BACK) == {"ok": True}
        url, data = g.posts[0]
        assert url == google_ads.TOKEN_URL and data["code"] == CODE and data["code_verifier"] == "v" * 43 and data["grant_type"] == "authorization_code"
    assert REFRESH_A not in store.google[A.id] and store.get_google_refresh(A.id) == REFRESH_A
    assert store.get_google_refresh(B.id) is None and store.conns == []        # never in the Meta table


def test_connect_failures_store_nothing():
    store.google.clear()
    cases = [
        (lambda u, d: resp({**OK_TOKEN, "scope": "openid"}), "permission was not given"),
        (lambda u, d: resp({k: v for k, v in OK_TOKEN.items() if k != "refresh_token"}), "lasting connection"),
        (lambda u, d: resp({"error": "invalid_grant"}, 400), "expired"),
        (lambda u, d: resp({"error": "invalid_client"}, 401), "client ID or secret"),
        (lambda u, d: resp({"error": "redirect_uri_mismatch"}, 400), "return address"),
        (lambda u, d: resp({}, 503), "did not answer"),
    ]
    for token, words in cases:
        with Google(token=token):
            out = call("google_connect", code=CODE, code_verifier="v" * 43, redirect_uri=BACK)
        assert words in out["error"], out
    with Google(), patch.object(store, "save_google_refresh", side_effect=RuntimeError("row has " + REFRESH_A)):
        assert call("google_connect", code=CODE, code_verifier="v" * 43, redirect_uri=BACK) == {"error": "The connection could not be saved. Try again."}
    assert store.google == {}


def test_disconnect_revokes_and_deletes_only_this_tenant():
    connect(); connect(B, REFRESH_B)
    with Google(token=lambda u, d: resp({})) as g:
        assert call("google_disconnect") == {"ok": True, "deleted": True, "revoked": True}
        assert g.posts == [(google_ads.REVOKE_URL, {"token": REFRESH_A})]
    assert store.get_google_refresh(A.id) is None and store.get_google_refresh(B.id) == REFRESH_B
    connect()
    with patch("google_ads.requests.post", side_effect=requests.ConnectionError("x")):      # Google is down: still deleted here
        assert call("google_disconnect") == {"ok": True, "deleted": True, "revoked": False}
    assert store.get_google_refresh(A.id) is None


# ---------------------------------------------------------------- accounts

def test_lists_accounts_under_managers_and_direct_ones():
    connect()

    def api(method, url, headers, body):
        if url.endswith("customers:listAccessibleCustomers"):
            assert method == "GET" and "login-customer-id" not in headers
            return resp({"resourceNames": [f"customers/{MGR}", f"customers/{ACC_B}", "customers/3334445556", "bad/1"]})
        root = headers["login-customer-id"]
        assert url == f"https://googleads.googleapis.com/v26/customers/{root}/googleAds:search"
        cc = lambda i, n, **k: {"customerClient": {"id": i, "descriptiveName": n, "currencyCode": "INR", "timeZone": "Asia/Kolkata", **k}}
        if root == MGR:
            return resp({"results": [cc(MGR, "Agency", manager=True), cc(ACC, "Clinic"), cc(ACC_B, "Shop"), cc("7", "bad id")]})
        if root == ACC_B:
            return resp({"results": [cc(ACC_B, "Shop")]})
        return failure("CUSTOMER_NOT_ENABLED")
    with Google(api):
        out = call("google_list_accounts")
    assert [(a["customer_id"], a["login_customer_id"]) for a in out["accounts"]] == [(ACC, MGR), (ACC_B, None)], out
    assert out["unreadable"] == 1 and out["truncated"] is False
    with Google(lambda m, u, h, b: resp({"resourceNames": [f"customers/{MGR}"]}) if m == "GET" else failure("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION")):
        assert "Explorer access" in call("google_list_accounts")["error"]
    with Google(lambda *a: resp({})):
        assert call("google_list_accounts")["accounts"] == []


# ---------------------------------------------------------------- results

def test_campaign_numbers_headers_and_query():
    connect()
    with Google(lambda *a: resp({"results": [row(1234567890, 3.5)]})) as g:
        out = read()
        method, url, headers, body = g.calls[0]
        assert method == "POST" and url == f"https://googleads.googleapis.com/v26/customers/{ACC}/googleAds:search"
        assert headers == {"Authorization": "Bearer ya29.ACCESS", "login-customer-id": MGR}
        assert "BETWEEN '2026-12-01' AND '2026-12-07'" in body["query"] and "pageSize" not in body and body["query"].endswith("LIMIT 1001")
        read(); assert len(g.calls) == 1                                    # answered from the short cache
        read("ad_group"); assert len(g.calls) == 2 and len(g.posts) == 1    # one access token for both
    r = out["rows"][0]
    assert out["currency"] == "INR" and r["spend"] == 1234.56789 and r["conversions"] == 3.5 and r["clicks"] == 50 and r["impressions"] == 1000
    assert r["type"] == "SEARCH" and r["status"] == "ENABLED" and out["truncated"] is False


def test_tenants_are_kept_apart():
    connect(); connect(B, REFRESH_B)
    with Google(lambda *a: resp({"results": [row(1)]})) as g:
        before = len(store.audit)
        for cid in (ACC_B, "0000000000", "123", "act_111", f"{ACC}/x", ""):
            assert read(cid=cid) == {"error": google_ads.NO_ACCESS}, cid
        assert read(cid=ACC, tenant=B) == {"error": google_ads.NO_ACCESS} and read(tenant=M) == {"error": google_ads.NO_ACCESS}
        assert g.calls == [] and g.posts == []
        assert all(a["result"] == "denied" for a in store.audit[before:])
        read(); assert "error" not in read(cid=ACC_B, tenant=B)
        assert [p[1]["refresh_token"] for p in g.posts] == [REFRESH_A, REFRESH_B]


def test_bad_input_never_reaches_google():
    connect()
    with Google() as g:
        for kw in ({"level": "ad"}, {"a": "2026-12-08"}, {"a": "x' OR 1"}, {"a": "2025-01-01"}, {"b": "2026-12-07' LIMIT 1"}):
            assert "error" in read(**kw), kw
        assert g.calls == []


def test_paging_and_row_cap():
    connect()
    pages = iter([{"results": [row(5)] * 600, "nextPageToken": "P2"}, {"results": [row(4)] * 401}])
    with Google(lambda *a: resp(next(pages))) as g:
        out = read()
        assert "pageToken" not in g.calls[0][3] and g.calls[1][3]["pageToken"] == "P2" and g.calls[0][3]["query"] == g.calls[1][3]["query"]
    assert len(out["rows"]) == 1000 and out["truncated"] is True
    with Google(lambda *a: resp({"results": [], "nextPageToken": "again"})) as g:       # never loops for ever
        assert read()["truncated"] is True and len(g.calls) == google_ads.MAX_PAGES


def test_keyword_and_ad_group_rows():
    connect()
    extra = {"adGroup": {"id": "7", "name": "Implants", "status": "PAUSED"}, "adGroupCriterion": {"criterionId": "9", "status": "ENABLED", "keyword": {"text": "dental implant", "matchType": "PHRASE"}}}
    with Google(lambda *a: resp({"results": [row(2_000_000, **extra)]})):
        k, g = read("keyword")["rows"][0], read("ad_group")["rows"][0]
    assert (k["id"], k["name"], k["match_type"], k["ad_group_name"]) == ("7~9", "dental implant", "PHRASE", "Implants")
    assert (g["id"], g["name"], g["status"]) == ("7", "Implants", "PAUSED")


def test_a_search_is_joined_over_ad_groups():
    connect()
    t = lambda cost, conv, term, status="NONE", name="Brand": row(cost, conv, name, searchTermView={"searchTerm": term, "status": status})
    with Google(lambda *a: resp({"results": [t(900_000_000, 0, "free implant"), t(500_000_000, 0, "implant cost"), t(100_000_000, 1, "implant cost", name="Other"), t(1, 0, "jobs", "EXCLUDED")]})):
        rows = {r["name"]: r for r in read("search_term")["rows"]}
    assert rows["implant cost"]["conversions"] == 1 and rows["implant cost"]["spend"] == 600 and rows["implant cost"]["campaigns"] == ["Brand", "Other"]
    assert rows["free implant"]["conversions"] == 0 and rows["jobs"]["excluded"] is True and rows["free implant"]["excluded"] is False


def test_plain_errors():
    connect()
    for reply, words in (
        (failure("USER_PERMISSION_DENIED"), "cannot open"), (failure("CUSTOMER_NOT_ENABLED"), "not active"),
        (failure("CLOUD_PROJECT_NOT_APPROVED_FOR_PRODUCTION"), "Explorer access"), (failure("SOMETHING_NEW", 400), "refused the request (SOMETHING_NEW)"),
        (resp({"error": {"status": "RESOURCE_EXHAUSTED"}}, 429), "used up"), (resp([], 502), "did not answer"), (resp("<html>", 404), "refused the request (404)"),
        (resp({"error": {"status": "PERMISSION_DENIED", "details": [{"reason": "SERVICE_DISABLED"}]}}, 403), "not switched on in Google Cloud"),
    ):
        with Google(lambda *a: reply):
            out = read()
        assert words in out["error"] and "RAW" not in json.dumps(out), out
    with Google(lambda *a: resp({}), token=lambda u, d: resp({"error": "invalid_grant"}, 400)):
        assert read() == {"error": google_ads.RECONNECT}
    with Google() as g:
        g.request = None
        with patch("google_ads.requests.request", side_effect=requests.Timeout("ya29.ACCESS")):
            assert read() == {"error": google_ads.NO_ANSWER}
    store.google.pop(A.id)
    with Google():
        assert read() == {"error": google_ads.NOT_CONNECTED}


def test_one_new_access_token_after_a_401():
    connect()
    answers = iter([resp({}, 401), resp({"results": [row(1_000_000)]})])
    with Google(lambda *a: next(answers)) as g:
        assert read()["rows"][0]["spend"] == 1 and len(g.posts) == 2
    with Google(lambda *a: resp({}, 401)) as g:
        assert read() == {"error": google_ads.RECONNECT} and len(g.calls) == 2


# ---------------------------------------------------------------- never mixed up with Meta

def test_google_rows_never_reach_a_meta_call():
    store.add_connection(A.id, "meta", "act_111", "META_TOKEN")
    store.conns.append({"tenant_id": A.id, "platform": "google", "external_id": ACC, "token_enc": "x"})      # should not exist, but must be harmless
    connect()
    h = {"X-Hub-Secret": SECRET, "X-Tenant-Id": A.id}
    assert c.get("/internal/accounts", headers=h).json() == [{"platform": "meta", "external_id": "act_111"}]
    assert call("list_my_accounts") == [{"platform": "meta", "external_id": "act_111"}]
    assert store.list_client_accounts(CA["id"]) == []
    with patch("ads_api.requests.get", side_effect=AssertionError("Meta was called")), patch("ads_api.requests.post", side_effect=AssertionError("Meta was called")):
        d = {"date_from": "2026-12-01", "date_to": "2026-12-02"}
        assert call("ads_performance", client_id=CA["id"], **d) == {"error": "This client has no ad accounts connected."}
        for name, args in (("meta_ads_insights", d), ("meta_campaign_insights", {}), ("meta_check_targets", {}), ("meta_build", {"tool": "ads_get_lead_forms", "arguments": {}})):
            assert "error" in call(name, external_id=ACC, **args), name


def test_key_rotation_covers_google():
    sys.path.insert(0, str(ROOT / "scripts"))
    from rotate_tokens import rotate_all
    from store import InMemoryStore
    s = InMemoryStore()
    t = s.create_tenant("R")
    s.save_google_refresh(t.id, REFRESH_A)
    old = s.google[t.id]
    assert rotate_all(s, True) == {"tenants": 1, "connections": 1, "readable": 1, "rotated": 1, "failed": 0}
    assert s.google[t.id] != old and s.get_google_refresh(t.id) == REFRESH_A


def test_no_secret_in_any_reply_or_audit_row():
    blob = "".join(replies) + json.dumps(store.audit)
    for s in (REFRESH_A, REFRESH_B, CODE, CLIENT_SECRET, "ya29.ACCESS", "META_TOKEN", "v" * 43):
        assert s not in blob, s


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
