"""Static checks on supabase/migrations/019_creative_videos.sql. Run: python tests/test_migration_019.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "019_creative_videos.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
TABLES = ["creative_videos", "creative_video_sends"]


def body(table):
    s = next((s for s in stmts if s.startswith(f"create table if not exists {table} ")), None)
    assert s, f"{table} missing or not idempotent"
    return re.search(rf"{table}\s*\((.*)\)$", s).group(1)


def test_every_table_belongs_to_a_tenant():
    for t in TABLES:
        b = body(t)
        assert "tenant_id uuid not null references tenants(id) on delete cascade" in b, t
        assert "client_id uuid not null references clients(id) on delete cascade" in b, t


def test_a_video_is_sent_once_per_account_and_stays_with_its_client():
    b = body("creative_video_sends")
    assert "unique (video_id, account)" in b
    assert "foreign key (video_id, client_id) references creative_videos (id, client_id) on delete cascade" in b
    assert "unique (id, client_id)" in body("creative_videos")


def test_limits_are_checked_under_a_lock_and_match_the_app():
    fn = re.search(r"create or replace function creative_videos_limit.*?\$\$ language plpgsql;", flat).group(0)
    assert fn.index("pg_advisory_xact_lock") < fn.index("select count(*)")
    types = (MIG.parent.parent / "web/src/lib/video/types.ts").read_text(encoding="utf-8")
    assert "n >= 20 or total + new.bytes > 314572800" in fn
    assert "MAX_VIDEOS = 20;" in types and "MAX_TOTAL_BYTES = 300 * 1024 * 1024;" in types and "MAX_VIDEO_BYTES = 50 * 1024 * 1024;" in types
    assert "bytes between 1 and 52428800" in body("creative_videos")
    assert "drop trigger if exists creative_videos_limit_trg on creative_videos" in stmts


def test_bucket_is_private():
    ins = next(s for s in stmts if s.startswith("insert into storage.buckets"))
    assert "'creative-videos', 'creative-videos', false, 52428800, array['video/mp4','video/quicktime']" in ins and ins.endswith("on conflict (id) do nothing")
    assert "set public = true" not in flat
    assert "on storage.objects" not in sql_nc, "no member may reach the files directly"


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


def test_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
