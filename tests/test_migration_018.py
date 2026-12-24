"""Static checks on supabase/migrations/018_bulk_ads.sql. Run: python tests/test_migration_018.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "018_bulk_ads.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()) for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from memberships where user_id = auth\.uid\(\)\)"
TABLES = ["bulk_jobs", "bulk_items"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing"
    return s


def test_every_table_belongs_to_a_tenant_and_client():
    for t in TABLES:
        assert "tenant_id uuid not null references tenants(id) on delete cascade" in body(t), t
        assert "client_id uuid not null references clients(id) on delete cascade" in body(t), t
    assert "foreign key (job_id, client_id) references bulk_jobs (id, client_id) on delete cascade" in body("bulk_items")


def test_rls_policies_and_grants():
    for t in TABLES:
        assert f"alter table {t} enable row level security" in flat, t
        pol = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s]
        assert len(pol) == 1 and " for select to authenticated" in pol[0] and re.search(MEMBER, pol[0]), t
        assert f"drop policy if exists {t}_select on {t}" in flat, t
        assert f"revoke insert, update, delete on {t} from anon, authenticated" in flat, t
        assert f"grant select, insert, update, delete on {t} to service_role" in flat, t
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_limits_and_states():
    j, i = body("bulk_jobs"), body("bulk_items")
    assert "ads_total between 0 and 50" in j
    assert "status in ('draft','running','stopped','done','cancelled')" in j
    assert "status in ('pending','working','done','failed','check','cancelled')" in i
    assert "media_kind in ('image','video')" in i and "media_kind text not null default 'image'" in i
    assert "status <> 'done' or meta_id is not null" in i
    assert "unique (job_id, position)" in i


def test_one_request_at_a_time():
    assert "create unique index if not exists bulk_items_one_working_uq on bulk_items (job_id) where status = 'working'" in flat


def test_started_plan_and_finished_steps_are_frozen():
    assert "old.status <> 'draft' and new.plan is distinct from old.plan" in flat
    assert "if old.status = 'done' then raise exception" in flat
    for t in TABLES:
        assert f"drop trigger if exists {t}_guard_trg on {t}" in flat
        assert f"create trigger {t}_guard_trg before update on {t}" in flat     # not delete: removing a client must work


def test_safe_to_run_twice_and_not_destructive():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)
    assert not re.search(r"create table (?!if not exists)", flat)
    assert not re.search(r"create (unique )?index (?!if not exists)", flat)
    assert not re.search(r"create function", flat)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
