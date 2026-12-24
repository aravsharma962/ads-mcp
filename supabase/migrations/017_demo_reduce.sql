-- Demo client, budget cuts through Approvals, and a few race conditions closed in the database.
-- Idempotent: safe to run more than once. If you ever run 008 again, run this file again after it.

-- ---------------------------------------------------------------- 1. Demo client
alter table clients add column if not exists is_demo boolean not null default false;

-- One demo client per agency.
create unique index if not exists clients_one_demo_uq on clients (tenant_id) where is_demo;

-- A real client can never be turned into a demo (or back): that would hide it from limits, or send demo changes to Meta.
create or replace function clients_demo_guard() returns trigger as $$
begin
  if new.is_demo is distinct from old.is_demo then
    raise exception 'is_demo cannot be changed';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists clients_demo_guard_trg on clients;
create trigger clients_demo_guard_trg before update on clients
  for each row execute function clients_demo_guard();

-- A demo client can never hold an ad account, so no code path has an account to call Meta with.
create or replace function client_accounts_demo_guard() returns trigger as $$
begin
  if exists (select 1 from public.clients c where c.id = new.client_id and c.is_demo) then
    raise exception 'a demo client cannot have ad accounts';
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists client_accounts_demo_guard_trg on client_accounts;
create trigger client_accounts_demo_guard_trg before insert or update on client_accounts
  for each row execute function client_accounts_demo_guard();

-- ---------------------------------------------------------------- 2. New change kind: reduce (lower a budget by 20%)
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.decisions'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~* '\mkind\M'
  loop
    execute format('alter table public.decisions drop constraint %I', c.conname);
  end loop;
  alter table public.decisions add constraint decisions_kind_check check (kind in ('pause','scale','reduce'));

  for c in
    select conname from pg_constraint
    where conrelid = 'public.action_log'::regclass and contype = 'c' and pg_get_constraintdef(oid) ~* '\maction\M'
  loop
    execute format('alter table public.action_log drop constraint %I', c.conname);
  end loop;
  alter table public.action_log add constraint action_log_action_check check (action in ('pause','scale','resume','reduce'));
end
$$;

-- ---------------------------------------------------------------- 3. Changes stuck in "executing"
alter table decisions add column if not exists executing_at timestamptz;
alter table decisions add column if not exists resolved_by uuid;

-- The database stamps the start time, so a crash right after the claim still leaves a time to judge by.
create or replace function decisions_executing_stamp() returns trigger as $$
begin
  if new.status = 'executing' and old.status is distinct from 'executing' then
    new.executing_at := now();
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists decisions_executing_stamp_trg on decisions;
create trigger decisions_executing_stamp_trg before update on decisions
  for each row execute function decisions_executing_stamp();

-- Same guard as 008, plus one exception: rows may go when a demo client is removed (remove_demo_client below).
create or replace function decisions_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 and current_setting('app.remove_demo_client', true) = 'on' then
      return old;
    end if;
    raise exception 'decisions rows cannot be deleted';
  end if;
  if old.status in ('executed','rejected','expired','failed','blocked') then
    raise exception 'decisions row is final (status %)', old.status;
  end if;
  if new.payload is distinct from old.payload
     or new.payload_hash is distinct from old.payload_hash
     or new.kind is distinct from old.kind
     or new.ad_id is distinct from old.ad_id
     or new.client_id is distinct from old.client_id
     or new.tenant_id is distinct from old.tenant_id then
    raise exception 'decisions payload, kind, ad and owner cannot be changed';
  end if;
  return new;
end;
$$ language plpgsql;

-- Removes one demo client and everything under it. Refuses any client that is not a demo. Service role only.
create or replace function remove_demo_client(p_tenant uuid, p_client uuid)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n integer;
begin
  perform set_config('app.remove_demo_client', 'on', true);
  delete from public.clients where id = p_client and tenant_id = p_tenant and is_demo;
  get diagnostics n = row_count;
  perform set_config('app.remove_demo_client', 'off', true);
  return n;
end;
$$;

revoke all on function remove_demo_client(uuid, uuid) from public, anon, authenticated;
grant execute on function remove_demo_client(uuid, uuid) to service_role;

-- ---------------------------------------------------------------- 4. An agency always keeps one owner
-- The agency row is locked first, so two owners demoting each other run one after the other and the second is refused.
-- Clean-up deletes (an agency or a login being removed) run one trigger level deeper and are allowed.
create or replace function memberships_last_owner_guard() returns trigger as $$
begin
  if old.role = 'owner' and (tg_op = 'DELETE' or new.role is distinct from 'owner' or new.tenant_id is distinct from old.tenant_id) then
    if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
      return old;
    end if;
    perform 1 from public.tenants where id = old.tenant_id for no key update;
    if not exists (select 1 from public.memberships m
                   where m.tenant_id = old.tenant_id and m.role = 'owner' and m.user_id <> old.user_id) then
      raise exception 'last owner: the agency must keep at least one owner';
    end if;
  end if;
  if tg_op = 'DELETE' then
    return old;
  end if;
  return new;
end;
$$ language plpgsql security definer set search_path = public, pg_temp;

drop trigger if exists memberships_last_owner_guard_trg on memberships;
create trigger memberships_last_owner_guard_trg before update or delete on memberships
  for each row execute function memberships_last_owner_guard();

-- ---------------------------------------------------------------- 5. Experiments
-- The whole design is fixed once a test runs, and two overlapping tests cannot start at the same moment.
create or replace function experiments_running_guard() returns trigger as $$
begin
  if old.status = 'running' and (new.guardrails is distinct from old.guardrails
     or new.treatment is distinct from old.treatment
     or new.baseline is distinct from old.baseline
     or new.attribution_window_days is distinct from old.attribution_window_days
     or new.min_sample is distinct from old.min_sample
     or new.duration_days is distinct from old.duration_days
     or new.stopping_rules is distinct from old.stopping_rules) then
    raise exception 'a running experiment design cannot be changed';
  end if;
  if new.status = 'running' and old.status is distinct from 'running' then
    perform pg_advisory_xact_lock(hashtextextended('experiments:' || new.client_id::text, 0));
    if exists (select 1 from public.experiments e
               where e.client_id = new.client_id and e.id <> new.id and e.status = 'running' and e.scope_ids && new.scope_ids) then
      raise exception 'another experiment is already running on the same campaign, ad set or ad';
    end if;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists experiments_running_guard_trg on experiments;
create trigger experiments_running_guard_trg before update on experiments
  for each row execute function experiments_running_guard();

-- ---------------------------------------------------------------- 6. Competitor daily limit and creative status
-- Same number as ANALYSES_PER_DAY in web/src/lib/competitors/store.ts. Counted per client and UTC day, one insert at a time.
create or replace function competitor_daily_cap() returns trigger as $$
begin
  if new.source = 'landing_page' then
    perform pg_advisory_xact_lock(hashtextextended('competitor_cap:' || new.client_id::text, 0));
    if (select count(*) from public.competitor_observations o
        where o.client_id = new.client_id and o.source = 'landing_page'
          and o.created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')) >= 20 then
      raise exception 'daily limit of competitor page analyses reached';
    end if;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists competitor_daily_cap_trg on competitor_observations;
create trigger competitor_daily_cap_trg before insert on competitor_observations
  for each row execute function competitor_daily_cap();

-- The row lock of the update makes this check atomic: of two simultaneous changes the second sees the first one's result.
create or replace function creative_assets_status_guard() returns trigger as $$
begin
  if new.status is distinct from old.status then
    if not ((old.status = 'draft' and new.status in ('approved','retired'))
         or (old.status = 'approved' and new.status = 'retired')
         or (old.status = 'retired' and new.status = 'draft')) then
      raise exception 'a % text cannot move to %', old.status, new.status;
    end if;
    if new.status = 'approved' and exists (select 1 from public.creative_assets c where c.root_id = old.root_id and c.version > old.version) then
      raise exception 'a newer version exists';
    end if;
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists creative_assets_status_guard_trg on creative_assets;
create trigger creative_assets_status_guard_trg before update on creative_assets
  for each row execute function creative_assets_status_guard();

-- ---------------------------------------------------------------- 7. When did each scheduled job last run?
create table if not exists cron_heartbeats (
  name        text primary key check (char_length(name) between 1 and 60),
  last_run_at timestamptz not null default now()
);

alter table cron_heartbeats enable row level security;
-- Platform-wide, not per agency: no member policy. The setup page reads it with the service role after an owner check.
revoke all on cron_heartbeats from anon, authenticated;
grant select, insert, update, delete on cron_heartbeats to service_role;
