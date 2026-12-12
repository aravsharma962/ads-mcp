"""Static checks on supabase/migrations/011_competitors_creative.sql. Run: python tests/test_migration_011.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "011_competitors_creative.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
TABLES = ["competitors", "competitor_observations", "creative_assets"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing or not idempotent"
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_competitors_columns():
    b = body("competitors")
    assert "id uuid primary key default gen_random_uuid()" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "client_id uuid not null references clients(id) on delete cascade" in b
    assert re.search(r"name text not null check \(char_length\(name\) between 1 and 120\)", b)
    assert re.search(r"url text not null", b)
    assert re.search(r"notes text", b)
    assert re.search(r"created_by uuid(,|$)", b)
    assert "created_at timestamptz not null default now()" in b
    assert re.search(r"deleted_at timestamptz(,|$)", b)


def test_unique_live_url():
    j = " ".join(stmts)
    assert re.search(r"create unique index if not exists \w+ on (public\.)?competitors \(client_id, url\) where deleted_at is null", j)


def test_observation_columns():
    b = body("competitor_observations")
    assert "competitor_id uuid not null references competitors(id) on delete cascade" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "client_id uuid not null references clients(id) on delete cascade" in b
    assert "observed_at timestamptz not null" in b
    m = re.search(r"source text not null check \(source in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["ad_manual", "landing_page", "note"]
    for c in ("facts", "hypotheses", "recommended_tests", "unknowns"):
        assert re.search(rf"{c} jsonb not null default '\[\]'::jsonb", b), c
    assert re.search(r"limitations text not null default ''", b)
    assert re.search(r"raw_excerpt text check \(raw_excerpt is null or char_length\(raw_excerpt\) <= 4000\)", b)
    m = re.search(r"ai_status text not null default 'not_configured' check \(ai_status in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["failed", "not_configured", "not_used", "ok"]


def test_asset_columns():
    b = body("creative_assets")
    assert "root_id uuid not null" in b
    assert re.search(r"parent_id uuid references creative_assets\(id\)", b)
    assert re.search(r"version int not null default 1 check \(version >= 1\)", b)
    m = re.search(r"kind text not null check \(kind in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == sorted(["headline", "primary_text", "cta", "hook", "video_brief", "image_brief"])
    m = re.search(r"status text not null default 'draft' check \(status in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["approved", "draft", "retired"]
    assert "policy_flags jsonb not null default '[]'::jsonb" in b
    assert "unique (root_id, version)" in b
    assert re.search(r"content text not null check \(char_length\(content\) between 1 and 5000\)", b)


def test_rls_one_select_policy_each():
    for t in TABLES:
        assert re.search(rf"alter table (public\.)?{t} enable row level security", flat), t
        pols = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s]
        assert len(pols) == 1, t
        p = pols[0]
        assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
        name = re.search(r"create policy (\w+)", p).group(1)
        assert re.search(rf"drop policy if exists {name} on (public\.)?{t}", flat), t
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_grants():
    for t in TABLES:
        assert re.search(rf"revoke insert, update, delete on (public\.)?{t} from authenticated", flat), t
        assert re.search(rf"grant select on (public\.)?{t} to authenticated", flat), t
    assert re.search(r"grant select, insert, update, delete on (public\.)?competitors to service_role", flat)
    assert re.search(r"grant select, insert, update on (public\.)?competitor_observations to service_role", flat)
    assert re.search(r"grant select, insert, update, delete on (public\.)?creative_assets to service_role", flat)


def test_observation_guard_blocks_every_edit():
    m = re.search(r"create or replace function competitor_observations_guard\(\).*?language plpgsql", flat)
    assert m and "returns trigger" in m.group(0) and "raise exception" in m.group(0)
    assert "return new" not in m.group(0), "guard must always refuse"
    assert re.search(r"create trigger \w+ before update on (public\.)?competitor_observations for each row execute function competitor_observations_guard\(\)", flat)
    assert re.search(r"drop trigger if exists \w+ on (public\.)?competitor_observations", flat)


def test_asset_guard_keeps_old_text():
    m = re.search(r"create or replace function creative_assets_guard\(\).*?language plpgsql", flat)
    assert m, "asset guard missing"
    fn = m.group(0)
    for col in ("content", "kind", "root_id", "version", "client_id", "tenant_id"):
        assert re.search(rf"new\.{col} is distinct from old\.{col}", fn), col
    assert re.search(r"create trigger \w+ before update on (public\.)?creative_assets for each row execute function creative_assets_guard\(\)", flat)
    assert re.search(r"drop trigger if exists \w+ on (public\.)?creative_assets", flat)


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
