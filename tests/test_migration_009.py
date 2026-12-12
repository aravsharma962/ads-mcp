"""Static checks on supabase/migrations/009_profile_roles.sql. Run: python tests/test_migration_009.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "009_profile_roles.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"


def table_body():
    m = re.search(r"create table if not exists business_profiles \((.*?)\); alter table", flat)
    assert m, "business_profiles table missing or not idempotent"
    return m.group(1)


def test_columns():
    b = table_body()
    assert "id uuid primary key default gen_random_uuid()" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "client_id uuid not null references clients(id) on delete cascade" in b
    assert "version int not null check (version >= 1)" in b
    assert "objective text not null" in b
    assert "kpi_target jsonb not null default '{}'::jsonb" in b
    assert "currency text not null" in b
    assert "offers jsonb not null default '[]'::jsonb" in b
    assert "created_at timestamptz not null default now()" in b
    assert "unique (client_id, version)" in b
    for c in ("monthly_budget numeric", "margin_pct numeric", "capacity_per_month int", "exclusions text", "tone text",
              "assets_notes text", "attribution_notes text", "approval_owner uuid", "created_by uuid"):
        assert c in b, c
    assert "margin_pct >= 0 and margin_pct <= 100" in b
    assert "monthly_budget >= 0" in b


def test_rls_and_policy():
    assert re.search(r"alter table business_profiles enable row level security", flat)
    pols = re.findall(r"create policy \w+ on business_profiles [^;]*", flat)
    assert len(pols) == 1
    p = pols[0]
    assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
    name = re.search(r"create policy (\w+)", p).group(1)
    assert re.search(rf"drop policy if exists {name} on business_profiles", flat)
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_grants_append_only():
    assert re.search(r"revoke insert, update, delete on business_profiles from authenticated", flat)
    assert re.search(r"grant select on business_profiles to authenticated", flat)
    assert re.search(r"grant select, insert on business_profiles to service_role", flat)
    assert not re.search(r"grant [^;]*(update|delete)[^;]* on business_profiles to service_role", flat)


def test_guard_trigger():
    m = re.search(r"create or replace function business_profiles_guard\(\).*?language plpgsql", flat)
    assert m, "guard function missing"
    fn = m.group(0)
    assert "returns trigger" in fn
    assert "tg_op = 'delete'" in fn
    assert "pg_trigger_depth() > 1" in fn, "parent cascades must stay possible"
    assert fn.count("raise exception") == 2
    assert re.search(r"drop trigger if exists \w+ on business_profiles", flat)
    assert re.search(r"create trigger \w+ before update or delete on business_profiles for each row execute function business_profiles_guard\(\)", flat)


def test_role_constraint_widened_idempotently():
    m = re.search(r"do \$\$ (.*?) end \$\$;", flat)
    assert m, "do block missing"
    blk = m.group(1)
    assert "pg_constraint" in blk and "conrelid = 'public.memberships'::regclass" in blk and "contype = 'c'" in blk
    assert "ilike '%role%'" in blk
    assert "drop constraint %i" in blk
    assert re.search(r"add constraint memberships_role_check check \(role in \('owner','manager','analyst','creative_editor','member'\)\)", blk)
    # drop happens before add, in the same block
    assert blk.index("drop constraint") < blk.index("add constraint")


WRITE_POLICIES = [("targets", "targets_insert", "insert", 1), ("targets", "targets_update", "update", 2),
                  ("lead_marks", "lead_marks_insert", "insert", 1), ("lead_marks", "lead_marks_update", "update", 2)]
WRITER = r"role in \('owner','manager','member'\)"


def test_owner_policies_untouched():
    assert "role = 'owner'" not in sql_nc, "this migration must not rewrite owner-only policies"
    assert not re.search(r"drop policy if exists \w+ on (public\.)?(clients|decisions|memberships)", flat)
    # the only policies dropped on targets / lead_marks are the four write policies below, never the select ones
    dropped = set(re.findall(r"drop policy if exists (\w+) on (?:public\.)?(?:targets|lead_marks)", flat))
    assert dropped == {p for _, p, _, _ in WRITE_POLICIES}, dropped
    assert not re.search(r"create policy \w+ on (public\.)?(targets|lead_marks) for select", flat)


def test_write_policies_exclude_read_only_roles():
    for table, pol, cmd, n in WRITE_POLICIES:
        d = re.search(rf"drop policy if exists {pol} on {table};", flat)
        c = re.search(rf"create policy {pol} on {table} for {cmd} to authenticated [^;]*;", flat)
        assert d and c, pol
        assert d.start() < c.start(), f"{pol}: drop must come before create"
        stmt = c.group(0)
        assert len(re.findall(WRITER, stmt)) == n, (pol, stmt)
        assert "user_id = auth.uid()" in stmt and "from clients where tenant_id in" in stmt, pol
        if cmd == "update":
            assert " using " in stmt and " with check " in stmt, pol
        assert "analyst" not in stmt and "creative_editor" not in stmt, pol


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
