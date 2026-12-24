"""Hosted (HTTP) MCP server, multi-tenant. Vercel par chalta hai.

Flow: Authorization: Bearer <API key> -> tenant pata chalta hai -> tool sirf us tenant ke accounts dekhta hai.
Tenant kabhi tool ke argument se nahi aata.
"""
import json
import os

import anyio
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings

import admin_app
import admin_auth
import internal_api
import contextvars

import byads
import capi
import google_ads
import health
import leads
from ads_api import MetaError, get_meta_campaigns, get_meta_insights, lower_budget, raise_budget, set_object_status
from performance import DENIED, performance_for_client
from store import get_store
from targets import check_campaign
from tenancy import current_tenant, norm_account, reset_current, set_current

# Write tools sirf tab chalte hain jab internal_api.tools_call ise True kare. Default False: public /mcp par kabhi nahi.
writes_allowed: contextvars.ContextVar[bool] = contextvars.ContextVar("writes_allowed", default=False)

# Write tools alag FastMCP instance mein: public /mcp (mcp.streamable_http_app) ko ye dikhte hi nahi.
# Sirf internal_api inhe list/call karta hai.
write_mcp = FastMCP("ads-manager-writes")

# Host check band: hum Host header par nahi, API key par bharosa karte hain.
mcp = FastMCP(
    "ads-manager-hosted",
    stateless_http=True,
    json_response=True,
    transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=False),
)




def _meta_rows(tool: str, external_id: str, date_preset: str):
    """Common raasta: ownership check + audit + Meta call. (rows, None) ya (None, error_dict)."""
    tenant = current_tenant()
    store = get_store()
    account = norm_account(external_id)
    args = {"external_id": account, "date_preset": date_preset}

    token = store.get_token(tenant.id, "meta", account)
    if token is None:
        store.log_audit(tenant.id, tenant.key_label, tool, args, "denied")
        # Wahi message chahe account exist kare ya na kare, taaki doosre tenants ke IDs ka pata na chale.
        return None, {"error": "You do not have access to this account."}
    try:
        rows = get_meta_campaigns(date_preset, token=token, account=account)
    except MetaError as e:
        store.log_audit(tenant.id, tenant.key_label, tool, args, "error")
        return None, {"error": str(e)}
    store.log_audit(tenant.id, tenant.key_label, tool, args, "ok")
    return rows, None


@mcp.tool()
def list_my_accounts() -> list[dict] | dict:
    """Aapke jode hue ad accounts ki list (platform aur account ID). Pehle isse dekho, phir baaki tools chalao."""
    tenant = current_tenant()
    store = get_store()
    accounts = [a for a in store.list_connections(tenant.id) if a["platform"] == "meta"]    # the other tools here are Meta only
    store.log_audit(tenant.id, tenant.key_label, "list_my_accounts", {}, "ok")
    return accounts or {"message": "No ad account is connected yet."}


@mcp.tool()
def meta_campaign_insights(external_id: str, date_preset: str = "last_7d") -> list[dict] | dict:
    """Ek Meta ad account ke campaigns ka performance: spend, impressions, clicks, CTR %, CPC, CPM, ROAS.

    external_id: ad account ID (list_my_accounts se), jaise act_1234567890.
    date_preset: today, yesterday, last_7d, last_14d, last_30d, this_month, last_month.
    Sirf padhta hai, kuch badalta nahi.
    """
    rows, err = _meta_rows("meta_campaign_insights", external_id, date_preset)
    if err:
        return err
    return rows or {"message": "No campaign data found for this period (spend may be 0)."}


@mcp.tool()
def meta_ads_insights(external_id: str, date_from: str, date_to: str, level: str = "campaign") -> dict:
    """Detailed performance of one Meta ad account at campaign, adset or ad level for a date range.

    external_id: ad account ID (from list_my_accounts). date_from/date_to: YYYY-MM-DD.
    level: campaign, adset or ad. Rows contain spend, impressions, link_clicks, landing_page_views,
    add_to_cart, purchases, purchase_value and ctr/cpc/cpm/roas (null when the denominator is 0).
    Read-only: changes nothing.
    """
    tenant = current_tenant()
    store = get_store()
    account = norm_account(external_id)
    args = {"external_id": account, "date_from": date_from, "date_to": date_to, "level": level}
    token = store.get_token(tenant.id, "meta", account)
    if token is None:
        store.log_audit(tenant.id, tenant.key_label, "meta_ads_insights", args, "denied")
        return {"error": "You do not have access to this account."}
    try:
        out = get_meta_insights(date_from, date_to, level, token=token, account=account)
    except MetaError as e:
        store.log_audit(tenant.id, tenant.key_label, "meta_ads_insights", args, "error")
        return {"error": str(e)}
    store.log_audit(tenant.id, tenant.key_label, "meta_ads_insights", args, "ok")
    return out


NOT_AVAILABLE = "Write tools are not available on this connection."
NOT_ENABLED = "Changes in Meta are not enabled on this platform."
CAPI_NOT_ENABLED = "Sending lead results to Meta is not enabled on this platform."
WRITE_LEVELS = {"ad", "adset", "campaign"}


def _write_call(tool: str, args: dict, level: str, external_id: str, fn):
    """Write tools ka common raasta. Gates: internal API (ContextVar) -> ENABLE_META_WRITES=1 -> tenant ka account
    -> input check -> Meta call. Har call audit hota hai. fn(token, account) -> {"before","after"}."""
    tenant = current_tenant()
    store = get_store()

    def done(result: str, out: dict):
        store.log_audit(tenant.id, tenant.key_label, tool, args, result)
        return out

    if not writes_allowed.get():                       # public /mcp par hamesha False
        return done("denied", {"error": NOT_AVAILABLE})
    if os.environ.get("ENABLE_META_WRITES") != "1":
        return done("denied", {"error": NOT_ENABLED})
    if level not in WRITE_LEVELS:
        return done("denied", {"error": f"Invalid level. Choose one of: {sorted(WRITE_LEVELS)}"})
    account = norm_account(external_id)
    token = store.get_token(tenant.id, "meta", account)
    if token is None:
        return done("denied", {"error": "You do not have access to this account."})
    try:
        res = fn(token, account)
    except MetaError as e:
        msg = str(e)
        forbidden = msg.startswith(("forbidden", "Invalid", "unchanged"))
        return done("denied" if forbidden else "error", {"error": msg})
    return done("ok", {"ok": True, "object_id": args["object_id"], "level": level, **res})


@write_mcp.tool()
def meta_set_status(external_id: str, object_id: str, level: str, status: str) -> dict:
    """Pause or resume one Meta ad, ad set or campaign (changes the live account).

    external_id: ad account ID. object_id: the ad/adset/campaign ID. level: ad, adset or campaign.
    status: PAUSED or ACTIVE. Only available through the platform's internal API, never over MCP.
    """
    account = norm_account(external_id)
    args = {"external_id": account, "object_id": object_id, "level": level, "status": status}
    return _write_call("meta_set_status", args, level, external_id,
                       lambda token, acc: set_object_status(object_id, status, token, acc))


@write_mcp.tool()
def meta_raise_budget(external_id: str, object_id: str, level: str, percent: int) -> dict:
    """Raise the daily budget of one Meta ad set or campaign by 1 to 20 percent (changes the live account).

    external_id: ad account ID. object_id: the adset/campaign ID. level: adset or campaign. percent: whole
    number 1..20. Never lowers a budget, never touches lifetime budgets. Internal API only, never over MCP.
    """
    account = norm_account(external_id)
    args = {"external_id": account, "object_id": object_id, "level": level, "percent": percent}
    return _write_call("meta_raise_budget", args, level, external_id,
                       lambda token, acc: raise_budget(object_id, percent, token, acc))


@write_mcp.tool()
def meta_lower_budget(external_id: str, object_id: str, level: str, percent: int) -> dict:
    """Lower the daily budget of one Meta ad set or campaign by 1 to 20 percent (changes the live account).

    external_id: ad account ID. object_id: the adset/campaign ID. level: adset or campaign. percent: whole
    number 1..20. Never raises a budget, never goes below the ad account's minimum, never touches lifetime
    budgets. Internal API only, never over MCP.
    """
    account = norm_account(external_id)
    args = {"external_id": account, "object_id": object_id, "level": level, "percent": percent}
    return _write_call("meta_lower_budget", args, level, external_id,
                       lambda token, acc: lower_budget(object_id, percent, token, acc))


@write_mcp.tool()
def platform_status() -> dict:
    """Which optional parts of this server are switched on (yes/no only, never values). Read-only, internal API only."""
    if not writes_allowed.get():                       # same internal-only marker as the write tools
        return {"error": NOT_AVAILABLE}
    return health.platform_status()


@write_mcp.tool()
def meta_build(external_id: str, tool: str, arguments: dict | None = None) -> dict:
    """Build campaigns, ad sets, ads, creatives and audiences through the builder (always created PAUSED).

    external_id: ad account ID. tool: one of the builder's allowed tools (ads_create_campaign, ads_create_ad_set,
    ads_create_ad, ads_create_ad_creative, ads_upload_ad_image, ads_create_custom_audience,
    ads_create_lookalike_audience, ads_estimate_audience_size, ads_get_targeting_description, ads_search_interests,
    ads_search_behaviors, ads_search_demographics, ads_search_geo_locations, ads_get_lead_forms,
    ads_create_lead_form, ads_upload_ad_video, ads_get_video_details). arguments: that tool's arguments
    (account_id is filled in for you). Never activates anything; daily_budget is capped. Internal API only.
    """
    tenant = current_tenant()
    store = get_store()
    account = norm_account(external_id)
    args = {"external_id": account, "tool": tool, "arguments": byads.for_audit(arguments or {})}

    def done(result: str, out: dict):
        store.log_audit(tenant.id, tenant.key_label, "meta_build", args, result)
        return out

    if not writes_allowed.get():
        return done("denied", {"error": NOT_AVAILABLE})
    # Look-ups (search, audience estimate) change nothing in Meta, so they alone work while writes are off.
    if os.environ.get("ENABLE_META_WRITES") != "1" and not byads.is_read_only(tool):
        return done("denied", {"error": NOT_ENABLED})
    token = store.get_token(tenant.id, "meta", account)
    if token is None:
        return done("denied", {"error": "You do not have access to this account."})
    try:
        res = byads.call_builder(tool, arguments or {}, token, account)
    except MetaError as e:
        msg = str(e)
        return done("denied" if msg.startswith(("forbidden", "Invalid")) else "error", {"error": msg})
    return done("ok", {"ok": True, "tool": tool, **res})


@write_mcp.tool()
def meta_send_crm_event(external_id: str, dataset_id: str, event_name: str, event_time: int,
                        lead_id: str, event_id: str) -> dict:
    """Tell Meta which stage one of its instant form leads reached (Conversions API for CRM).

    external_id: ad account ID. dataset_id: a dataset (pixel) of that account. event_name: lead, qualified,
    appointment or sale. event_time: Unix seconds, at most 7 days old. lead_id: the 15 to 17 digit Meta lead id.
    event_id: a fixed id for this event, so a retry is not counted twice. No phone, email or name is ever sent.
    Needs ENABLE_META_WRITES=1 and ENABLE_META_CAPI=1. Internal API only, never over MCP.
    """
    tenant = current_tenant()
    store = get_store()
    account = norm_account(external_id)
    # Until the input is checked, a field could hold anything (a phone number, say), so none of it is logged.
    args = {"external_id": account}

    def done(result: str, out: dict):
        store.log_audit(tenant.id, tenant.key_label, "meta_send_crm_event", args, result)
        return out

    if not writes_allowed.get():
        return done("denied", {"error": NOT_AVAILABLE})
    if os.environ.get("ENABLE_META_WRITES") != "1":
        return done("denied", {"error": NOT_ENABLED})
    if os.environ.get("ENABLE_META_CAPI") != "1":
        return done("denied", {"error": CAPI_NOT_ENABLED})
    try:
        event = capi.build_event(event_name, event_time, lead_id, event_id)
        capi.check_dataset_id(dataset_id)
    except MetaError as e:
        return done("denied", {"error": str(e)})
    # The lead id identifies a person's form entry, so the audit log never holds it.
    args.update(dataset_id=dataset_id, event_name=event_name, event_time=event_time, event_id=event_id)
    token = store.get_token(tenant.id, "meta", account)
    if token is None:
        return done("denied", {"error": "You do not have access to this account."})
    try:
        res = capi.send_event(dataset_id, event, token, account)
    except MetaError as e:
        msg = str(e)
        return done("denied" if msg.startswith(("forbidden", "Invalid")) else "error", {"error": msg})
    return done("ok", {"ok": True, **res})


google_ads.register(write_mcp, writes_allowed)      # read only, but internal: never on the public /mcp

LEADS_NOT_ENABLED = "Reading leads is not enabled on this platform."


def _lead_read(tool: str, external_id: str, count: str, fn):
    """Common path of the lead tools: internal API only, own switch, own account. The audit row holds a count, never an answer."""
    tenant = current_tenant()
    store = get_store()
    account = norm_account(external_id)
    args = {"external_id": account} if internal_api.ACCOUNT_RE.match(account) else {}

    def done(result: str, out: dict):
        store.log_audit(tenant.id, tenant.key_label, tool, args, result)
        return out

    if not writes_allowed.get():                       # same internal-only marker as the write tools
        return done("denied", {"error": NOT_AVAILABLE})
    if os.environ.get("ENABLE_LEAD_SYNC") != "1":
        return done("denied", {"error": LEADS_NOT_ENABLED})
    token = store.get_token(tenant.id, "meta", account)
    if token is None:
        return done("denied", {"error": "You do not have access to this account."})
    try:
        res = fn(token, account)
    except MetaError as e:
        msg = str(e)
        return done("denied" if msg.startswith(("forbidden", "Invalid")) else "error", {"error": msg})
    args[count] = len(res[count])
    return done("ok", res)


@write_mcp.tool()
def meta_lead_pages(external_id: str) -> dict:
    """Facebook Pages this ad account may use. Read-only. Needs ENABLE_LEAD_SYNC=1. Internal API only, never over MCP."""
    return _lead_read("meta_lead_pages", external_id, "pages", lambda token, acc: {"pages": leads.list_pages(token, acc)})


@write_mcp.tool()
def meta_lead_forms(external_id: str, page_id: str) -> dict:
    """Instant forms of one Page of this ad account (names and counts, no leads). Read-only. Needs ENABLE_LEAD_SYNC=1.
    Internal API only, never over MCP."""
    return _lead_read("meta_lead_forms", external_id, "forms", lambda token, acc: {"forms": leads.list_forms(page_id, token, acc)})


@write_mcp.tool()
def meta_form_leads(external_id: str, page_id: str, form_id: str, since: int, after: str | None = None, limit: int = 100) -> dict:
    """One page of leads of one instant form, created at or after `since` (Unix seconds). Holds personal data: for the
    app's encrypted inbox only. Read-only. Needs ENABLE_LEAD_SYNC=1. Internal API only, never over MCP."""
    return _lead_read("meta_form_leads", external_id, "leads",
                      lambda token, acc: leads.read_leads(page_id, form_id, since, after, limit, token, acc))


@mcp.tool()
def ads_performance(client_id: str, date_from: str, date_to: str, level: str = "ad") -> dict:
    """Meta performance plus website tracking (sessions, add-to-cart, conversions) for one client.

    client_id: the agency's client ID. date_from/date_to: YYYY-MM-DD. level: campaign, adset or ad.
    Rows contain the Meta numbers plus sessions, add_to_cart_sessions, conversion_sessions, tracked_value,
    visit_rate, add_to_cart_rate, conversion_rate (against link clicks) and tracked_roas. Rates are null
    when the denominator is 0. 'unattributed' holds sessions not linked to any ad. Read-only.
    """
    tenant = current_tenant()
    store = get_store()
    args = {"client_id": client_id, "date_from": date_from, "date_to": date_to, "level": level}
    out = performance_for_client(store, tenant.id, client_id, date_from, date_to, level,
                                 lambda account: store.get_token(tenant.id, "meta", account))
    result = "ok"
    if "error" in out:
        result = "denied" if out == DENIED else "error"
    store.log_audit(tenant.id, tenant.key_label, "ads_performance", args, result)
    return out


@mcp.tool()
def meta_check_targets(external_id: str, date_preset: str = "last_7d") -> list[dict] | dict:
    """Ek Meta ad account ke campaigns ko targets (CTR, CPC, CPM, ROAS) se milata hai.

    Har campaign ke liye status: OK, MISS (kaunsa target miss hua) ya NO_DATA.
    Sirf padhta hai, kuch badalta nahi.
    """
    rows, err = _meta_rows("meta_check_targets", external_id, date_preset)
    if err:
        return err
    if not rows:
        return {"message": "No campaign data found for this period (spend may be 0)."}
    return [check_campaign(r) for r in rows]


class TenantAuth:
    """Pure ASGI middleware: har request par API key check, tenant context set."""

    def __init__(self, app):
        self.app = app

    async def _json(self, send, status: int, body: dict):
        data = json.dumps(body).encode()
        await send({"type": "http.response.start", "status": status,
                    "headers": [(b"content-type", b"application/json"),
                                (b"content-length", str(len(data)).encode())]})
        await send({"type": "http.response.body", "body": data})

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":          # lifespan etc.
            return await self.app(scope, receive, send)
        if scope["path"] == "/admin" or scope["path"].startswith("/admin/"):
            if not admin_auth.admin_enabled():                  # band hai to har /admin path 404
                return await self._json(send, 404, {"error": "Not found"})
            return await admin_app.app(scope, receive, send)   # apna password+cookie auth
        if scope["path"] == "/internal" or scope["path"].startswith("/internal/"):
            if not internal_api.service_enabled():              # secret set nahi to 404
                return await self._json(send, 404, {"error": "Not found"})
            return await internal_api.app(scope, receive, send)   # apna secret + tenant header auth
        if scope["path"] == "/health":
            return await self._json(send, 200, {"status": "ok"})

        auth = dict(scope["headers"]).get(b"authorization", b"").decode()
        key = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
        tenant = await anyio.to_thread.run_sync(get_store().resolve_api_key, key) if key else None
        if tenant is None:
            return await self._json(send, 401, {"error": "Invalid or missing API key", "path": scope["path"]})

        ctx = set_current(tenant)
        try:
            await self.app(scope, receive, send)
        finally:
            reset_current(ctx)


app = TenantAuth(mcp.streamable_http_app())
