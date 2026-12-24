"""Yes/no status of the hub's optional parts, for the web app's setup page. Never returns a URL, key or error text."""
import os
from urllib.parse import urlsplit, urlunsplit

import requests

import byads


def builder_reachable() -> bool:
    """GET /health on the builder's own host. No key is sent."""
    if not byads.is_configured():
        return False
    u = urlsplit(os.environ["BYADS_URL"])
    try:
        r = requests.get(urlunsplit((u.scheme, u.netloc, "/health", "", "")), timeout=8, allow_redirects=False)
    except requests.RequestException:
        return False
    return r.status_code == 200


def budget_cap_set() -> bool:
    try:
        return int(os.environ.get("BYADS_MAX_DAILY_BUDGET_MINOR", "0")) > 0
    except ValueError:
        return False


def platform_status() -> dict:
    return {
        "writes_enabled": os.environ.get("ENABLE_META_WRITES") == "1",
        "builder_configured": byads.is_configured(),
        "builder_reachable": builder_reachable(),
        "budget_cap_set": budget_cap_set(),
    }
