"""Bridge to a self-hosted byadsco/meta-ads-mcp server (campaign / ad set / ad / audience BUILDING).

Hub is the only caller. Guards live here, not in a prompt:
- tool allowlist (build + research only; no update/delete/activate/rules/budget-schedule tools),
- account_id is forced to the tenant's own account,
- connection is always `X-Ads-Write-Mode: paused-only` (byadsco then refuses anything that starts delivery),
- status other than PAUSED is refused here too, lifetime_budget is refused, daily_budget and bid_amount must be <= cap.
Env: BYADS_URL (https://<host>/mcp), BYADS_API_KEY, BYADS_MAX_DAILY_BUDGET_MINOR (cap, Meta minor units).
"""
import json
import os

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
}
TIMEOUT = 60


def is_configured() -> bool:
    return bool(os.environ.get("BYADS_URL") and os.environ.get("BYADS_API_KEY"))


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
                amount = float(value)
            except (TypeError, ValueError):
                raise MetaError(f"Invalid {lk}") from None
            if amount <= 0 or amount > cap:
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
