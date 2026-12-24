"""Static checks on supabase/migrations/021_lead_inbox.sql. Run: python tests/test_migration_021.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "021_lead_inbox.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
MEMBER_READ = ["lead_inbox_settings", "lead_inbox_forms"]
SERVICE_ONLY = ["inbox_leads"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing"
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_every_table_belongs_to_a_tenant_and_client():
    for t in MEMBER_READ + SERVICE_ONLY:
        assert "tenant_id uuid not null references tenants(id) on delete cascade" in body(t), t
        assert re.search(r"client_id uuid (not null|primary key) references clients\(id\) on delete cascade", body(t)), t


def test_no_column_can_hold_plain_contact_details():
    b = body("inbox_leads")
    columns = re.findall(r"(?:^|, )(\w+) (?:uuid|text|timestamptz|numeric|boolean)", b)
    assert set(columns) == {"id", "tenant_id", "client_id", "form_id", "meta_lead_id", "ref", "created_time", "contact_enc", "note_enc",
                            "phone_hash", "ad_id", "ad_name", "adset_id", "campaign_id", "status", "status_at", "sale_amount",
                            "outcome_pending", "no_meta", "deleted_at", "updated_at"}, columns
    assert "contact_enc like 'v1.%'" in b and "note_enc like 'v1.%'" in b           # plain text is refused by the database
    assert "phone_hash ~ '^[0-9a-f]{64}$'" in b
    assert "check (deleted_at is null or (contact_enc is null and note_enc is null and phone_hash is null))" in b


def test_one_row_per_lead_and_form():
    assert "unique (client_id, meta_lead_id)" in body("inbox_leads")
    assert "unique (client_id, form_id)" in body("lead_inbox_forms")


def test_retention_and_sharing_defaults():
    b = body("lead_inbox_settings")
    assert "keep_days integer not null default 180 check (keep_days between 30 and 365)" in b
    assert "share_with_meta boolean not null default false" in b
    assert "check (not share_with_meta or confirmed_at is not null)" in b
    assert "coalesce(s.keep_days, 180)" in flat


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
    assert not re.search(r"grant [^;]* to (anon|public)\b", flat)


def test_functions_are_service_role_only():
    names = re.findall(r"create or replace function (\w+)\(", flat)
    assert sorted(names) == ["delete_inbox_leads", "inbox_lead_counts", "purge_inbox_leads"]
    for n in names:
        assert re.search(rf"revoke all on function {n}\([^)]*\) from public, anon, authenticated", flat), n
    assert set(re.findall(r"grant execute on function \w+\([^)]*\) to (\w+)", flat)) == {"service_role"}
    assert flat.count("set search_path = public, pg_temp") == len(names)


def test_delete_touches_only_this_client_and_this_inbox():
    fn = re.search(r"function delete_inbox_leads\(.*?\$\$;", flat).group(0)
    assert "delete from public.conversion_events where client_id = p_client" in fn and "source = 'inbox'" in fn
    assert "delete from public.meta_feedback_queue where client_id = p_client" in fn and "status = 'waiting'" in fn
    assert "'app.erase_conversion_event', 'off'" in fn


def test_additive_only():
    assert not re.search(r"\b(drop table|drop column|truncate|drop function|alter column)\b", flat)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
