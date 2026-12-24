"""Lead results to Meta (Conversions API for CRM). Run: python tests/test_capi.py"""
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
for k in ("ENABLE_META_WRITES", "ENABLE_META_CAPI"):
    os.environ.pop(k, None)

import requests  # noqa: E402
from starlette.testclient import TestClient  # noqa: E402
import capi  # noqa: E402
import hosted_app  # noqa: E402
from ads_api import MetaError  # noqa: E402
from store import get_store  # noqa: E402

store = get_store()
A = store.create_tenant("A"); B = store.create_tenant("B")
store.add_connection(A.id, "meta", "act_111", "TOKEN_A_SECRET")
store.add_connection(B.id, "meta", "act_222", "TOKEN_B_SECRET")
c = TestClient(hosted_app.app)
LEAD = "12345678901234567"          # 17 digits: larger than JavaScript can hold exactly
EID = "ab" * 32
NOW = int(time.time())


def args(**o):
    return {"external_id": "act_111", "dataset_id": "55555", "event_name": "qualified", "event_time": NOW - 60,
            "lead_id": LEAD, "event_id": EID, **o}


def resp(body, status=200):
    m = MagicMock(status_code=status, text="x")
    m.json.return_value = body
    return m


class Meta:
    def __init__(self, post=None, pixels=("55555",), get_status=200):
        self.post_result, self.pixels, self.get_status = post or resp({"events_received": 1, "messages": [], "fbtrace_id": "f"}), pixels, get_status
        self.gets, self.posts = [], []

    def get(self, url, headers=None, params=None, timeout=None):
        self.gets.append((url, headers))
        return resp({"data": [{"id": p} for p in self.pixels]} if self.get_status == 200 else {"error": {"message": "TOKEN_A_SECRET"}}, self.get_status)

    def post(self, url, headers=None, data=None, timeout=None):
        self.posts.append((url, headers, data))
        if isinstance(self.post_result, Exception):
            raise self.post_result
        return self.post_result

    def __enter__(self):
        self.p = [patch("requests.get", side_effect=self.get), patch("requests.post", side_effect=self.post)]
        [p.start() for p in self.p]
        return self

    def __exit__(self, *a):
        [p.stop() for p in self.p]


def switches(writes, capi_on):
    for k, on in (("ENABLE_META_WRITES", writes), ("ENABLE_META_CAPI", capi_on)):
        os.environ[k] = on if isinstance(on, str) else "1" if on else "0"


def call(a, tenant=A):
    r = c.post("/internal/tools/call", headers={"X-Hub-Secret": SECRET, "X-Tenant-Id": tenant.id},
               json={"name": "meta_send_crm_event", "arguments": a})
    assert r.status_code == 200, r.text
    return r.json()["result"]


def test_needs_both_switches():
    for w, k in ((False, False), (True, False), (False, True), (True, "true"), ("true", True)):
        switches(w, k)
        with Meta() as m:
            assert "not enabled" in call(args())["error"]
        assert m.gets == [] and m.posts == []
        assert store.audit[-1]["result"] == "denied"


def test_exact_payload_and_nothing_else():
    switches(True, True)
    with Meta() as m:
        assert call(args()) == {"ok": True, "events_received": 1}
    url, headers, data = m.posts[0]
    assert url.endswith("/55555/events") and url.startswith("https://graph.facebook.com/")
    assert headers == {"Authorization": "Bearer TOKEN_A_SECRET"} and set(data) == {"data"}
    assert json.loads(data["data"]) == [{
        "event_name": "qualified", "event_time": NOW - 60, "event_id": EID, "action_source": "system_generated",
        "user_data": {"lead_id": int(LEAD)}, "custom_data": {"event_source": "crm", "lead_event_source": "ENTYLO"}}]
    assert LEAD in data["data"]
    assert m.gets[0][0].endswith("/act_111/adspixels")


def test_personal_data_has_no_way_in():
    tool = next(t for t in hosted_app.write_mcp._tool_manager.list_tools() if t.name == "meta_send_crm_event")
    assert set(tool.parameters["properties"]) == {"external_id", "dataset_id", "event_name", "event_time", "lead_id", "event_id"}
    switches(True, True)
    with Meta() as m:
        call(args(email="a@b.com", phone="9876543210"))
    assert "a@b.com" not in str(m.posts) and "9876543210" not in str(m.posts)


def test_bad_input_is_refused_before_any_request():
    switches(True, True)
    bad = [{"event_name": "refund"}, {"event_time": NOW - 8 * 86400}, {"event_time": NOW + 3600}, {"event_id": "x"},
           {"dataset_id": "5/../me"}, {"dataset_id": "12"}] + [
        {"lead_id": v} for v in ("9876543210", "12345678901234", "123456789012345678", "a@b.com", "", LEAD + "\n",
                                 "0" * 16, "१" * 16)]
    for o in bad:
        with Meta() as m:
            out = call(args(**o))
        assert out["error"].startswith("Invalid"), (o, out)
        assert m.gets == [] and m.posts == [], o
        assert store.audit[-1]["result"] == "denied"
    assert "9876543210" not in json.dumps(store.audit) and "a@b.com" not in json.dumps(store.audit)


def test_dataset_must_belong_to_the_account():
    switches(True, True)
    with Meta(pixels=("99999",)) as m:
        assert call(args())["error"].startswith("forbidden")
    assert m.posts == []
    with Meta(get_status=500) as m:
        assert call(args())["error"].startswith("notsent")
    assert m.posts == []


def test_foreign_tenant_is_denied():
    switches(True, True)
    with Meta() as m:
        assert "do not have access" in call(args(), tenant=B)["error"]
    assert m.gets == [] and m.posts == []


def test_failures_are_classified_and_scrubbed():
    switches(True, True)
    err = lambda code, status=400, **o: resp({"error": {"code": code, "message": f"bad {LEAD} TOKEN_A_SECRET", **o}}, status)
    cases = [(requests.Timeout("TOKEN_A_SECRET"), "unknown"), (resp({}, 503), "unknown"), (resp({}), "unknown"), (resp([]), "unknown"),
             (resp({"events_received": 0}), "rejected"), (err(100), "rejected"), (err(200, 403), "permission"),
             (err(190, 401), "permission"), (err(10), "permission"), (err(4), "busy"), (err(80004), "busy"),
             (err(100, is_transient=True), "busy"), (resp({}, 429), "busy")]
    for post, word in cases:
        with Meta(post=post):
            out = call(args())
        assert out["error"].startswith(word + ":"), (word, out)
        assert LEAD not in json.dumps(out) and "TOKEN" not in json.dumps(out)
        assert store.audit[-1]["result"] == "error"


def test_never_public_and_refuses_outside_internal_api():
    from tenancy import reset_current, set_current
    assert "meta_send_crm_event" not in {t.name for t in hosted_app.mcp._tool_manager.list_tools()}
    switches(True, True)
    ctx = set_current(A)
    try:
        with Meta() as m:
            assert "not available" in hosted_app.meta_send_crm_event(**args())["error"]
    finally:
        reset_current(ctx)
    assert m.gets == [] and m.posts == []


def test_audit_never_holds_the_lead_id_or_secrets():
    blob = json.dumps(store.audit)
    assert LEAD not in blob and "TOKEN_A_SECRET" not in blob and SECRET not in blob


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
