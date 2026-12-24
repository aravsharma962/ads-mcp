"""Static checks on supabase/migrations/014_lead_quality.sql. Run: python tests/test_migration_014.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "014_lead_quality.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()) for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
TABLES = ["quality_settings", "meta_feedback_settings", "meta_feedback_queue"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing"
    return s


def test_every_statement_can_run_twice():
    for s in stmts:
        if s.startswith("create table"):
            assert s.startswith("create table if not exists"), s
        if s.startswith("create index"):
            assert s.startswith("create index if not exists"), s
        if s.startswith("create function"):
            raise AssertionError(s)
        if s.startswith("create policy"):
            name, table = re.match(r"create policy (\w+) on (\w+)", s).groups()
            assert f"drop policy if exists {name} on {table};" in flat
    assert "add column if not exists meta_lead_id" in flat


def test_lead_id_is_strict_and_lives_in_one_place():
    assert "meta_lead_id ~ '^[1-9][0-9]{14,16}$'" in flat
    for t in TABLES:
        assert "lead_id" not in body(t), t


def test_off_by_default_and_cannot_be_on_half_configured():
    b = body("meta_feedback_settings")
    assert "enabled boolean not null default false" in b
    assert "check (not enabled or (dataset_id is not null and external_id is not null and confirmed_at is not null))" in b
    assert "client_id uuid primary key references clients(id) on delete cascade" in b


def test_queue_is_unique_per_event_and_holds_no_personal_data_or_secrets():
    b = body("meta_feedback_queue")
    assert "unique (client_id, event_name, dedup_key)" in b
    assert "status in ('waiting','sending','sent','skipped','failed','cancelled')" in b
    assert "attempts integer not null default 0" in b
    for bad in ("phone", "email", "token", "secret", "payload"):
        assert bad not in b, bad


def test_rls_policies_and_grants():
    for t in TABLES:
        assert "tenant_id uuid not null references tenants(id) on delete cascade" in body(t)
        assert f"alter table {t} enable row level security" in flat
        pol = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s]
        assert len(pol) == 1 and " for select to authenticated " in pol[0] and re.search(MEMBER, pol[0]), pol
        assert f"revoke insert, update, delete on {t} from authenticated" in flat
        assert f"grant select on {t} to authenticated" in flat
        assert f"grant select, insert, update, delete on {t} to service_role" in flat
    assert not re.search(r"grant [^;]* to (anon|public)\b", flat)


def test_counter_function_is_service_role_only():
    assert "revoke all on function bump_meta_feedback(uuid, text) from public, anon, authenticated" in flat
    assert re.findall(r"grant execute on function \w+\([^)]*\) to (\w+)", flat) == ["service_role"]
    assert "security definer" not in flat and "set search_path = public, pg_temp" in flat


def test_additive_only():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from|drop function|drop trigger)\b", flat)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
