"""Static checks on supabase/migrations/016_creative_images.sql. Run: python tests/test_migration_016.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "016_creative_images.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
TABLES = ["creative_concepts", "creative_concept_ads", "creative_images", "creative_image_usage", "competitor_ads"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing or not idempotent"
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_every_table_belongs_to_a_tenant():
    for t in TABLES:
        b = body(t)
        assert "tenant_id uuid not null references tenants(id) on delete cascade" in b, t
        if t != "creative_image_usage":
            assert "client_id uuid not null references clients(id) on delete cascade" in b, t


def test_an_ad_has_one_concept_of_the_same_client():
    b = body("creative_concept_ads")
    assert "unique (client_id, ad_id)" in b
    assert "foreign key (concept_id, client_id) references creative_concepts (id, client_id)" in b
    assert "unique (id, client_id)" in body("creative_concepts")


def test_pasted_ads_are_deduplicated():
    assert "unique (competitor_id, dedupe_key)" in body("competitor_ads")


def test_creates_can_run_twice():
    for s in stmts:
        if s.startswith("create table") or s.startswith("create index") or s.startswith("create unique index"):
            assert " if not exists " in s, s
        if s.startswith("create policy"):
            name, table = re.match(r"create policy (\w+) on (\w+)", s).groups()
            assert f"drop policy if exists {name} on {table}" in stmts, name


def test_rls_policies_and_grants():
    for t in TABLES:
        assert f"alter table {t} enable row level security" in stmts, t
        pol = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s]
        assert len(pol) == 1, t
        assert " for select " in pol[0] and "to authenticated" in pol[0] and re.search(MEMBER, pol[0]) and "with check" not in pol[0], pol[0]
        assert f"revoke insert, update, delete on {t} from authenticated" in stmts, t
        assert f"grant select, insert, update, delete on {t} to service_role" in stmts, t
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_cap_is_taken_in_one_statement_by_the_service_role_only():
    fn = re.search(r"create or replace function reserve_creative_image.*?\$\$;", flat).group(0)
    assert "on conflict (tenant_id, month) do update set used = u.used + 1 where u.used < p_cap" in fn
    assert "p_cap < 1" in fn
    for sig in (r"reserve_creative_image\(uuid, integer\)", r"release_creative_image\(uuid, date\)"):
        assert re.search(rf"revoke all on function {sig} from public, anon, authenticated", flat), sig
        assert re.search(rf"grant execute on function {sig} to service_role", flat), sig
    assert not re.search(r"grant execute on function \w+\([^)]*\) to (public|anon|authenticated)", flat)


def test_bucket_is_private():
    ins = next(s for s in stmts if s.startswith("insert into storage.buckets"))
    assert "'creative-images', 'creative-images', false" in ins and ins.endswith("on conflict (id) do nothing")
    assert "set public = true" not in flat
    assert "on storage.objects" not in sql_nc, "no member may reach the files directly"


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
