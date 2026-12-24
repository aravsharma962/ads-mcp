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


CREATE_TOOLS = ("ads_create_campaign", "ads_create_ad_set", "ads_create_ad", "ads_create_ad_creative", "ads_upload_ad_image",
                "ads_create_custom_audience", "ads_create_lookalike_audience", "ads_create_lead_form",
                "ads_upload_ad_video", "ads_get_video_details")
LOOKUPS = ("ads_search_interests", "ads_search_behaviors", "ads_search_demographics", "ads_search_geo_locations",
           "ads_estimate_audience_size")


def test_writes_off_lets_only_lookups_through():
    for off in (None, "0", "true"):
        writes(False)
        if off:
            os.environ["ENABLE_META_WRITES"] = off
        for tool in LOOKUPS:
            with patch.object(byads.requests, "post", return_value=resp(ok_reply([{"key": "1"}]))) as p:
                assert internal(tool, {"query": "Gurugram"})["ok"] is True, tool
                assert p.call_args.kwargs["headers"]["X-Ads-Write-Mode"] == "paused-only"
        blocked = [t for t in byads.ALLOWED_TOOLS if t not in LOOKUPS] + ["ads_update_entity", "ads_get_leads", "", "ads_search_interests "]
        assert set(CREATE_TOOLS) <= set(blocked)
        for tool in blocked:
            with patch.object(byads.requests, "post") as p:
                assert "not enabled" in internal(tool, {"page_id": "1000000000001"})["error"], tool
                assert not p.called
    writes(False)


def test_read_only_list_is_exact_and_has_no_writer():
    assert byads.READ_ONLY_TOOLS == set(LOOKUPS) and byads.READ_ONLY_TOOLS <= set(byads.ALLOWED_TOOLS)
    assert not any(w in t for t in byads.READ_ONLY_TOOLS for w in ("create", "update", "delete", "upload", "lead"))
    assert not byads.is_read_only(None) and not byads.is_read_only(["ads_search_interests"])


def test_lookups_still_need_the_tenants_own_account():
    writes(False)
    with patch.object(byads.requests, "post") as p:
        assert "do not have access" in internal("ads_search_geo_locations", {"query": "Delhi"}, tenant=B)["error"]
        assert not p.called
    from tenancy import Tenant, reset_current, set_current
    ctx = set_current(Tenant(A.id, "A", "x", "web"))                      # not through the internal API
    try:
        with patch.object(byads.requests, "post") as p:
            assert "not available" in hosted_app.meta_build("act_111", "ads_search_geo_locations", {"query": "Delhi"})["error"]
            assert not p.called
    finally:
        reset_current(ctx)


FORM = {"page_id": "1000000000001", "name": "Site visit", "questions": [{"type": "PHONE"}], "privacy_policy_url": "https://x.in/p",
        "is_optimized_for_quality": True,
        "thank_you_page": {"title": "Thank you", "body": "We will call", "button_type": "VIEW_WEBSITE", "website_url": "https://x.in"}}


def test_lead_form_tools_take_only_known_arguments():
    _, p = call("ads_create_lead_form", FORM)
    assert p.call_args.kwargs["json"]["params"]["arguments"] == FORM         # no account_id added
    call("ads_get_lead_forms", {"page_id": "1000000000001", "limit": 50, "fields": ["id", "name"]})
    for bad in ({**FORM, "context_card": {"cover_image_url": "https://x"}}, {**FORM, "tracking_parameters": {}},
                {**FORM, "account_id": "act_111"}, {**FORM, "thank_you_page": {**FORM["thank_you_page"], "gated_file_url": "https://x"}},
                {**FORM, "thank_you_page": "x"}):
        raises(lambda: call("ads_create_lead_form", bad), "forbidden")
    for page in ("", "abc", "12", "me", "1000000000001/leads"):
        raises(lambda: call("ads_create_lead_form", {**FORM, "page_id": page}), "Invalid page_id")
        raises(lambda: call("ads_get_lead_forms", {"page_id": page}), "Invalid page_id")


def test_amounts_that_are_not_real_numbers_cannot_pass_the_cap():
    for key in ("daily_budget", "bid_amount"):
        for bad in ("nan", float("nan"), True, "inf", float("inf")):
            raises(lambda: byads.check_arguments("ads_create_campaign", {"name": "x", key: bad}, "act_111"), key)


IDS = "11111111-1111-4111-8111-111111111111/ca000000-0000-4000-8000-000000000001/aaaaaaaa-0000-4000-8000-000000000001"
FILE = f"https://proj.supabase.co/storage/v1/object/sign/creative-videos/{IDS}?token=LINK_SECRET_TOKEN"
COVER = FILE.replace("creative-videos", "creative-images")
UPLOAD = {"file_url": FILE, "name": "Walk through", "wait_ready": False}
VIDEO_AD = {"name": "Ad", "page_id": "1000000000001", "video_id": "700000000001", "image_url": COVER, "message": "m", "headline": "h",
            "destination": {"type": "whatsapp"}, "call_to_action_type": "WHATSAPP_MESSAGE"}


def test_video_upload_takes_only_our_own_file_and_the_own_account():
    os.environ["SUPABASE_URL"] = "https://proj.supabase.co"
    _, p = call("ads_upload_ad_video", UPLOAD)
    assert p.call_args.kwargs["json"]["params"]["arguments"] == {**UPLOAD, "account_id": "act_111"}
    assert p.call_args.kwargs["headers"]["X-Ads-Write-Mode"] == "paused-only"
    for bad in ({**UPLOAD, "source_instagram_media_id": "17900000000000000"}, {**UPLOAD, "title": "x"}, {**UPLOAD, "description": "x"},
                {**UPLOAD, "wait_ready": True}, {"file_url": FILE}, {**UPLOAD, "account_id": "act_222"}):
        raises(lambda: call("ads_upload_ad_video", bad), "forbidden")
    for url in (None, "", 5, "http" + FILE[5:], FILE.replace("proj.supabase.co", "evil.example"), FILE.replace("proj.supabase.co", "proj.supabase.co.evil.example"),
                FILE.replace("https://", "https://proj.supabase.co@evil.example/"), FILE.replace("https://", "https://u:p@"), FILE.replace("supabase.co/", "supabase.co:8443/"),
                FILE.replace("creative-videos", "creative-images"), FILE.replace("/sign/", "/public/"), FILE.replace("creative-videos/", "creative-videos/../other/"),
                FILE + "\nx", "https://proj.supabase.co/storage/v1/object/sign/creative-videos/"):
        raises(lambda: call("ads_upload_ad_video", {**UPLOAD, "file_url": url}), "own library")
    os.environ.pop("SUPABASE_URL")
    raises(lambda: call("ads_upload_ad_video", UPLOAD), "own library")          # no storage set up: nothing passes


def test_video_status_reads_the_state_and_nothing_else():
    _, p = call("ads_get_video_details", {"video_id": "700000000001"})
    assert p.call_args.kwargs["json"]["params"]["arguments"] == {"video_id": "700000000001", "fields": ["id", "status"]}
    for fields in (["id", "source"], ["id", "status", "from{id}"], ["status,source"], [], None, "id,status"):
        raises(lambda: call("ads_get_video_details", {"video_id": "700000000001", "fields": fields}), "only the processing state")
    raises(lambda: call("ads_get_video_details", {"video_id": "700000000001", "account_id": "act_111"}), "only the processing state")
    for bad in (None, "", "act_111", "1_2", "abc", 700000000001, "700000000001/thumbnails"):
        raises(lambda: call("ads_get_video_details", {"video_id": bad}), "Invalid video_id")


def test_video_creative_has_its_own_argument_list():
    os.environ["SUPABASE_URL"] = "https://proj.supabase.co"
    _, p = call("ads_create_ad_creative", VIDEO_AD)
    assert p.call_args.kwargs["json"]["params"]["arguments"] == {**VIDEO_AD, "account_id": "act_111"}
    call("ads_create_ad_creative", {k: v for k, v in VIDEO_AD.items() if k != "image_url"})      # Meta picks the cover
    for bad in ({"cards": []}, {"object_story_id": "1_2"}, {"advantage_creative": {}}, {"dynamic_creative": {}}, {"source_instagram_media_id": "1"}):
        raises(lambda: call("ads_create_ad_creative", {**VIDEO_AD, **bad}), "forbidden")
    raises(lambda: call("ads_create_ad_creative", {**VIDEO_AD, "image_url": "https://cdn.example.com/a.jpg"}), "own library")
    raises(lambda: call("ads_create_ad_creative", {**VIDEO_AD, "video_id": "x"}), "Invalid video_id")
    call("ads_create_ad_creative", {"name": "Ad", "image_url": "https://cdn.example.com/a.jpg"})  # picture ads as before
    os.environ.pop("SUPABASE_URL")


def test_other_video_tools_stay_out():
    for bad in ("ads_get_ad_videos", "ads_get_video_frames", "ads_upload_ad_videos", "ads_delete_ad_video", "ads_get_creative_details"):
        raises(lambda: byads.call_builder(bad, {}, "t", "act_111"), "forbidden")


def test_audit_keeps_no_working_file_link():
    os.environ["SUPABASE_URL"] = "https://proj.supabase.co"; writes(True)
    with patch.object(byads.requests, "post", return_value=resp(ok_reply({"id": "42"}))) as p:
        assert internal("ads_upload_ad_video", UPLOAD)["ok"] is True
        assert "LINK_SECRET_TOKEN" in p.call_args.kwargs["json"]["params"]["arguments"]["file_url"]
        assert internal("ads_create_ad_creative", VIDEO_AD)["ok"] is True
    writes(False); os.environ.pop("SUPABASE_URL")
    assert "LINK_SECRET_TOKEN" not in json.dumps(store.audit) and "creative-videos" in json.dumps(store.audit)


def test_people_and_form_changes_stay_out():
    for bad in ("ads_get_leads", "ads_get_ad_leads", "ads_update_lead_form", "ads_create_test_lead", "ads_get_lead_form_details"):
        raises(lambda: byads.call_builder(bad, {}, "t", "act_111"), "forbidden")


def test_no_secrets_in_audit():
    blob = json.dumps(store.audit)
    assert "TOKEN_A_SECRET" not in blob and "BUILDER_KEY_SECRET_999" not in blob and SECRET not in blob


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
