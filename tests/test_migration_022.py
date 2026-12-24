"""Static checks on supabase/migrations/022_google_ads.sql. Run: python tests/test_migration_022.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "022_google_ads.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
stmts = [re.sub(r"\s+", " ", s.strip()) for s in sql_nc.split(";") if s.strip()]
TABLES = ["google_connections", "google_oauth_states"]


def test_safe_to_run_twice_and_additive():
    for s in stmts:
        if s.startswith("create "):
            assert " if not exists " in s, s
        if " add column " in s:
            assert "add column if not exists" in s and "not null" not in s, s
        if " add constraint " in s:
            name = re.search(r"add constraint (\w+)", s).group(1)
            assert any(f"drop constraint if exists {name}" in x for x in stmts[:stmts.index(s)]), s
        assert not s.startswith(("drop table", "delete", "truncate", "update")) and "drop column" not in s, s


def test_tables_belong_to_a_tenant():
    for t in TABLES:
        s = next(s for s in stmts if s.startswith(f"create table if not exists {t} "))
        assert re.search(r"tenant_id uuid (primary key|not null) references tenants\(id\) on delete cascade", s), s


def test_members_can_never_read_them():
    for t in TABLES:
        assert f"alter table {t} enable row level security" in stmts
        assert f"revoke all on {t} from anon, authenticated" in stmts
        assert f"grant select, insert, update, delete on {t} to service_role" in stmts
    assert not any(s.startswith("create policy") for s in stmts)
    assert not re.search(r"grant [^;]* to (anon|authenticated|public)", sql_nc)


def test_only_google_rows_are_checked():
    s = next(s for s in stmts if "add constraint client_accounts_google_check" in s)
    assert "platform <> 'google' or" in s and "^[0-9]{10}$" in s


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
