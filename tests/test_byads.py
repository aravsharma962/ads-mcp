"""byadsco builder bridge. Chalane ka: python tests/test_byads.py"""
import json
import os
import sys
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
os.environ["STORE"] = "memory"
from cryptography.fernet import Fernet
os.environ["TOKEN_ENC_KEY"] = Fernet.generate_key().decode()
SECRET = "hub-secret-for-tests-0123456789abcdef"
os.environ["HUB_SERVICE_SECRET"] = SECRET
os.environ["BYADS_URL"] = "https://builder.example/mcp"
os.environ["BYADS_API_KEY"] = "BUILDER_KEY_SECRET_999"
os.environ["BYADS_MAX_DAILY_BUDGET_MINOR"] = "100000"
os.environ.pop("ENABLE_META_WRITES", None)

import requests  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
import byads  # noqa: E402
import hosted_app  # noqa: E402
from ads_api import MetaError  # noqa: E402
from store import get_store  # noqa: E402

store = get_store()
A = store.create_tenant("A"); B = store.create_tenant("B")
KEY_A = store.create_api_key(A.id)
store.add_connection(A.id, "meta", "act_111", "TOKEN_A_SECRET")
store.add_connection(B.id, "meta", "act_222", "TOKEN_B_SECRET")
c = TestClient(hosted_app.app)


def sse(obj):
    return "event: message\ndata: " + json.dumps(obj) + "\n\n"


def ok_reply(payload):
    return sse({"result": {"content": [{"type": "text", "text": json.dumps(payload)}]}, "jsonrpc": "2.0", "id": 1})


def resp(text, status=200):
    r = MagicMock(); r.status_code = status; r.text = text
    return r


def raises(fn, contains):
    try:
        fn()
    except MetaError as e:
        assert contains in str(e), str(e)
        return
    raise AssertionError("expected MetaError: " + contains)


def call(tool, args, reply=None):
    with patch.object(byads.requests, "post", return_value=reply or resp(ok_reply({"id": "1"}))) as p:
        out = byads.call_builder(tool, args, "TOKEN_A_SECRET", "act_111")
    return out, p


def internal(tool, args, tenant=A):
    r = c.post("/internal/tools/call", headers={"X-Hub-Secret": SECRET, "X-Tenant-Id": tenant.id},
               json={"name": "meta_build", "arguments": {"external_id": "act_111", "tool": tool, "arguments": args}})
    assert r.status_code == 200, r.text
    return r.json()["result"]


def writes(on):
    if on:
        os.environ["ENABLE_META_WRITES"] = "1"
    else:
        os.environ.pop("ENABLE_META_WRITES", None)


def test_sends_paused_only_header_key_token_and_forces_account():
    out, p = call("ads_create_campaign", {"name": "n", "objective": "OUTCOME_TRAFFIC", "account_id": "act_111"})
    kw = p.call_args.kwargs
    h = kw["headers"]
    assert h["X-Ads-Write-Mode"] == "paused-only" and h["X-API-Key"] == "BUILDER_KEY_SECRET_999"
    assert h["X-Meta-Token"] == "TOKEN_A_SECRET"
    sent = kw["json"]["params"]
    assert sent["name"] == "ads_create_campaign" and sent["arguments"]["account_id"] == "act_111"
    assert out == {"data": {"id": "1"}}


def test_account_is_filled_in_and_foreign_account_refused():
    _, p = call("ads_create_campaign", {"name": "n", "objective": "OUTCOME_TRAFFIC"})
    assert p.call_args.kwargs["json"]["params"]["arguments"]["account_id"] == "act_111"
    with patch.object(byads.requests, "post") as p2:
        raises(lambda: byads.call_builder("ads_create_campaign", {"account_id": "act_222"}, "t", "act_111"), "forbidden")
        assert not p2.called


def test_search_tools_get_no_account_id():
    _, p = call("ads_search_interests", {"query": "yoga"})
    assert "account_id" not in p.call_args.kwargs["json"]["params"]["arguments"]


def test_only_allowlisted_tools():
    for bad in ("ads_update_entity", "ads_activate_entity", "ads_delete_campaign", "ads_update_ad_set",
                "ads_create_budget_schedule", "ads_get_campaigns", "anything"):
        with patch.object(byads.requests, "post") as p:
            raises(lambda: byads.call_builder(bad, {}, "t", "act_111"), "forbidden")
            assert not p.called


def test_active_status_refused_at_any_depth():
    for args in ({"status": "ACTIVE"}, {"nested": {"deep": [{"status": "active"}]}}, {"status": ""}):
        with patch.object(byads.requests, "post") as p:
            raises(lambda: byads.call_builder("ads_create_ad_set", args, "t", "act_111"), "only PAUSED")
            assert not p.called
    call("ads_create_ad_set", {"status": "PAUSED", "name": "x"})          # PAUSED is fine


def test_budget_rules():
    raises(lambda: call("ads_create_campaign", {"lifetime_budget": 5000}), "lifetime")
    raises(lambda: call("ads_create_campaign", {"daily_budget": 100001}), "between 1 and 100000")
    raises(lambda: call("ads_create_campaign", {"daily_budget": 0}), "between 1 and")
    raises(lambda: call("ads_create_campaign", {"daily_budget": "abc"}), "Invalid daily_budget")
    call("ads_create_campaign", {"daily_budget": 100000})
    call("ads_create_campaign", {"daily_budget": "50000"})
    old = os.environ.pop("BYADS_MAX_DAILY_BUDGET_MINOR")
    raises(lambda: call("ads_create_ad_set", {"daily_budget": 10}), "cap is not configured")
    call("ads_create_ad_set", {"name": "no budget given"})                # no budget key -> no cap needed
    os.environ["BYADS_MAX_DAILY_BUDGET_MINOR"] = old


def test_bid_amount_is_capped_like_a_budget():
    import os as _os
    from ads_api import MetaError as _E
    _os.environ["BYADS_MAX_DAILY_BUDGET_MINOR"] = "500000"
    ok = byads.check_arguments("ads_create_ad_set", {"bid_amount": 40000}, "act_111")
    assert ok["bid_amount"] == 40000
    for bad in (0, -5, 500001, "abc"):
        try:
            byads.check_arguments("ads_create_ad_set", {"bid_amount": bad}, "act_111")
        except _E:
            continue
        raise AssertionError(bad)


def test_server_errors_are_mapped_and_scrubbed():
    err = sse({"result": {"isError": True, "content": [{"type": "text", "text": "bad TOKEN_A_SECRET BUILDER_KEY_SECRET_999"}]}})
    try:
        call("ads_create_campaign", {}, resp(err))
        raise AssertionError("no error")
    except MetaError as e:
        assert "TOKEN_A_SECRET" not in str(e) and "BUILDER_KEY" not in str(e) and "***" in str(e)
    raises(lambda: call("ads_create_campaign", {}, resp("", 401)), "BYADS_API_KEY")
    raises(lambda: call("ads_create_campaign", {}, resp("", 500)), "HTTP 500")
    raises(lambda: call("ads_create_campaign", {}, resp("garbage")), "unreadable")
    with patch.object(byads.requests, "post", side_effect=requests.ConnectionError("boom TOKEN_A_SECRET")):
        try:
            byads.call_builder("ads_create_campaign", {}, "TOKEN_A_SECRET", "act_111")
            raise AssertionError("no error")
        except MetaError as e:
            assert "unreachable" in str(e) and "TOKEN_A_SECRET" not in str(e)


def test_plain_json_answer_is_parsed_too():
    plain = json.dumps({"result": {"content": [{"type": "text", "text": "not json"}]}})
    out, _ = call("ads_create_campaign", {}, resp(plain))
    assert out == {"data": "not json"}


def test_not_configured():
    u = os.environ.pop("BYADS_URL")
    raises(lambda: byads.call_builder("ads_create_campaign", {}, "t", "act_111"), "not configured")
    os.environ["BYADS_URL"] = u


def test_hub_tool_off_by_default_and_never_public():
    writes(False)
    with patch.object(byads.requests, "post") as p:
        out = internal("ads_create_campaign", {})
        assert "not enabled" in out["error"] and not p.called
    assert store.audit[-1]["tool"] == "meta_build" and store.audit[-1]["result"] == "denied"
    names = {t.name for t in hosted_app.mcp._tool_manager.list_tools()}
    assert "meta_build" not in names


def test_hub_tool_ok_foreign_denied_and_audited():
    writes(True)
    with patch.object(byads.requests, "post", return_value=resp(ok_reply({"id": "42"}))) as p:
        out = internal("ads_create_campaign", {"name": "n", "objective": "OUTCOME_TRAFFIC"})
        assert out["ok"] is True and out["data"] == {"id": "42"} and p.called
        assert store.audit[-1]["result"] == "ok"
    with patch.object(byads.requests, "post") as p:
        out = internal("ads_create_campaign", {}, tenant=B)               # B has no act_111
        assert "do not have access" in out["error"] and not p.called
        out = internal("ads_update_entity", {})
        assert "forbidden" in out["error"] and store.audit[-1]["result"] == "denied" and not p.called
    writes(False)


def test_no_secrets_in_audit():
    blob = json.dumps(store.audit)
    assert "TOKEN_A_SECRET" not in blob and "BUILDER_KEY_SECRET_999" not in blob and SECRET not in blob


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
