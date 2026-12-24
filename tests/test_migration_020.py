"""Static checks on supabase/migrations/020_overview_alerts.sql. Run: python tests/test_migration_020.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "020_overview_alerts.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
MEMBER_READ = ["client_snapshots", "alert_rules", "alerts"]
SERVICE_ONLY = ["alert_settings", "alert_deliveries"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing"
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_every_table_belongs_to_a_tenant():
    for t in MEMBER_READ + SERVICE_ONLY:
        assert re.search(r"tenant_id uuid (not null|primary key) references tenants\(id\) on delete cascade", body(t)), t
    for t in MEMBER_READ:
        assert re.search(r"client_id uuid (not null|primary key) references clients\(id\) on delete cascade", body(t)), t


def test_rls_on_and_policies():
    for t in MEMBER_READ + SERVICE_ONLY:
        assert f"alter table {t} enable row level security" in flat, t
    for t in MEMBER_READ:
        p = next(s for s in stmts if s.startswith(f"create policy {t}_select on {t} "))
        assert "for select to authenticated" in p and re.search(MEMBER, p), t
        assert f"drop policy if exists {t}_select on {t}" in flat, t
    assert len(re.findall(r"create policy", flat)) == len(MEMBER_READ), "no other policy, so no member write"


def test_members_never_write_and_secrets_are_hidden():
    for t in MEMBER_READ:
        assert f"revoke insert, update, delete on {t} from anon, authenticated" in flat, t
    for t in SERVICE_ONLY:
        assert f"revoke all on {t} from anon, authenticated" in flat, t
        assert not re.search(rf"grant [^;]* on {t} to authenticated", flat), t
    for t in MEMBER_READ + SERVICE_ONLY:
        assert f"grant select, insert, update, delete on {t} to service_role" in flat, t


def test_link_code_is_stored_as_a_hash_only():
    b = body("alert_settings")
    assert "link_code_hash ~ '^[0-9a-f]{64}$'" in b
    assert not re.search(r"\blink_code\b", b)
    assert not re.search(r"\b(username|first_name|phone|token)\b", b), "only the chat id is stored"


def test_one_alert_per_rule_ad_and_day():
    assert "unique (rule_id, ad_id, day)" in body("alerts")
    assert "ad_id text not null" in body("alerts"), "a null ad would slip past the unique rule"


def test_today_only_for_money_spent_and_pause_only_per_ad():
    b = body("alert_rules")
    assert "check (period <> 'today' or (metric = 'spend' and direction = 'above'))" in b
    assert "check (not suggest_pause or scope = 'ad')" in b


def test_channels_off_and_tries_capped():
    b = body("alert_settings")
    assert "telegram_on boolean not null default false" in b and "webhook_on boolean not null default false" in b
    assert "quiet_from integer not null default 21" in b and "quiet_to integer not null default 8" in b
    assert "attempts between 0 and 3" in body("alert_deliveries")


def test_rule_limit_is_atomic():
    fn = re.search(r"create or replace function alert_rules_limit\(\).*?\$\$;", flat).group(0)
    assert fn.index("pg_advisory_xact_lock") < fn.index("count(*)")
    assert ">= 20" in fn
    assert "drop trigger if exists alert_rules_limit_trg on alert_rules" in flat


def test_safe_to_run_twice_and_additive():
    assert not re.search(r"\bcreate table (?!if not exists)", flat)
    assert not re.search(r"\bcreate (unique )?index (?!if not exists)", flat)
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)
    assert not re.search(r"alter table (clients|decisions|report_\w+)\b", flat)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
