-- Business profile (versioned brand memory per client) and wider team roles.
-- Profile rows are append-only: a change is a new version, old versions stay readable and never change.
-- Idempotent: safe to run more than once.

create table if not exists business_profiles (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references tenants(id) on delete cascade,
  client_id         uuid not null references clients(id) on delete cascade,
  version           int not null check (version >= 1),
  objective         text not null,
  kpi_target        jsonb not null default '{}'::jsonb,
  currency          text not null,
  monthly_budget    numeric check (monthly_budget is null or monthly_budget >= 0),
  margin_pct        numeric check (margin_pct is null or (margin_pct >= 0 and margin_pct <= 100)),
  capacity_per_month int check (capacity_per_month is null or capacity_per_month >= 0),
  offers            jsonb not null default '[]'::jsonb,
  exclusions        text,
  tone              text,
  assets_notes      text,
  attribution_notes text,
  approval_owner    uuid,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  unique (client_id, version)
);

alter table business_profiles enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists business_profiles_select on business_profiles;
create policy business_profiles_select on business_profiles for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own role check.
revoke insert, update, delete on business_profiles from authenticated;
grant select on business_profiles to authenticated;
grant select, insert on business_profiles to service_role;

-- Append-only: rows are never edited. A direct delete is refused; deletes that come from a parent
-- (a client or an agency being removed) run one trigger level deeper and are allowed.
create or replace function business_profiles_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    raise exception 'business_profiles rows cannot be deleted';
  end if;
  raise exception 'business_profiles rows cannot be changed; save a new version instead';
end;
$$ language plpgsql;

drop trigger if exists business_profiles_guard_trg on business_profiles;
create trigger business_profiles_guard_trg before update or delete on business_profiles
  for each row execute function business_profiles_guard();

-- Roles: owner (everything), manager, analyst, creative_editor, member (read only, as before).
-- Finds whatever check constraint currently limits memberships.role, drops it, and adds the wider one.
-- Policies that test role = 'owner' are untouched, so no new role gains owner powers in the database.
do $$
declare c record;
begin
  for c in
    select conname from pg_constraint
    where conrelid = 'public.memberships'::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%role%'
  loop
    execute format('alter table public.memberships drop constraint %I', c.conname);
  end loop;
  alter table public.memberships add constraint memberships_role_check
    check (role in ('owner','manager','analyst','creative_editor','member'));
end
$$;

-- Read-only roles (analyst, creative_editor) must not write targets or lead statuses, not even by calling the
-- database API directly. Writers are owner, manager and the existing member role. Who can READ is unchanged.
drop policy if exists targets_insert on targets;
create policy targets_insert on targets for insert to authenticated
  with check (client_id in (select id from clients where tenant_id in
        (select tenant_id from memberships where user_id = auth.uid() and role in ('owner','manager','member'))));

drop policy if exists targets_update on targets;
create policy targets_update on targets for update to authenticated
  using (client_id in (select id from clients where tenant_id in
        (select tenant_id from memberships where user_id = auth.uid() and role in ('owner','manager','member'))))
  with check (client_id in (select id from clients where tenant_id in
        (select tenant_id from memberships where user_id = auth.uid() and role in ('owner','manager','member'))));

drop policy if exists lead_marks_insert on lead_marks;
create policy lead_marks_insert on lead_marks for insert to authenticated
  with check (client_id in (select id from clients where tenant_id in
        (select tenant_id from memberships where user_id = auth.uid() and role in ('owner','manager','member'))));

drop policy if exists lead_marks_update on lead_marks;
create policy lead_marks_update on lead_marks for update to authenticated
  using (client_id in (select id from clients where tenant_id in
        (select tenant_id from memberships where user_id = auth.uid() and role in ('owner','manager','member'))))
  with check (client_id in (select id from clients where tenant_id in
        (select tenant_id from memberships where user_id = auth.uid() and role in ('owner','manager','member'))));
