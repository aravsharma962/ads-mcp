"""Static checks on supabase/migrations/010_brain.sql. Run: python tests/test_migration_010.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "010_brain.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
COLLECTIONS = ["algorithm", "performance_marketing", "consumer_psychology", "creative", "competitor", "conversion", "experience"]


def table_body(name):
    m = re.search(rf"create table if not exists {name} \((.*?)\);", flat)
    assert m, f"{name} table missing"
    return m.group(1).strip()


def test_extension():
    assert "create extension if not exists vector" in flat


def test_sources_columns():
    b = table_body("brain_sources")
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert re.search(r"client_id uuid references clients\(id\) on delete cascade", b), "client_id must be nullable"
    for c in ("title text not null", "content_hash text not null", "version int not null default 1", "chunk_count int not null default 0",
              "created_at timestamptz not null default now()", "retrieved_at timestamptz not null default now()"):
        assert c in b, c
    for c in ("original_url text", "author text", "published_at timestamptz", "rights text", "error text", "created_by uuid", "deleted_at timestamptz"):
        assert re.search(rf"{c}(,|$)", b), c
    m = re.search(r"collection text not null check \(collection in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == sorted(COLLECTIONS)
    m = re.search(r"kind text not null check \(kind in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["csv", "text", "url"]
    m = re.search(r"review_status text not null default 'pending' check \(review_status in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["approved", "pending", "rejected"]
    m = re.search(r"status text not null default 'processing' check \(status in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["failed", "processing", "ready"]


def test_chunks_columns():
    b = table_body("brain_chunks")
    assert "source_id uuid not null references brain_sources(id) on delete cascade" in b
    assert "tenant_id uuid not null references tenants(id) on delete cascade" in b
    assert "embedding vector(1536)" in b
    assert "tsv tsvector generated always as (to_tsvector('simple', content)) stored" in b
    assert "unique (source_id, ord)" in b


def test_dedupe_index_ignores_deleted():
    assert re.search(
        r"create unique index if not exists \w+ on brain_sources \(tenant_id, coalesce\(client_id, '00000000-0000-0000-0000-000000000000'::uuid\), content_hash\) where deleted_at is null",
        flat)


def test_indexes():
    assert re.search(r"create index if not exists \w+ on brain_chunks using gin \(tsv\)", flat)
    assert re.search(r"using hnsw \(embedding vector_cosine_ops\)", flat)
    # the vector index must be guarded so the migration still runs on servers that cannot build it
    m = re.search(r"do \$\$ begin (.*?) end \$\$", flat)
    assert m and "exception when others" in m.group(1) and "hnsw" in m.group(1)


def test_rls_and_policies():
    for t in ("brain_sources", "brain_chunks"):
        assert re.search(rf"alter table {t} enable row level security", flat), t
        pols = [p for p in re.findall(r"create policy \w+ on " + t + r" .*?;", flat)]
        assert len(pols) == 1, t
        p = pols[0]
        assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
        name = re.search(r"create policy (\w+)", p).group(1)
        assert re.search(rf"drop policy if exists {name} on {t}", flat)
    assert not re.search(r"\bto (anon|public)\b", re.sub(r"revoke all on function[^;]*;", "", flat))


def test_grants():
    for t in ("brain_sources", "brain_chunks"):
        assert re.search(rf"revoke insert, update, delete on {t} from authenticated", flat), t
        assert re.search(rf"grant select on {t} to authenticated", flat), t
        assert re.search(rf"grant select, insert, update, delete on {t} to service_role", flat), t


def test_functions_filter_tenant_and_status():
    for fn in ("match_brain_chunks", "search_brain_chunks"):
        m = re.search(rf"create or replace function {fn}\(.*?\$\$ (.*?) \$\$;", flat)
        assert m, fn
        body = m.group(0)
        assert "security invoker" in body and "security definer" not in body, fn
        assert "c.tenant_id = p_tenant" in body and "s.tenant_id = p_tenant" in body, fn
        assert "(c.client_id is null or c.client_id = p_client)" in body, fn
        assert "(s.client_id is null or s.client_id = p_client)" in body, fn
        assert "s.deleted_at is null" in body, fn
        assert "s.review_status = 'approved'" in body, fn
        assert "s.status = 'ready'" in body, fn
        assert "least(greatest(coalesce(p_limit, 8), 1), 50)" in body, fn
    assert "c.embedding is not null" in flat
    assert "websearch_to_tsquery('simple', p_query)" in flat


def test_function_privileges():
    assert re.search(r"revoke all on function match_brain_chunks\(uuid, uuid, vector, int\) from public, anon, authenticated", flat)
    assert re.search(r"revoke all on function search_brain_chunks\(uuid, uuid, text, int\) from public, anon, authenticated", flat)
    assert re.search(r"grant execute on function match_brain_chunks\(uuid, uuid, vector, int\) to service_role", flat)
    assert re.search(r"grant execute on function search_brain_chunks\(uuid, uuid, text, int\) to service_role", flat)
    assert not re.search(r"grant execute on function \w+\([^)]*\) to (anon|authenticated|public)", flat)


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
