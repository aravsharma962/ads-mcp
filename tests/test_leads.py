"""Reading leads of Meta instant forms (read only). Run: python tests/test_leads.py"""
import json
import os
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
os.environ["STORE"] = "memory"
from cryptography.fernet import Fernet
os.environ["TOKEN_ENC_KEY"] = Fernet.generate_key().decode()
SECRET = "hub-secret-for-tests-0123456789abcdef"
os.environ["HUB_SERVICE_SECRET"] = SECRET
for k in ("ENABLE_LEAD_SYNC", "ENABLE_META_WRITES"):
    os.environ.pop(k, None)

import requests  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
import hosted_app  # noqa: E402
import leads  # noqa: E402
from store import get_store  # noqa: E402

store = get_store()
A = store.create_tenant("A"); B = store.create_tenant("B")
store.add_connection(A.id, "meta", "act_111", "TOKEN_A_SECRET")
store.add_connection(B.id, "meta", "act_222", "TOKEN_B_SECRET")
c = TestClient(hosted_app.app)
NOW = int(time.time())
PAGE, FORM = "70001", "80001"
TOOLS = {"meta_lead_pages", "meta_lead_forms", "meta_form_leads"}
LEAD = {"id": "1234567890123456", "created_time": "2026-12-24T09:00:00+0000", "ad_id": "120210000000000003", "ad_name": "Offer\nbanner",
        "adset_id": "120210000000000002", "campaign_id": "120210000000000001", "platform": "fb",
        "field_data": [{"name": "full_name", "values": ["Asha Rao"]}, {"name": "phone_number", "values": ["+919800000001"]}],
        "custom_disclaimer_responses": [{"checkbox_key": "ok_to_call", "is_checked": "1"}]}


def resp(body, status=200):
    m = MagicMock(status_code=status, text="x")
    m.json.return_value = body
    return m


def error(code, status=400, **o):
    return resp({"error": {"code": code, "message": "bad +919800000001 TOKEN_A_SECRET PAGE_TOKEN", **o}}, status)


class Meta:
    """Answers like the Graph API: `over` replaces the answer for a path ending."""

    def __init__(self, over=None):
        self.over, self.calls = over or {}, []

    def get(self, url, headers=None, params=None, timeout=None):
        assert timeout and timeout <= leads.REQUEST_SECONDS
        path = url.split("graph.facebook.com/")[1].split("/", 1)[1]
        self.calls.append((path, headers["Authorization"], params))
        if path in self.over:
            r = self.over[path]
            r = r(params) if type(r) is type(resp) else r
            if isinstance(r, Exception):
                raise r
            return r
        if path == "act_111/promote_pages":
            return resp({"data": [{"id": PAGE, "name": "Clinic"}]})
        if path == PAGE:
            return resp({"access_token": "PAGE_TOKEN", "id": PAGE})
        if path == f"{PAGE}/leadgen_forms":
            return resp({"data": [{"id": FORM, "name": "Implant form", "status": "ACTIVE", "leads_count": 12, "page": {"access_token": "PAGE_TOKEN"}}]})
        if path == FORM:
            return resp({"id": FORM, "page_id": PAGE})
        if path == f"{FORM}/leads":
            return resp({"data": [LEAD], "paging": {"cursors": {"after": "CUR_1"}, "next": "https://graph.facebook.com/x?access_token=PAGE_TOKEN"}})
        raise AssertionError("unexpected " + path)

    def __enter__(self):
        self.p = [patch("requests.get", side_effect=self.get), patch("requests.post", side_effect=AssertionError("no writes"))]
        [p.start() for p in self.p]
        return self

    def __exit__(self, *a):
        [p.stop() for p in self.p]


def call(tool, args=None, tenant=A):
    r = c.post("/internal/tools/call", headers={"X-Hub-Secret": SECRET, "X-Tenant-Id": tenant.id},
               json={"name": tool, "arguments": {"external_id": "act_111", **(args or {})}})
    assert r.status_code == 200, r.text
    return r.json()["result"]


READ = {"page_id": PAGE, "form_id": FORM, "since": NOW - 3600}
ALL = [("meta_lead_pages", {}), ("meta_lead_forms", {"page_id": PAGE}), ("meta_form_leads", READ)]


def test_off_without_its_own_switch():
    for value in (None, "0", "true"):
        os.environ.pop("ENABLE_LEAD_SYNC", None)
        if value:
            os.environ["ENABLE_LEAD_SYNC"] = value
        for tool, a in ALL:
            with Meta() as m:
                assert "not enabled" in call(tool, a)["error"]
            assert m.calls == [] and store.audit[-1]["result"] == "denied"
    os.environ["ENABLE_LEAD_SYNC"] = "1"


def test_never_public_and_refuses_outside_internal_api():
    from tenancy import reset_current, set_current
    assert not TOOLS & {t.name for t in hosted_app.mcp._tool_manager.list_tools()}
    assert TOOLS <= {t.name for t in hosted_app.write_mcp._tool_manager.list_tools()}
    ctx = set_current(A)
    try:
        with Meta() as m:
            for tool, a in ALL:
                assert "not available" in getattr(hosted_app, tool)(external_id="act_111", **a)["error"]
        assert m.calls == []
    finally:
        reset_current(ctx)


def test_other_agencies_are_denied():
    for tool, a in ALL:
        with Meta() as m:
            assert "do not have access" in call(tool, a, tenant=B)["error"]
        assert m.calls == []


def test_lists_pages_and_forms_without_tokens():
    with Meta():
        assert call("meta_lead_pages") == {"pages": [{"id": PAGE, "name": "Clinic"}]}
    with Meta() as m:
        out = call("meta_lead_forms", {"page_id": PAGE})
    assert out == {"forms": [{"id": FORM, "name": "Implant form", "status": "ACTIVE", "leads": 12}]}
    assert [x[1] for x in m.calls] == ["Bearer TOKEN_A_SECRET", "Bearer TOKEN_A_SECRET", "Bearer PAGE_TOKEN"]


def test_reads_leads_with_the_page_token():
    with Meta() as m:
        out = call("meta_form_leads", {**READ, "after": "CUR_0", "limit": 50})
    assert out == {"next": "CUR_1", "leads": [{
        "id": LEAD["id"], "created_time": LEAD["created_time"], "ad_id": LEAD["ad_id"], "ad_name": "Offer banner", "adset_id": LEAD["adset_id"],
        "campaign_id": LEAD["campaign_id"], "answers": LEAD["field_data"], "ticks": [{"name": "ok_to_call", "ticked": True}]}]}
    path, auth, params = m.calls[-1]
    assert path == f"{FORM}/leads" and auth == "Bearer PAGE_TOKEN"
    assert params["after"] == "CUR_0" and params["limit"] == 50
    assert json.loads(params["filtering"]) == [{"field": "time_created", "operator": "GREATER_THAN", "value": NOW - 3601}]


def test_a_page_the_account_may_not_use_is_never_opened():
    for tool, a in (("meta_lead_forms", {"page_id": "99999"}), ("meta_form_leads", {**READ, "page_id": "99999"})):
        with Meta() as m:
            assert call(tool, a)["error"].startswith("forbidden")
        assert [x[0] for x in m.calls] == ["act_111/promote_pages"]
        assert store.audit[-1]["result"] == "denied"


def test_a_form_of_another_page_is_never_read():
    for answer in ({"id": FORM, "page_id": "99999"}, {"id": FORM}, {"id": FORM, "page_id": None}):
        with Meta({FORM: resp(answer)}) as m:
            out = call("meta_form_leads", READ)
        assert out["error"].startswith("forbidden"), (answer, out)
        assert f"{FORM}/leads" not in [x[0] for x in m.calls]


def test_bad_input_never_reaches_meta():
    bad = [{"page_id": "../me"}, {"page_id": "1"}, {"form_id": "80001/leads"}, {"form_id": "९९९९९"}, {"since": 0}, {"since": NOW + 3600},
           {"after": "a b"}, {"after": "x&y=1"}, {"limit": 0}, {"limit": 101}, {"form_id": FORM + "\n"}]
    for o in bad:
        with Meta() as m:
            assert call("meta_form_leads", {**READ, **o})["error"].startswith("Invalid"), o
        assert m.calls == [], o


def test_page_list_is_followed_by_cursor_only():
    def pages(params):
        return resp({"data": [{"id": PAGE, "name": "Clinic"}]}) if params.get("after") == "P2" else resp(
            {"data": [{"id": "71111", "name": ""}], "paging": {"next": "https://evil.example/x", "cursors": {"after": "P2"}}})
    with Meta({"act_111/promote_pages": pages}):
        assert [p["id"] for p in call("meta_lead_pages")["pages"]] == ["71111", PAGE]
    with Meta({f"{FORM}/leads": resp({"data": [LEAD], "paging": {"next": "https://graph.facebook.com/x"}})}):
        assert call("meta_form_leads", READ)["error"].startswith("failed")        # more leads we cannot reach is an error


def test_failures_are_plain_and_repeat_nothing():
    leads_path = f"{FORM}/leads"
    cases = [(leads_path, error(200, 403), "permission", "leads_retrieval"), (leads_path, error(10), "permission", "leads_retrieval"),
             (f"{PAGE}/leadgen_forms", error(200), "permission", "pages_manage_ads"), (leads_path, error(190, 401), "permission", "Connect the ad account again"),
             (PAGE, resp({"id": PAGE}), "permission", "does not manage"), ("act_111/promote_pages", error(200), "permission", "pages_show_list"),
             (leads_path, error(4), "busy", ""), (leads_path, error(80005), "busy", ""), (leads_path, resp({}, 429), "busy", ""),
             (leads_path, error(100), "notfound", ""), (leads_path, resp({}, 500), "failed", ""), (leads_path, resp([]), "failed", ""),
             (leads_path, requests.Timeout("PAGE_TOKEN"), "failed", "")]
    for path, answer, word, part in cases:
        with Meta({path: answer}):
            out = call("meta_lead_forms", {"page_id": PAGE}) if "leadgen_forms" in path else call("meta_form_leads", READ)
        assert out["error"].startswith(word + ":") and part in out["error"], (word, out)
        assert "9800000001" not in json.dumps(out) and "TOKEN" not in json.dumps(out)
        assert store.audit[-1]["result"] == "error"


def test_odd_rows_are_cleaned_or_left_out():
    rows = [{"id": "x"}, {"id": "55", "created_time": None}, "text", {"id": "1234567890123457", "created_time": "2026-12-24T09:00:00+0000",
             "field_data": [{"name": "q", "values": ["a\x00b", None, "z" * 900]}, "bad", {"values": ["1"]}], "ad_id": "abc"}]
    with Meta({f"{FORM}/leads": resp({"data": rows})}):
        out = call("meta_form_leads", READ)
    assert out["next"] is None and len(out["leads"]) == 1
    only = out["leads"][0]
    assert only["ad_id"] is None and only["answers"] == [{"name": "q", "values": ["a b", "z" * 500]}] and only["ticks"] == []


def test_audit_holds_counts_only():
    with Meta():
        call("meta_form_leads", READ)
    assert store.audit[-1]["args_redacted"] == {"external_id": "act_111", "leads": 1} and store.audit[-1]["result"] == "ok"
    call("meta_lead_pages", {"external_id": "Asha +919800000001"})
    blob = json.dumps(store.audit)
    for bad in ("Asha", "9800000001", "TOKEN", LEAD["id"], "full_name"):
        assert bad not in blob, bad


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
