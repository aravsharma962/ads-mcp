"""Static checks on supabase/migrations/015_reports.sql. Run: python tests/test_migration_015.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "015_reports.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
MEMBER_READ = ["report_branding", "report_settings", "daily_summaries"]
SERVICE_ONLY = ["report_links", "report_webhooks"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing"
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_every_table_belongs_to_a_tenant():
    for t in MEMBER_READ + SERVICE_ONLY:
        assert re.search(r"tenant_id uuid (not null|primary key) references tenants\(id\) on delete cascade", body(t)), t
    for t in ("report_settings", "report_links", "daily_summaries"):
        assert re.search(r"client_id uuid (not null|primary key) references clients\(id\) on delete cascade", body(t)), t


def test_links_store_only_a_hash():
    b = body("report_links")
    assert "token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$')" in b
    assert not re.search(r"\btoken\b", b), "the token itself must never be a column"
    assert "expires_at timestamptz not null" in b and "revoked_at timestamptz" in b


def test_webhook_secret_is_not_stored():
    b = body("report_webhooks")
    assert "secret" not in b.replace("secret_version", "")
    assert "url like 'https://%'" in b
    assert "enabled boolean not null default false" in b


def test_defaults_are_off_and_one_row_per_day():
    assert "daily_enabled boolean not null default false" in body("report_settings")
    b = body("daily_summaries")
    assert "unique (client_id, day)" in b
    assert "webhook_status text not null default 'off'" in b


def test_logo_types_and_size():
    b = body("report_branding")
    assert "logo_mime in ('image/png','image/jpeg','image/webp')" in b and "svg" not in b
    assert "char_length(logo_base64) <= 280000" in b


def test_rls_policies_and_grants():
    for t in MEMBER_READ + SERVICE_ONLY:
        assert f"alter table {t} enable row level security" in flat, t
        assert f"grant select, insert, update, delete on {t} to service_role" in flat, t
    for t in MEMBER_READ:
        pol = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s + " "]
        assert len(pol) == 1 and " for select to authenticated" in pol[0] and re.search(MEMBER, pol[0]), t
        name = re.search(r"create policy (\w+)", pol[0]).group(1)
        assert f"drop policy if exists {name} on {t}" in flat
        assert f"revoke insert, update, delete on {t} from anon, authenticated" in flat, t
    for t in SERVICE_ONLY:
        assert not [s for s in stmts if s.startswith("create policy") and f" on {t} " in s + " "], t
        assert f"revoke all on {t} from anon, authenticated" in flat, t
        assert f"grant select on {t} to authenticated" not in flat, t
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_link_limit_is_atomic():
    fn = re.search(r"create or replace function report_links_limit\(\).*?\$\$;", flat).group(0)
    assert fn.index("pg_advisory_xact_lock") < fn.index("count(*)")
    assert ">= 10" in fn and "revoked_at is null and expires_at > now()" in fn
    assert "drop trigger if exists report_links_limit_trg on report_links" in flat
    assert "create trigger report_links_limit_trg before insert on report_links" in flat


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
