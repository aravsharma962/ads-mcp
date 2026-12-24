"""Static checks on supabase/migrations/017_demo_reduce.sql. Run: python tests/test_migration_017.py"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sql = (ROOT / "supabase" / "migrations" / "017_demo_reduce.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)


def fn(name):
    m = re.search(rf"create or replace function {name}\(.*?(?=create or replace function|drop trigger|revoke all on function|$)", flat)
    assert m, name
    return m.group(0)


def trigger(name, when, table, func):
    assert f"drop trigger if exists {name} on {table};" in flat, name
    assert f"create trigger {name} before {when} on {table} for each row execute function {func}();" in flat, name


def test_demo_flag_is_additive_unique_and_fixed():
    assert "alter table clients add column if not exists is_demo boolean not null default false" in flat
    assert "create unique index if not exists clients_one_demo_uq on clients (tenant_id) where is_demo" in flat
    assert "new.is_demo is distinct from old.is_demo" in fn("clients_demo_guard")
    trigger("clients_demo_guard_trg", "update", "clients", "clients_demo_guard")
    assert "c.is_demo" in fn("client_accounts_demo_guard") and "raise exception" in fn("client_accounts_demo_guard")
    trigger("client_accounts_demo_guard_trg", "insert or update", "client_accounts", "client_accounts_demo_guard")


def test_reduce_is_allowed_in_both_tables():
    assert "add constraint decisions_kind_check check (kind in ('pause','scale','reduce'))" in flat
    assert "add constraint action_log_action_check check (action in ('pause','scale','resume','reduce'))" in flat


def test_decisions_guard_keeps_every_rule_of_008():
    old = re.sub(r"\s+", " ", re.sub(r"--[^\n]*", "", (ROOT / "supabase/migrations/008_decisions.sql").read_text(encoding="utf-8").lower()))
    body = lambda t: re.search(r"create or replace function decisions_guard\(\).*?language plpgsql;", t).group(0)
    extra = "if pg_trigger_depth() > 1 and current_setting('app.remove_demo_client', true) = 'on' then return old; end if; "
    assert extra in body(flat)
    assert body(flat).replace(extra, "") == body(old)          # the one exception is the only difference


def test_remove_function_only_removes_demos_and_is_service_role_only():
    f = fn("remove_demo_client")
    assert "delete from public.clients where id = p_client and tenant_id = p_tenant and is_demo;" in f
    assert "security definer" in f and "set search_path = public, pg_temp" in f
    assert "revoke all on function remove_demo_client(uuid, uuid) from public, anon, authenticated" in flat
    assert "grant execute on function remove_demo_client(uuid, uuid) to service_role" in flat
    assert len(re.findall(r"delete from", flat)) == 1
    assert not re.search(r"\b(drop table|drop column|truncate)\b", flat)


def test_last_owner_locks_before_it_counts():
    f = fn("memberships_last_owner_guard")
    assert f.index("for no key update") < f.index("not exists (select 1 from public.memberships")
    trigger("memberships_last_owner_guard_trg", "update or delete", "memberships", "memberships_last_owner_guard")


def test_stuck_experiment_competitor_and_creative_guards():
    assert "new.executing_at := now()" in fn("decisions_executing_stamp")
    trigger("decisions_executing_stamp_trg", "update", "decisions", "decisions_executing_stamp")
    f = fn("experiments_running_guard")
    for c in ("guardrails", "treatment", "baseline", "attribution_window_days", "min_sample", "duration_days", "stopping_rules"):
        assert f"new.{c} is distinct from old.{c}" in f, c
    assert f.index("pg_advisory_xact_lock") < f.index("e.scope_ids && new.scope_ids")
    trigger("experiments_running_guard_trg", "update", "experiments", "experiments_running_guard")
    f = fn("competitor_daily_cap")
    cap = re.search(r"ANALYSES_PER_DAY = (\d+)", (ROOT / "web/src/lib/competitors/store.ts").read_text(encoding="utf-8")).group(1)
    assert f">= {cap} then" in f, "the limit in SQL and in the app must be the same"
    assert f.index("pg_advisory_xact_lock") < f.index("count(*)")
    trigger("competitor_daily_cap_trg", "insert", "competitor_observations", "competitor_daily_cap")
    trigger("creative_assets_status_guard_trg", "update", "creative_assets", "creative_assets_status_guard")


def test_heartbeats_are_not_readable_by_members():
    assert "create table if not exists cron_heartbeats" in flat
    assert "alter table cron_heartbeats enable row level security" in flat
    assert "revoke all on cron_heartbeats from anon, authenticated" in flat
    assert "create policy" not in flat


for name, f in list(globals().items()):
    if name.startswith("test_"):
        f()
        print("OK ", name)
print("\nALL TESTS PASSED")
