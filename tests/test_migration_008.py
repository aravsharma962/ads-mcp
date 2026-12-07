"""Static checks on supabase/migrations/008_decisions.sql. Run: python tests/test_migration_008.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "008_decisions.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
STATUSES = ["pending", "approved", "executing", "executed", "rejected", "expired", "failed", "blocked"]


def table_body():
    s = next((s for s in stmts if s.startswith("create table") and " decisions" in s), None)
    assert s, "decisions table missing"
    assert s.startswith("create table if not exists decisions"), s
    return re.search(r"decisions\s*\((.*)\)$", s).group(1)


def test_columns():
    b = table_body()
    assert "id uuid primary key default gen_random_uuid()" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "client_id uuid not null references clients(id) on delete cascade" in b
    assert re.search(r"created_by uuid(,|$)", b)
    assert "created_at timestamptz not null default now()" in b
    assert "kind text not null check (kind in ('pause','scale'))" in b
    assert "ad_id text not null" in b
    assert "payload jsonb not null" in b
    assert "payload_hash text not null" in b
    assert "expires_at timestamptz not null" in b
    assert "idempotency_key text not null" in b
    assert "policy_version text not null" in b
    for c in ("approved_by uuid", "approved_at timestamptz", "rejected_by uuid", "rejected_at timestamptz",
              "reject_reason text", "executed_at timestamptz", "result jsonb", "error text", "confidence text", "ad_name text"):
        assert re.search(rf"{c}(,|$)", b), c
    m = re.search(r"status text not null default 'pending' check \(status in \(([^)]*)\)\)", b)
    assert m
    assert sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == sorted(STATUSES)
    assert "unique (client_id, idempotency_key)" in b


def test_indexes():
    j = " ".join(stmts)
    assert re.search(r"create index if not exists \w+ on (public\.)?decisions \(client_id, created_at desc\)", j)
    assert re.search(
        r"create unique index if not exists \w+ on (public\.)?decisions \(client_id, ad_id, kind\) where status in \('pending','approved','executing'\)", j)


def test_rls_and_policy():
    assert re.search(r"alter table (public\.)?decisions enable row level security", flat)
    pols = [s for s in stmts if s.startswith("create policy")]
    assert len(pols) == 1
    p = pols[0]
    assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
    name = re.search(r"create policy (\w+)", p).group(1)
    assert re.search(rf"drop policy if exists {name} on (public\.)?decisions", flat)
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_grants():
    assert re.search(r"revoke insert, update, delete on (public\.)?decisions from authenticated", flat)
    assert re.search(r"grant select on (public\.)?decisions to authenticated", flat)
    assert re.search(r"grant select, insert, update, delete on (public\.)?decisions to service_role", flat)


def test_guard_trigger():
    m = re.search(r"create or replace function decisions_guard\(\).*?language plpgsql", flat)
    assert m, "guard function missing"
    fn = m.group(0)
    assert "returns trigger" in fn
    assert "tg_op = 'delete'" in fn and "raise exception" in fn
    for st in ("executed", "rejected", "expired", "failed", "blocked"):
        assert f"'{st}'" in fn, st
    assert "old.status in" in fn
    for col in ("payload", "payload_hash", "kind", "ad_id", "client_id", "tenant_id"):
        assert re.search(rf"new\.{col} is distinct from old\.{col}", fn), col
    assert re.search(r"drop trigger if exists \w+ on (public\.)?decisions", flat)
    assert re.search(r"create trigger \w+ before update or delete on (public\.)?decisions for each row execute function decisions_guard\(\)", flat)


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
