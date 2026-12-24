"""Meta Conversions API for CRM: tells Meta which stage one of its own instant form leads reached.

Only the Meta lead id identifies the person. Phone, email and name are never sent, hashed or not: this module has no
parameter for them. One event per request, so one bad event can never sink the others.
Spec: https://developers.facebook.com/documentation/ads-commerce/conversions-api/conversion-leads-integration/payload-specification

Errors start with a fixed word the web app reads (forbidden, Invalid, permission, busy, notsent, rejected, unknown).
Meta's own error text is never passed on, because it can repeat the lead id.
"""
import json
import os
import re
import time

import requests

from ads_api import MetaError, _meta_get_all

EVENT_NAMES = {"lead", "qualified", "appointment", "sale"}
LEAD_EVENT_SOURCE = "ENTYLO"
MAX_AGE_SECONDS = 7 * 86400
FUTURE_SKEW_SECONDS = 60
TIMEOUT = 10
LEAD_ID_RE = re.compile(r"[1-9][0-9]{14,16}")
DATASET_RE = re.compile(r"[0-9]{5,30}")
EVENT_ID_RE = re.compile(r"[0-9a-f]{64}")
BUSY_CODES = {1, 2, 4, 17, 32, 613}
UNKNOWN = "unknown: Meta did not confirm the event."


def build_event(event_name: str, event_time: int, lead_id: str, event_id: str, now: float | None = None) -> dict:
    """The exact event Meta gets. Raises MetaError('Invalid ...') before anything leaves the hub."""
    now = time.time() if now is None else now
    if event_name not in EVENT_NAMES:
        raise MetaError(f"Invalid event name. Choose one of: {sorted(EVENT_NAMES)}")
    if type(event_time) is not int or event_time > now + FUTURE_SKEW_SECONDS:
        raise MetaError("Invalid event time.")
    if event_time < now - MAX_AGE_SECONDS:
        raise MetaError("Invalid event time: older than 7 days.")
    if not isinstance(lead_id, str) or not LEAD_ID_RE.fullmatch(lead_id):
        raise MetaError("Invalid Meta lead id (15 to 17 digits).")
    if not isinstance(event_id, str) or not EVENT_ID_RE.fullmatch(event_id):
        raise MetaError("Invalid event id.")
    return {
        "event_name": event_name,
        "event_time": event_time,
        "event_id": event_id,
        "action_source": "system_generated",
        "user_data": {"lead_id": int(lead_id)},
        "custom_data": {"event_source": "crm", "lead_event_source": LEAD_EVENT_SOURCE},
    }


def _version() -> str:
    return os.environ.get("META_API_VERSION", "v27.0")


def check_dataset_id(dataset_id: str) -> None:
    if not isinstance(dataset_id, str) or not DATASET_RE.fullmatch(dataset_id):
        raise MetaError("Invalid dataset id (numbers only).")


def _check_dataset(dataset_id: str, token: str, account: str) -> None:
    """The dataset must be one of this ad account's own, so results can never land in someone else's."""
    check_dataset_id(dataset_id)
    try:
        rows = _meta_get_all(f"https://graph.facebook.com/{_version()}/{account}/adspixels", token,
                             {"fields": "id", "limit": 100})
    except (MetaError, ValueError):
        raise MetaError("notsent: could not check the dataset with Meta.") from None
    if dataset_id not in {str(r.get("id")) for r in rows}:
        raise MetaError("forbidden: this dataset is not connected to the ad account.")


def send_event(dataset_id: str, event: dict, token: str, account: str) -> dict:
    _check_dataset(dataset_id, token, account)
    try:
        resp = requests.post(f"https://graph.facebook.com/{_version()}/{dataset_id}/events",
                             headers={"Authorization": f"Bearer {token}"},
                             data={"data": json.dumps([event])}, timeout=TIMEOUT)
    except requests.RequestException:
        raise MetaError(UNKNOWN) from None        # it may have reached Meta
    if resp.status_code == 429:
        raise MetaError("busy: Meta asked us to slow down.")
    if resp.status_code >= 500:
        raise MetaError(UNKNOWN)
    try:
        body = resp.json()
    except ValueError:
        raise MetaError(UNKNOWN) from None
    if not isinstance(body, dict):
        raise MetaError(UNKNOWN)
    if resp.status_code != 200:
        err = body.get("error")
        err = err if isinstance(err, dict) else {}
        code = err.get("code") if type(err.get("code")) is int else 0
        if code in BUSY_CODES or 80000 <= code <= 80014 or err.get("is_transient") is True:
            raise MetaError("busy: Meta asked us to slow down.")
        if code in (10, 190) or 200 <= code <= 299:
            raise MetaError("permission: the connected token cannot send events to this dataset.")
        raise MetaError(f"rejected: Meta did not accept this event (code {code}).")
    received = body.get("events_received")
    if received == 0:
        raise MetaError("rejected: Meta did not accept this event (none received).")
    if received != 1:
        raise MetaError(UNKNOWN)
    return {"events_received": 1}
