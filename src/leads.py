"""Reads leads from Meta instant forms. Read only: nothing here changes anything in Meta.

Used only through the internal API (never public /mcp) and only while ENABLE_LEAD_SYNC=1.
A page is read only after Meta lists it among the pages this ad account may promote, and a form only after Meta says it
belongs to that page, so nobody can read another page's leads by guessing an id. Forms and leads need a Page access token:
it is asked for with the stored token, used for this one call and never returned, stored or logged.

Leads are people's personal data. They are returned to the caller and nowhere else. Meta's own error text can repeat an
answer, so it is never passed on: errors start with a fixed word the web app reads
(forbidden, Invalid, permission, busy, notfound, failed) followed by one plain sentence.
"""
import json
import os
import re
import time

import requests

from ads_api import MetaError

ID_RE = re.compile(r"[0-9]{5,30}")
CURSOR_RE = re.compile(r"[A-Za-z0-9_=-]{1,2048}")
BUSY_CODES = {1, 2, 4, 17, 32, 341, 613}
MAX_LEADS = 100
MAX_LIST_PAGES = 5                  # 500 pages or forms at most
TOTAL_SECONDS = 16                  # the web app stops waiting after 20
REQUEST_SECONDS = 8
LEAD_FIELDS = "id,created_time,ad_id,ad_name,adset_id,campaign_id,platform,is_organic,field_data,custom_disclaimer_responses"

EXPIRED = "permission: Meta no longer accepts the saved access token. Connect the ad account again with a new token."
NO_FORMS = ("permission: Meta did not allow reading this Page's lead forms. The access token needs pages_show_list, "
            "pages_read_engagement and pages_manage_ads, from a person or system user who manages the Page.")
NO_LEADS = ("permission: Meta did not allow reading the leads. The access token needs leads_retrieval, and its owner needs "
            "leads access for this Page in Meta Business settings.")
NO_PAGES = "permission: Meta did not allow reading the Pages of this ad account. The access token needs pages_show_list and ads_management."
NO_PAGE_TOKEN = ("permission: The person or system user behind the access token does not manage this Page. "
                 "Give them access to the Page in Meta Business settings, then connect the ad account again.")
WRONG_PAGE = "forbidden: this Page cannot be used by the connected ad account."
WRONG_FORM = "forbidden: this form does not belong to the chosen Page."
BUSY = "busy: Meta is not taking requests right now. Try again in a few minutes."
FAILED = "failed: Meta did not answer properly. Try again in a few minutes."
NOT_FOUND = "notfound: Meta could not find this. It may have been deleted, or the access token cannot see it."


class _Clock:
    """One time budget for all requests of a call."""

    def __init__(self):
        self.end = time.monotonic() + TOTAL_SECONDS

    def left(self) -> float:
        s = min(REQUEST_SECONDS, self.end - time.monotonic())
        if s <= 0.5:
            raise MetaError(FAILED)
        return s


def _get(path: str, token: str, params: dict, clock: _Clock, denied: str) -> dict:
    version = os.environ.get("META_API_VERSION", "v27.0")
    try:
        resp = requests.get(f"https://graph.facebook.com/{version}/{path}", headers={"Authorization": f"Bearer {token}"},
                            params=params, timeout=clock.left())
    except requests.RequestException:
        raise MetaError(FAILED) from None
    try:
        body = resp.json()
    except ValueError:
        body = None
    if resp.status_code == 200 and isinstance(body, dict):
        return body
    err = body.get("error") if isinstance(body, dict) else None
    err = err if isinstance(err, dict) else {}
    code = err.get("code") if type(err.get("code")) is int else 0
    if resp.status_code == 429 or code in BUSY_CODES or 80000 <= code <= 80014 or err.get("is_transient") is True:
        raise MetaError(BUSY)
    if code in (102, 190):
        raise MetaError(EXPIRED)
    if code in (3, 10) or 200 <= code <= 299:
        raise MetaError(denied)
    if code in (100, 803):
        raise MetaError(NOT_FOUND)
    raise MetaError(FAILED)


def _rows(body: dict) -> list[dict]:
    data = body.get("data")
    return [r for r in data if isinstance(r, dict)] if isinstance(data, list) else []


def _next(body: dict) -> str | None:
    """Only the cursor is used: Meta's ready-made next address can carry the token."""
    paging = body.get("paging")
    if not isinstance(paging, dict) or not paging.get("next"):
        return None
    cursors = paging.get("cursors")
    after = cursors.get("after") if isinstance(cursors, dict) else None
    if not isinstance(after, str) or not CURSOR_RE.fullmatch(after):
        raise MetaError(FAILED)             # there is more, but we cannot get to it: better an error than missing leads
    return after


def _all(path: str, token: str, params: dict, clock: _Clock, denied: str) -> list[dict]:
    out: list[dict] = []
    after = None
    for _ in range(MAX_LIST_PAGES):
        body = _get(path, token, {**params, **({"after": after} if after else {})}, clock, denied)
        out += _rows(body)
        after = _next(body)
        if not after:
            break
    return out


def _text(value, limit: int) -> str:
    return re.sub(r"[\x00-\x1f\x7f\u2028\u2029]+", " ", value).strip()[:limit] if isinstance(value, str) else ""


def _digits(value) -> str | None:
    s = str(value) if isinstance(value, (str, int)) and not isinstance(value, bool) else ""
    return s if s.isascii() and s.isdigit() and len(s) <= 30 else None


def check_id(value, what: str) -> str:
    if not isinstance(value, str) or not ID_RE.fullmatch(value):
        raise MetaError(f"Invalid {what} id (numbers only).")
    return value


def _pages(token: str, account: str, clock: _Clock) -> list[dict]:
    rows = _all(f"{account}/promote_pages", token, {"fields": "id,name", "limit": 100}, clock, NO_PAGES)
    return [{"id": i, "name": _text(r.get("name"), 200) or f"Page {i}"} for r in rows if (i := _digits(r.get("id")))]


def _page_token(page_id: str, token: str, account: str, clock: _Clock) -> str:
    if page_id not in {p["id"] for p in _pages(token, account, clock)}:
        raise MetaError(WRONG_PAGE)
    got = _get(page_id, token, {"fields": "access_token"}, clock, NO_PAGE_TOKEN).get("access_token")
    if not isinstance(got, str) or not got:
        raise MetaError(NO_PAGE_TOKEN)
    return got


def list_pages(token: str, account: str) -> list[dict]:
    return _pages(token, account, _Clock())


def list_forms(page_id: str, token: str, account: str) -> list[dict]:
    clock = _Clock()
    check_id(page_id, "page")
    page_token = _page_token(page_id, token, account, clock)
    rows = _all(f"{page_id}/leadgen_forms", page_token, {"fields": "id,name,status,leads_count,created_time", "limit": 100}, clock, NO_FORMS)
    out = []
    for r in rows:
        i = _digits(r.get("id"))
        if not i:
            continue
        n = r.get("leads_count")
        out.append({"id": i, "name": _text(r.get("name"), 200) or f"Form {i}", "status": _text(r.get("status"), 20),
                    "leads": n if type(n) is int and n >= 0 else None})
    return out


def _lead(r: dict) -> dict | None:
    lead_id, created = _digits(r.get("id")), r.get("created_time")
    if not lead_id or not isinstance(created, str):
        return None
    answers = []
    for f in (r.get("field_data") or [])[:40] if isinstance(r.get("field_data"), list) else []:
        if isinstance(f, dict) and _text(f.get("name"), 200):
            values = f.get("values") if isinstance(f.get("values"), list) else []
            answers.append({"name": _text(f["name"], 200), "values": [_text(str(v), 500) for v in values[:10] if v is not None]})
    ticks = []
    for d in (r.get("custom_disclaimer_responses") or [])[:10] if isinstance(r.get("custom_disclaimer_responses"), list) else []:
        if isinstance(d, dict) and _text(d.get("checkbox_key"), 200):
            ticks.append({"name": _text(d["checkbox_key"], 200), "ticked": d.get("is_checked") in (True, "1", "true")})
    return {"id": lead_id, "created_time": created[:40], "ad_id": _digits(r.get("ad_id")), "ad_name": _text(r.get("ad_name"), 200) or None,
            "adset_id": _digits(r.get("adset_id")), "campaign_id": _digits(r.get("campaign_id")), "answers": answers, "ticks": ticks}


def read_leads(page_id: str, form_id: str, since: int, after: str | None, limit: int, token: str, account: str,
               now: float | None = None) -> dict:
    """One page of a form's leads created at or after `since` (Unix seconds): {"leads": [...], "next": cursor or None}."""
    now = time.time() if now is None else now
    check_id(page_id, "page")
    check_id(form_id, "form")
    if type(since) is not int or not 0 < since <= now + 60:
        raise MetaError("Invalid start time.")
    if type(limit) is not int or not 1 <= limit <= MAX_LEADS:
        raise MetaError(f"Invalid limit (1 to {MAX_LEADS}).")
    if after is not None and (not isinstance(after, str) or not CURSOR_RE.fullmatch(after)):
        raise MetaError("Invalid cursor.")
    clock = _Clock()
    page_token = _page_token(page_id, token, account, clock)
    form = _get(form_id, page_token, {"fields": "id,page_id"}, clock, NO_FORMS)
    if _digits(form.get("page_id")) != page_id:
        raise MetaError(WRONG_FORM)
    params = {"fields": LEAD_FIELDS, "limit": limit,
              "filtering": json.dumps([{"field": "time_created", "operator": "GREATER_THAN", "value": since - 1}])}
    if after:
        params["after"] = after
    body = _get(f"{form_id}/leads", page_token, params, clock, NO_LEADS)
    return {"leads": [x for r in _rows(body)[:limit] if (x := _lead(r))], "next": _next(body)}
