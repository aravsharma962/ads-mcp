-- Growth goals, experiments, outcomes and playbook lessons.
-- Goals and outcomes are append-only. Finished experiments and decided lessons never change. Nothing is ever deleted.
-- Tenant lessons stay private: there is no global table and no cross-tenant policy.
-- Idempotent: safe to run more than once.

create table if not exists growth_goals (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id) on delete cascade,
  client_id          uuid not null references clients(id) on delete cascade,
  version            int  not null check (version >= 1),
  multiplier         int  not null check (multiplier in (2,5,10,20)),
  objective          text not null check (objective in ('qualified_leads','sales','revenue','profit')),
  horizon_days       int  not null check (horizon_days between 7 and 365),
  baseline           jsonb not null default '{}'::jsonb,
  max_spend          numeric not null check (max_spend > 0),
  target_cpa         numeric check (target_cpa is null or target_cpa > 0),
  min_roas           numeric check (min_roas is null or min_roas > 0),
  risk               text not null check (risk in ('low','medium','high')),
  capacity_per_month numeric check (capacity_per_month is null or capacity_per_month > 0),
  created_by         uuid,
  created_at         timestamptz not null default now(),
  unique (client_id, version)
);
create index if not exists growth_goals_client_idx on growth_goals (client_id, version desc);

create table if not exists experiments (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references tenants(id) on delete cascade,
  client_id               uuid not null references clients(id) on delete cascade,
  name                    text not null,
  hypothesis              text not null default '',
  primary_metric          text not null default '',
  guardrails              jsonb not null default '[]'::jsonb,
  treatment               jsonb not null default '{}'::jsonb,
  baseline                jsonb not null default '{}'::jsonb,
  scope_ids               text[] not null default '{}',
  attribution_window_days int  not null default 7 check (attribution_window_days between 0 and 90),
  min_sample              int  not null default 0 check (min_sample >= 0),
  duration_days           int  not null default 0 check (duration_days >= 0 and duration_days <= 365),
  stopping_rules          text not null default '',
  start_date              date,
  status                  text not null default 'draft' check (status in ('draft','running','concluded','cancelled')),
  created_by              uuid,
  created_at              timestamptz not null default now(),
  concluded_at            timestamptz
);
create index if not exists experiments_client_idx on experiments (client_id, created_at desc);

create table if not exists experiment_outcomes (
  id            uuid primary key default gen_random_uuid(),
  experiment_id uuid not null references experiments(id) on delete cascade,
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  recorded_at   timestamptz not null default now(),
  control       jsonb not null,
  treatment     jsonb not null,
  analysis      jsonb not null,
  verdict       text not null check (verdict in ('positive','negative','inconclusive')),
  notes         text,
  recorded_by   uuid
);
create index if not exists experiment_outcomes_exp_idx on experiment_outcomes (experiment_id, recorded_at desc);

create table if not exists playbook_lessons (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  experiment_id uuid not null references experiments(id) on delete cascade,
  lesson        text not null,
  verdict       text not null check (verdict in ('positive','negative','inconclusive')),
  status        text not null default 'proposed' check (status in ('proposed','promoted','rejected')),
  version       int  check (version is null or version >= 1),
  proposed_by   uuid,
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists playbook_lessons_client_idx on playbook_lessons (client_id, created_at desc);
-- The playbook version is the number of the promotion: unique per client, only on promoted lessons.
create unique index if not exists playbook_lessons_version_uq on playbook_lessons (client_id, version) where version is not null;
-- One lesson per experiment outcome is enough; stops double clicks from filing it twice.
create unique index if not exists playbook_lessons_exp_uq on playbook_lessons (experiment_id) where status in ('proposed','promoted');

alter table growth_goals enable row level security;
alter table experiments enable row level security;
alter table experiment_outcomes enable row level security;
alter table playbook_lessons enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists growth_goals_select on growth_goals;
create policy growth_goals_select on growth_goals for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists experiments_select on experiments;
create policy experiments_select on experiments for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists experiment_outcomes_select on experiment_outcomes;
create policy experiment_outcomes_select on experiment_outcomes for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists playbook_lessons_select on playbook_lessons;
create policy playbook_lessons_select on playbook_lessons for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own role check.
revoke insert, update, delete on growth_goals from authenticated;
revoke insert, update, delete on experiments from authenticated;
revoke insert, update, delete on experiment_outcomes from authenticated;
revoke insert, update, delete on playbook_lessons from authenticated;
grant select on growth_goals to authenticated;
grant select on experiments to authenticated;
grant select on experiment_outcomes to authenticated;
grant select on playbook_lessons to authenticated;
grant select, insert, update, delete on growth_goals to service_role;
grant select, insert, update, delete on experiments to service_role;
grant select, insert, update, delete on experiment_outcomes to service_role;
grant select, insert, update, delete on playbook_lessons to service_role;

-- Goals and outcomes are append-only. A direct delete is refused; only the automatic clean-up when a client,
-- experiment or tenant is deleted (trigger depth above 1) may remove rows, so privacy deletion still works.
create or replace function append_only_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception '% rows are append-only', tg_table_name;
end;
$$ language plpgsql;

drop trigger if exists growth_goals_append_only on growth_goals;
create trigger growth_goals_append_only before update or delete on growth_goals
  for each row execute function append_only_guard();
drop trigger if exists experiment_outcomes_append_only on experiment_outcomes;
create trigger experiment_outcomes_append_only before update or delete on experiment_outcomes
  for each row execute function append_only_guard();

-- Experiments: never deleted, finished ones are final, owner and creation facts never change.
create or replace function experiments_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;          -- cascade from a client or tenant delete
    end if;
    raise exception 'experiments rows cannot be deleted';
  end if;
  if old.status in ('concluded','cancelled') then
    raise exception 'experiments row is final (status %)', old.status;
  end if;
  if new.tenant_id is distinct from old.tenant_id
     or new.client_id is distinct from old.client_id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'experiments owner and creation facts cannot be changed';
  end if;
  if old.status = 'running' and new.status = 'draft' then
    raise exception 'a running experiment cannot go back to draft';
  end if;
  if old.status = 'running' and (new.hypothesis is distinct from old.hypothesis
     or new.primary_metric is distinct from old.primary_metric
     or new.scope_ids is distinct from old.scope_ids
     or new.start_date is distinct from old.start_date) then
    raise exception 'a running experiment definition cannot be changed';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists experiments_guard_trg on experiments;
create trigger experiments_guard_trg before update or delete on experiments
  for each row execute function experiments_guard();

-- Lessons: never deleted; once promoted or rejected they are final; the text and source never change.
create or replace function playbook_lessons_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;          -- cascade from a client, experiment or tenant delete
    end if;
    raise exception 'playbook_lessons rows cannot be deleted';
  end if;
  if old.status in ('promoted','rejected') then
    raise exception 'playbook_lessons row is final (status %)', old.status;
  end if;
  if new.lesson is distinct from old.lesson
     or new.verdict is distinct from old.verdict
     or new.experiment_id is distinct from old.experiment_id
     or new.client_id is distinct from old.client_id
     or new.tenant_id is distinct from old.tenant_id then
    raise exception 'playbook_lessons text, source and owner cannot be changed';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists playbook_lessons_guard_trg on playbook_lessons;
create trigger playbook_lessons_guard_trg before update or delete on playbook_lessons
  for each row execute function playbook_lessons_guard();
