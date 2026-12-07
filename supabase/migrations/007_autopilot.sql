-- Autopilot: per-client auto-pause settings and a log of every decision it makes (including dry runs).
-- Idempotent: safe to run more than once.
create table if not exists autopilot_settings (
  client_id          uuid primary key references clients(id) on delete cascade,
  tenant_id          uuid not null references tenants(id) on delete cascade,
  mode               text not null default 'off' check (mode in ('off','dry_run','live')),
  max_pauses_per_run int not null default 3 check (max_pauses_per_run between 1 and 10),
  max_pauses_per_day int not null default 5 check (max_pauses_per_day between 1 and 20),
  updated_at         timestamptz default now()
);

create table if not exists autopilot_runs (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  client_id   uuid not null references clients(id) on delete cascade,
  created_at  timestamptz not null default now(),
  mode        text,
  ad_id       text not null,
  ad_name     text,
  decision    text check (decision in ('would_pause','paused','skipped','error','cap_reached')),
  detail      text
);

create index if not exists autopilot_runs_client_created_idx on autopilot_runs (client_id, created_at desc);

alter table autopilot_settings enable row level security;
alter table autopilot_runs enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists autopilot_settings_select on autopilot_settings;
create policy autopilot_settings_select on autopilot_settings for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists autopilot_runs_select on autopilot_runs;
create policy autopilot_runs_select on autopilot_runs for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own owner check.
revoke insert, update, delete on autopilot_settings from authenticated;
revoke insert, update, delete on autopilot_runs from authenticated;
grant select on autopilot_settings to authenticated;
grant select on autopilot_runs to authenticated;
grant select, insert, update, delete on autopilot_settings to service_role;
grant select, insert, update, delete on autopilot_runs to service_role;
