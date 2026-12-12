"""Static checks on supabase/migrations/013_revenue_plans.sql. Run: python tests/test_migration_013.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "013_revenue_plans.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
TABLES = ["conversion_events", "revenue_settings", "tenant_subscriptions"]


def body(table):
    s = next((s for s in stmts if s.startswith("create table") and f" {table} " in s + " "), None)
    assert s, f"{table} missing"
    assert s.startswith(f"create table if not exists {table}"), s
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_conversion_events_columns():
    b = body("conversion_events")
    assert "id uuid primary key default gen_random_uuid()" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "client_id uuid not null references clients(id) on delete cascade" in b
    assert "source text not null default 'entylo'" in b
    assert re.search(r"dedup_key text not null check \(char_length\(dedup_key\) between 1 and 200\)", b)
    assert re.search(r"event_name text not null check \(event_name in \('lead','qualified','appointment','sale'\)\)", b)
    assert "event_time timestamptz not null" in b
    assert "revenue numeric check (revenue is null or revenue >= 0)" in b
    assert re.search(r"currency text check \(currency is null or char_length\(currency\) = 3\)", b)
    assert "received_at timestamptz not null default now()" in b
    # The same key may be reused by a different event type (a lead and its later sale), but never twice for the same type.
    assert "unique (client_id, event_name, dedup_key)" in b
    assert "unique (client_id, dedup_key)" not in b
    for c in ("lead_ref", "campaign_id", "adset_id", "ad_id"):
        assert re.search(rf"{c} text check \({c} is null or char_length\({c}\) <= \d+\)", b), c
    # No personal data columns at all.
    for bad in ("name text", "email", "phone", "notes", "diagnosis", "treatment", "medical"):
        assert bad not in b.replace("event_name text", "").replace("campaign_id", ""), bad


def test_other_tables():
    b = body("revenue_settings")
    assert "client_id uuid primary key references clients(id) on delete cascade" in b
    assert "enabled boolean not null default false" in b
    assert re.search(r"secret_version integer not null default 1 check \(secret_version >= 1\)", b)
    assert "secret " not in b.replace("secret_version", "")   # nothing secret is stored
    b = body("tenant_subscriptions")
    assert "tenant_id uuid primary key references tenants(id) on delete cascade" in b
    assert "plan text not null default 'starter' check (plan in ('starter','growth','agency','agency_pro'))" in b
    assert "status text not null default 'trial' check (status in ('trial','active','past_due','cancelled'))" in b


def test_indexes():
    j = " ".join(stmts)
    assert re.search(r"create index if not exists \w+ on (public\.)?conversion_events \(client_id, event_time desc\)", j)
    assert re.search(r"create index if not exists \w+ on (public\.)?conversion_events \(client_id, ad_id\)", j)


def test_rls_policies_and_grants():
    for t in TABLES:
        assert re.search(rf"alter table (public\.)?{t} enable row level security", flat), t
        pol = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s + " "]
        assert len(pol) == 1, t
        p = pol[0]
        assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
        name = re.search(r"create policy (\w+)", p).group(1)
        assert re.search(rf"drop policy if exists {name} on (public\.)?{t}", flat)
        assert re.search(rf"revoke insert, update, delete on (public\.)?{t} from authenticated", flat), t
        assert re.search(rf"grant select on (public\.)?{t} to authenticated", flat), t
        assert re.search(rf"grant select, insert, update, delete on (public\.)?{t} to service_role", flat), t
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_append_only_guard():
    m = re.search(r"create or replace function conversion_events_guard\(\).*?language plpgsql", flat)
    assert m, "guard missing"
    fn = m.group(0)
    assert "returns trigger" in fn
    assert "tg_op = 'delete'" in fn and "pg_trigger_depth() > 1" in fn and "return old" in fn
    # the only other way past the delete refusal is the erase function's transaction-local switch
    assert "current_setting('app.erase_conversion_event', true) = 'on'" in fn
    assert fn.count("return old") == 2
    assert fn.count("raise exception") == 2
    assert fn.index("return old") < fn.index("raise exception")
    assert re.search(r"drop trigger if exists \w+ on (public\.)?conversion_events", flat)
    assert re.search(r"create trigger \w+ before update or delete on (public\.)?conversion_events for each row execute function conversion_events_guard\(\)", flat)


def test_erase_function_is_service_role_only():
    """Consent withdrawal: the one sanctioned way to delete an event, callable only by the web app's service role."""
    m = re.search(r"create or replace function erase_conversion_event\(p_client uuid, p_event_name text, p_dedup_key text\).*?\$\$;", flat)
    assert m, "erase function missing"
    fn = m.group(0)
    assert "returns integer" in fn
    assert "security definer" in fn
    assert re.search(r"set search_path = public, pg_temp", fn), "security definer needs a pinned search_path"
    assert "set_config('app.erase_conversion_event', 'on', true)" in fn      # true = transaction-local
    assert "set_config('app.erase_conversion_event', 'off', true)" in fn
    assert re.search(r"delete from public\.conversion_events where client_id = p_client and event_name = p_event_name and dedup_key = p_dedup_key", fn)
    assert "get diagnostics" in fn and "row_count" in fn
    assert re.search(r"revoke all on function erase_conversion_event\(uuid, text, text\) from public, anon, authenticated", flat)
    assert re.search(r"grant execute on function erase_conversion_event\(uuid, text, text\) to service_role", flat)
    assert not re.search(r"grant execute on function erase_conversion_event\([^)]*\) to (public|anon|authenticated)", flat)


def test_existing_tenants_start_on_the_top_plan():
    """Backfill so switching enforcement on can never lock an existing agency out."""
    assert re.search(r"insert into tenant_subscriptions \(tenant_id, plan, status\) select id, 'agency_pro', 'trial' from tenants on conflict \(tenant_id\) do nothing", flat)


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate)\b", sql_nc)
    # the only delete is inside the erase function (consent withdrawal), never at top level
    for m in re.finditer(r"delete from", flat):
        assert flat.rfind("create or replace function erase_conversion_event", 0, m.start()) != -1, "delete outside the erase function"
        assert "$$;" not in flat[flat.rfind("create or replace function erase_conversion_event", 0, m.start()):m.start()], "delete outside the erase function"


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
