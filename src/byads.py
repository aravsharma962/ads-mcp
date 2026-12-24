"""Bridge to a self-hosted byadsco/meta-ads-mcp server (campaign / ad set / ad / audience BUILDING).

Hub is the only caller. Guards live here, not in a prompt:
- tool allowlist (build + research only; no update/delete/activate/rules/budget-schedule tools, and no tool that
  reads people's leads),
- account_id is forced to the tenant's own account,
- connection is always `X-Ads-Write-Mode: paused-only` (byadsco then refuses anything that starts delivery),
- status other than PAUSED is refused here too, lifetime_budget is refused, daily_budget and bid_amount must be <= cap.
Env: BYADS_URL (https://<host>/mcp), BYADS_API_KEY, BYADS_MAX_DAILY_BUDGET_MINOR (cap, Meta minor units).
"""
import json
import os
import re
from urllib.parse import urlsplit

import requests

from ads_api import MetaError

# tool -> does it take account_id?
ALLOWED_TOOLS = {
    "ads_create_campaign": True,
    "ads_create_ad_set": True,
    "ads_create_ad": True,
    "ads_create_ad_creative": True,
    "ads_upload_ad_image": True,
    "ads_create_custom_audience": True,
    "ads_create_lookalike_audience": True,
    "ads_estimate_audience_size": True,
    "ads_get_targeting_description": True,
    "ads_search_interests": False,
    "ads_search_behaviors": False,
    "ads_search_demographics": False,
    "ads_search_geo_locations": False,
    "ads_get_lead_forms": False,
    "ads_create_lead_form": False,
    "ads_upload_ad_video": True,
    "ads_get_video_details": False,
}
# Look-ups that change nothing in Meta. ONLY these may run while ENABLE_META_WRITES is off (see hosted_app.meta_build).
READ_ONLY_TOOLS = frozenset({
    "ads_search_interests", "ads_search_behaviors", "ads_search_demographics", "ads_search_geo_locations",
    "ads_estimate_audience_size",
})
# Lead form tools take a page_id, so they get exactly the arguments the app uses and nothing else.
# This keeps out the builder's file/cover image downloads and SMS or tracking options.
LEAD_FORM_ARGS = {
    "ads_get_lead_forms": {"page_id", "limit", "fields"},
    "ads_create_lead_form": {"page_id", "name", "questions", "privacy_policy_url", "is_optimized_for_quality", "thank_you_page"},
}
THANK_YOU_KEYS = {"title", "body", "button_type", "button_text", "website_url"}
# Videos. The file must come from this platform's own private storage, the builder must not wait for Meta (its wait is
# longer than our time limit), and of a video only the processing state may be read: the id alone does not say whose it
# is, so title, file address and owner never come back.
VIDEO_UPLOAD_ARGS = {"account_id", "file_url", "name", "wait_ready"}
VIDEO_STATUS_FIELDS = ["id", "status"]
VIDEO_CREATIVE_ARGS = {"account_id", "name", "page_id", "video_id", "image_url", "message", "headline", "description",
                       "link_url", "call_to_action_type", "destination"}
TIMEOUT = 60


def is_configured() -> bool:
    return bool(os.environ.get("BYADS_URL") and os.environ.get("BYADS_API_KEY"))


def is_read_only(tool) -> bool:
    return isinstance(tool, str) and tool in READ_ONLY_TOOLS


def _check_lead_form(tool: str, args: dict) -> None:
    if set(args) - LEAD_FORM_ARGS[tool]:
        raise MetaError("forbidden: this lead form option is not allowed through the builder")
    if not re.fullmatch(r"[0-9]{5,30}", str(args.get("page_id", ""))):
        raise MetaError("Invalid page_id")
    ending = args.get("thank_you_page")
    if ending is not None and (not isinstance(ending, dict) or set(ending) - THANK_YOU_KEYS):
        raise MetaError("forbidden: this lead form option is not allowed through the builder")


def _own_file(url, bucket: str) -> bool:
    """True for a signed https link to one of our own buckets on this project's Supabase host."""
    host = urlsplit(os.environ.get("SUPABASE_URL", "")).hostname
    if not host or not isinstance(url, str) or len(url) > 3000 or re.search(r"[\s\\\x00-\x1f]", url):
        return False
    try:
        u = urlsplit(url)
        plain = u.scheme == "https" and u.hostname == host and u.port in (None, 443) and u.username is None and u.password is None
    except ValueError:
        return False
    return plain and bool(re.fullmatch(rf"/storage/v1/object/sign/{bucket}/[0-9a-f-]+/[0-9a-f-]+/[0-9a-f-]+", u.path))


def _check_video(tool: str, args: dict) -> None:
    if tool == "ads_upload_ad_video":
        if set(args) - VIDEO_UPLOAD_ARGS or args.get("wait_ready") is not False:
            raise MetaError("forbidden: this video option is not allowed through the builder")
        if not _own_file(args.get("file_url"), "creative-videos"):
            raise MetaError("forbidden: only videos from this platform's own library can be sent")
        return
    if not isinstance(args.get("video_id"), str) or not re.fullmatch(r"[0-9]{5,30}", args["video_id"]):
        raise MetaError("Invalid video_id")
    if tool == "ads_get_video_details":
        if set(args) - {"video_id", "fields"} or args.get("fields", VIDEO_STATUS_FIELDS) != VIDEO_STATUS_FIELDS:
            raise MetaError("forbidden: only the processing state of a video can be read")
        args["fields"] = list(VIDEO_STATUS_FIELDS)
        return
    if set(args) - VIDEO_CREATIVE_ARGS:
        raise MetaError("forbidden: this video ad option is not allowed through the builder")
    if "image_url" in args and not _own_file(args["image_url"], "creative-images"):
        raise MetaError("forbidden: the cover picture must come from this platform's own library")


def for_audit(value):
    """A copy for the audit log. Links to our files open them for a day, so the part that opens them is left out."""
    if isinstance(value, dict):
        return {k: v.split("?")[0] if k in ("file_url", "image_url") and isinstance(v, str) else for_audit(v) for k, v in value.items()}
    return [for_audit(v) for v in value] if isinstance(value, list) else value


def _walk(value):
    """Every (key, value) pair at any depth, so a nested status/budget cannot slip through."""
    if isinstance(value, dict):
        for k, v in value.items():
            yield k, v
            yield from _walk(v)
    elif isinstance(value, list):
        for v in value:
            yield from _walk(v)


def check_arguments(tool: str, arguments: dict, account: str) -> dict:
    """Return a safe copy of the arguments or raise MetaError('forbidden: ...')."""
    if tool not in ALLOWED_TOOLS:
        raise MetaError("forbidden: this tool is not allowed through the builder")
    if not isinstance(arguments, dict):
        raise MetaError("Invalid arguments (object required)")
    args = dict(arguments)
    if ALLOWED_TOOLS[tool]:
        given = args.get("account_id")
        if given not in (None, "") and str(given).replace("act_", "") != account.replace("act_", ""):
            raise MetaError("forbidden: account_id does not match the selected account")
        args["account_id"] = account
    if tool in LEAD_FORM_ARGS:
        _check_lead_form(tool, args)
    if tool in ("ads_upload_ad_video", "ads_get_video_details") or (tool == "ads_create_ad_creative" and "video_id" in args):
        _check_video(tool, args)
    cap = None
    for key, value in _walk(args):
        lk = str(key).lower()
        if lk == "status" and str(value).upper() != "PAUSED":
            raise MetaError("forbidden: only PAUSED is allowed; activate in the approval flow")
        if lk == "lifetime_budget" and value not in (None, "", 0):
            raise MetaError("forbidden: lifetime budgets are not allowed through the builder")
        if lk in ("daily_budget", "bid_amount") and value not in (None, ""):
            if cap is None:
                try:
                    cap = int(os.environ.get("BYADS_MAX_DAILY_BUDGET_MINOR", "0"))
                except ValueError:
                    cap = 0
            if cap <= 0:
                raise MetaError("forbidden: budget cap is not configured")
            try:
                amount = float("nan") if isinstance(value, bool) else float(value)
            except (TypeError, ValueError):
                raise MetaError(f"Invalid {lk}") from None
            if not 0 < amount <= cap:              # also refuses "nan", which is never above or below anything
                raise MetaError(f"forbidden: {lk} must be between 1 and {cap} (minor units)")
    return args


def _parse(text: str) -> dict:
    """Server answers JSON or one SSE frame ('event: message' / 'data: {...}')."""
    body = text.strip()
    if not body.startswith("{"):
        lines = [ln[5:].strip() for ln in body.splitlines() if ln.startswith("data:")]
        body = lines[-1] if lines else ""
    try:
        return json.loads(body)
    except ValueError:
        raise MetaError("Builder returned an unreadable answer") from None


def call_builder(tool: str, arguments: dict, token: str, account: str) -> dict:
    url, key = os.environ.get("BYADS_URL", ""), os.environ.get("BYADS_API_KEY", "")
    if not url or not key:
        raise MetaError("Builder is not configured on this platform.")
    args = check_arguments(tool, arguments, account)
    payload = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
        "X-API-Key": key,
        "X-Meta-Token": token,
        "X-Ads-Write-Mode": "paused-only",
    }
    try:
        r = requests.post(url, json=payload, headers=headers, timeout=TIMEOUT)
    except requests.RequestException:
        raise MetaError("Builder is unreachable. It may be waking up; try again in a minute.") from None
    if r.status_code in (401, 403):
        raise MetaError("Builder rejected the platform key (check BYADS_API_KEY).")
    if r.status_code >= 400:
        raise MetaError(f"Builder error (HTTP {r.status_code}).")
    data = _parse(r.text)
    if "error" in data:
        raise MetaError(_clean(str(data["error"].get("message", "Builder error")), token, key))
    result = data.get("result") or {}
    texts = [c.get("text", "") for c in result.get("content", []) if isinstance(c, dict)]
    text = "\n".join(texts)
    if result.get("isError"):
        raise MetaError(_clean(text or "Builder refused the request", token, key))
    try:
        return {"data": json.loads(text)}
    except ValueError:
        return {"data": text}


def _clean(msg: str, *secrets: str) -> str:
    for s in secrets:
        if s:
            msg = msg.replace(s, "***")
    return msg[:400]
