"""Static checks on supabase/migrations/012_growth_experiments.sql. Run: python tests/test_migration_012.py"""
import re
from pathlib import Path

MIG = Path(__file__).resolve().parent.parent / "supabase" / "migrations"
sql = (MIG / "012_growth_experiments.sql").read_text(encoding="utf-8").lower()
sql_nc = re.sub(r"--[^\n]*", "", sql)
flat = re.sub(r"\s+", " ", sql_nc)
stmts = [re.sub(r"\s+", " ", s.strip()).replace("( ", "(").replace(" )", ")") for s in sql_nc.split(";") if s.strip()]
MEMBER = r"tenant_id in \(select tenant_id from (public\.)?memberships where user_id = auth\.uid\(\)\)"
TABLES = ["growth_goals", "experiments", "experiment_outcomes", "playbook_lessons"]


def body(table):
    s = next((s for s in stmts if s.startswith("create table if not exists " + table + " ")), None)
    assert s, table + " table missing (must be create table if not exists)"
    return re.search(table + r"\s*\((.*)\)$", s).group(1)


def test_all_tables_idempotent():
    for t in TABLES:
        body(t)


def test_tenant_columns_with_cascade():
    for t in TABLES:
        b = body(t)
        assert "tenant_id uuid not null references tenants(id) on delete cascade" in b, t
        assert "client_id uuid not null references clients(id) on delete cascade" in b, t


def test_growth_goals():
    b = body("growth_goals")
    assert "multiplier int not null check (multiplier in (2,5,10,20))" in b
    m = re.search(r"objective text not null check \(objective in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z_]+)'", m.group(1))) == ["profit", "qualified_leads", "revenue", "sales"]
    assert "max_spend numeric not null check (max_spend > 0)" in b
    assert "target_cpa numeric check (target_cpa is null or target_cpa > 0)" in b
    assert "min_roas numeric check (min_roas is null or min_roas > 0)" in b
    m = re.search(r"risk text not null check \(risk in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z]+)'", m.group(1))) == ["high", "low", "medium"]
    assert "unique (client_id, version)" in b
    assert "baseline jsonb not null" in b
    assert "capacity_per_month numeric" in b


def test_experiments():
    b = body("experiments")
    m = re.search(r"status text not null default 'draft' check \(status in \(([^)]*)\)\)", b)
    assert m and sorted(re.findall(r"'([a-z]+)'", m.group(1))) == ["cancelled", "concluded", "draft", "running"]
    assert "scope_ids text[] not null default '{}'" in b
    for c in ("hypothesis text", "primary_metric text", "guardrails jsonb", "attribution_window_days int", "min_sample int",
              "duration_days int", "stopping_rules text", "start_date date", "concluded_at timestamptz"):
        assert c in b, c


def test_outcomes_and_lessons():
    b = body("experiment_outcomes")
    assert "experiment_id uuid not null references experiments(id) on delete cascade" in b
    assert "verdict text not null check (verdict in ('positive','negative','inconclusive'))" in b
    for c in ("control jsonb not null", "treatment jsonb not null", "analysis jsonb not null"):
        assert c in b, c
    l = body("playbook_lessons")
    m = re.search(r"status text not null default 'proposed' check \(status in \(([^)]*)\)\)", l)
    assert m and sorted(re.findall(r"'([a-z]+)'", m.group(1))) == ["promoted", "proposed", "rejected"]
    assert "lesson text not null" in l
    assert "experiment_id uuid not null references experiments(id) on delete cascade" in l


def test_indexes():
    j = " ".join(stmts)
    assert re.search(r"create unique index if not exists \w+ on (public\.)?playbook_lessons \(client_id, version\) where version is not null", j)
    assert re.search(r"create unique index if not exists \w+ on (public\.)?playbook_lessons \(experiment_id\) where status in \('proposed','promoted'\)", j)
    assert re.search(r"create index if not exists \w+ on (public\.)?experiments \(client_id, created_at desc\)", j)


def test_rls_policies_grants():
    for t in TABLES:
        assert re.search(rf"alter table (public\.)?{t} enable row level security", flat), t
        pols = [s for s in stmts if s.startswith("create policy") and f" on {t} " in s]
        assert len(pols) == 1, t
        p = pols[0]
        assert " for select " in p and "to authenticated" in p and re.search(MEMBER, p) and "with check" not in p, p
        name = re.search(r"create policy (\w+)", p).group(1)
        assert re.search(rf"drop policy if exists {name} on (public\.)?{t}", flat), t
        assert re.search(rf"revoke insert, update, delete on (public\.)?{t} from authenticated", flat), t
        assert re.search(rf"grant select on (public\.)?{t} to authenticated", flat), t
        assert re.search(rf"grant select, insert, update, delete on (public\.)?{t} to service_role", flat), t
    assert not re.search(r"\bto (anon|public)\b", flat)


def test_append_only_guard():
    assert re.search(r"create or replace function append_only_guard\(\) returns trigger.*?raise exception", flat)
    for t, trg in (("growth_goals", "growth_goals_append_only"), ("experiment_outcomes", "experiment_outcomes_append_only")):
        assert re.search(rf"drop trigger if exists {trg} on (public\.)?{t}", flat), t
        assert re.search(rf"create trigger {trg} before update or delete on (public\.)?{t} for each row execute function append_only_guard\(\)", flat), t


def test_experiment_guard():
    m = re.search(r"create or replace function experiments_guard\(\).*?language plpgsql", flat)
    assert m
    fn = m.group(0)
    assert "tg_op = 'delete'" in fn and "old.status in ('concluded','cancelled')" in fn
    for col in ("tenant_id", "client_id", "created_by", "created_at"):
        assert f"new.{col} is distinct from old.{col}" in fn, col
    assert "old.status = 'running' and new.status = 'draft'" in fn
    for col in ("hypothesis", "primary_metric", "scope_ids", "start_date"):
        assert f"new.{col} is distinct from old.{col}" in fn, col
    assert re.search(r"create trigger \w+ before update or delete on (public\.)?experiments for each row execute function experiments_guard\(\)", flat)


def test_lesson_guard():
    m = re.search(r"create or replace function playbook_lessons_guard\(\).*?language plpgsql", flat)
    assert m
    fn = m.group(0)
    assert "tg_op = 'delete'" in fn and "old.status in ('promoted','rejected')" in fn
    for col in ("lesson", "verdict", "experiment_id", "client_id", "tenant_id"):
        assert f"new.{col} is distinct from old.{col}" in fn, col
    assert re.search(r"create trigger \w+ before update or delete on (public\.)?playbook_lessons for each row execute function playbook_lessons_guard\(\)", flat)


def _fn(name):
    m = re.search(rf"create or replace function {name}\(\).*?language plpgsql", flat)
    assert m, name
    return m.group(0)


def test_guards_allow_cascade_but_not_direct_delete():
    """Deleting a client or tenant cascades into these tables at trigger depth above 1; a direct delete still fails."""
    for name in ("append_only_guard", "experiments_guard", "playbook_lessons_guard"):
        fn = _fn(name)
        m = re.search(r"if tg_op = 'delete'( and pg_trigger_depth\(\) > 1)? then (.*?) end if;", fn)
        assert m, name
        # the cascade escape exists and sits before the exception that refuses a delete
        esc = re.search(r"if pg_trigger_depth\(\) > 1 then return old; end if;", fn)
        assert esc or (m.group(1) and "return old" in m.group(2)), name
        assert "return old" in fn, name
        assert fn.count("raise exception") >= 1
        # a direct delete (depth 1) must still reach a raise: the escape is never the last statement of the delete branch
        first_raise = fn.index("raise exception")
        assert fn.index("return old") < first_raise, name


def test_private_by_design_and_no_destructive_statements():
    assert not re.search(r"\b(drop table|drop column|truncate|delete from)\b", sql_nc)
    assert "global" not in sql_nc   # tenant lessons are never promoted across tenants


for name, fn in list(globals().items()):
    if name.startswith("test_"):
        fn()
        print("OK ", name)
print("\nALL TESTS PASSED")
