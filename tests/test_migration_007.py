"""Static checks on supabase/migrations/007_autopilot.sql. Run: python tests/test_migration_007.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "007_autopilot.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
TABLES = ("autopilot_settings", "autopilot_runs")
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"


def body(table):
    s = next((s for s in stmts if s.startswith("create table") and table in s), None)
    assert s, f"{table} missing"
    assert s.startswith("create table if not exists"), s
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_settings_columns():
    b = body("autopilot_settings")
    assert "client_id uuid primary key references clients(id) on delete cascade" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert re.search(r"mode text not null default 'off' check \(mode in \('off','dry_run','live'\)\)", b)
    assert "max_pauses_per_run int not null default 3 check (max_pauses_per_run between 1 and 10)" in b
    assert "max_pauses_per_day int not null default 5 check (max_pauses_per_day between 1 and 20)" in b
    assert "updated_at timestamptz default now()" in b


def test_runs_columns():
    b = body("autopilot_runs")
    assert "id uuid primary key default gen_random_uuid()" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "client_id uuid not null references clients(id) on delete cascade" in b
    assert "created_at timestamptz not null default now()" in b
    assert re.search(r"mode text(,|$)", b)
    assert "ad_id text not null" in b
    assert re.search(r"ad_name text(,|$)", b) and re.search(r"detail text(,|$)", b)
    m = re.search(r"decision text check \(decision in \(([^)]*)\)\)", b)
    assert m
    assert sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == sorted(["would_pause", "paused", "skipped", "error", "cap_reached"])


def test_index():
    assert re.search(r"create index if not exists \w+ on (public\.)?autopilot_runs \(client_id, created_at desc\)", " ".join(stmts))


def test_rls_enabled():
    for t in TABLES:
        assert re.search(rf"alter table (public\.)?{t} enable row level security", flat), t


def test_only_member_select_policies():
    pols = [s for s in stmts if s.startswith("create policy")]
    for t in TABLES:
        mine = [p for p in pols if re.search(rf"\bon (public\.)?{t}\b", p)]
        assert len(mine) == 1, t
        p = mine[0]
        assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
        name = re.search(r"create policy (\w+)", p).group(1)
        assert re.search(rf"drop policy if exists {name} on (public\.)?{t}", flat), name
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_grants():
    for t in TABLES:
        assert re.search(rf"revoke insert, update, delete on (public\.)?{t} from authenticated", flat), t
        assert re.search(rf"grant select on (public\.)?{t} to authenticated", flat), t
        assert re.search(rf"grant select, insert, update, delete on (public\.)?{t} to service_role", flat), t
        assert not re.search(rf"grant[^;]*\b(insert|update|delete|all)\b[^;]*{t}[^;]*authenticated", flat.replace("revoke", "x"))


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
