-- All clients on one screen, own rules per client, alerts and their delivery to a phone.
-- client_snapshots: the last known numbers of each client, so the Clients page never waits for Meta.
-- alert_rules: what the agency wants to be told about. A rule never changes anything in Meta.
-- alerts: one row per rule, ad and day.
-- alert_settings: per agency: language, quiet hours, linked Telegram chat (only its id) and channels.
-- alert_deliveries: grouped messages waiting to be sent, at most 3 tries each.
-- Idempotent: safe to run more than once.

create table if not exists client_snapshots (
  client_id    uuid primary key references clients(id) on delete cascade,
  tenant_id    uuid not null references tenants(id) on delete cascade,
  window_from  date,
  window_to    date,
  currency     text,
  result_label text check (result_label is null or result_label in ('lead','signup','purchase')),
  spend        numeric check (spend is null or spend >= 0),
  results      numeric check (results is null or results >= 0),
  cost         numeric,
  cost_limit   numeric,
  state        text check (state is null or state in ('over_target','on_target','no_results','no_spend','no_target','not_connected')),
  problem      text check (problem is null or problem in ('read_failed','reconnect','busy')),
  open_alerts  integer not null default 0 check (open_alerts >= 0),
  attempted_at timestamptz not null default now(),
  checked_at   timestamptz
);

create index if not exists client_snapshots_tenant_idx on client_snapshots (tenant_id);

create table if not exists alert_rules (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants(id) on delete cascade,
  client_id      uuid not null references clients(id) on delete cascade,
  metric         text not null check (metric in ('cost','spend','results','frequency','ctr')),
  direction      text not null check (direction in ('above','below')),
  value          numeric not null check (value > 0 and value <= 10000000),
  unit           text not null default 'number' check (unit in ('number','x_target')),
  period         text not null check (period in ('today','yesterday','last_3d','last_7d')),
  scope          text not null default 'ad' check (scope in ('ad','account')),
  min_spend      numeric check (min_spend is null or (min_spend > 0 and min_spend <= 10000000)),
  min_spend_unit text not null default 'number' check (min_spend_unit in ('number','x_target')),
  suggest_pause  boolean not null default false,
  enabled        boolean not null default true,
  created_by     uuid,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  -- "Today" is not over yet, so only money already spent can be judged on it.
  constraint alert_rules_today_spend check (period <> 'today' or (metric = 'spend' and direction = 'above')),
  constraint alert_rules_target_unit check (unit = 'number' or metric in ('cost','spend')),
  constraint alert_rules_pause_ad check (not suggest_pause or scope = 'ad')
);

create index if not exists alert_rules_client_idx on alert_rules (client_id, created_at);

create table if not exists alerts (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  rule_id       uuid references alert_rules(id) on delete set null,
  ad_id         text not null default '' check (char_length(ad_id) <= 200),
  ad_name       text check (ad_name is null or char_length(ad_name) <= 200),
  day           date not null,
  status        text not null default 'open' check (status in ('open','seen','closed')),
  facts         jsonb not null,
  proposal      text not null default 'none' check (proposal in ('none','sent','not_sent')),
  proposal_note text check (proposal_note is null or char_length(proposal_note) <= 300),
  notify        text not null default 'waiting' check (notify in ('waiting','taken')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  closed_at     timestamptz,
  closed_by     text check (closed_by is null or closed_by in ('condition','user','rule','newer')),
  unique (rule_id, ad_id, day)
);

create index if not exists alerts_client_created_idx on alerts (client_id, created_at desc);
create index if not exists alerts_tenant_waiting_idx on alerts (tenant_id, created_at) where notify = 'waiting' and status = 'open';

create table if not exists alert_settings (
  tenant_id       uuid primary key references tenants(id) on delete cascade,
  language        text not null default 'hinglish' check (language in ('hinglish','english')),
  quiet_from      integer not null default 21 check (quiet_from between 0 and 23),
  quiet_to        integer not null default 8 check (quiet_to between 0 and 23),
  telegram_on     boolean not null default false,
  telegram_chat   text check (telegram_chat is null or telegram_chat ~ '^-?[0-9]{1,20}$'),
  link_code_hash  text unique check (link_code_hash is null or link_code_hash ~ '^[0-9a-f]{64}$'),
  link_expires_at timestamptz,
  webhook_on      boolean not null default false,
  updated_at      timestamptz not null default now()
);

create table if not exists alert_deliveries (
  id         uuid primary key default gen_random_uuid(),
  tenant_id  uuid not null references tenants(id) on delete cascade,
  client_id  uuid references clients(id) on delete cascade,
  channel    text not null check (channel in ('telegram','webhook')),
  timezone   text not null,
  day        date not null,
  language   text not null check (language in ('hinglish','english')),
  body       text not null check (char_length(body) between 1 and 4000),
  status     text not null default 'pending' check (status in ('pending','sending','sent','failed')),
  attempts   integer not null default 0 check (attempts between 0 and 3),
  attempt_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists alert_deliveries_tenant_idx on alert_deliveries (tenant_id, created_at desc);

alter table client_snapshots enable row level security;
alter table alert_rules enable row level security;
alter table alerts enable row level security;
alter table alert_settings enable row level security;
alter table alert_deliveries enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists client_snapshots_select on client_snapshots;
create policy client_snapshots_select on client_snapshots for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists alert_rules_select on alert_rules;
create policy alert_rules_select on alert_rules for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists alerts_select on alerts;
create policy alerts_select on alerts for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- alert_settings (chat id, link code hash) and alert_deliveries have no member policy at all:
-- the web app reads them with the service role after its own owner check.

revoke insert, update, delete on client_snapshots from anon, authenticated;
revoke insert, update, delete on alert_rules from anon, authenticated;
revoke insert, update, delete on alerts from anon, authenticated;
revoke all on alert_settings from anon, authenticated;
revoke all on alert_deliveries from anon, authenticated;
grant select on client_snapshots to authenticated;
grant select on alert_rules to authenticated;
grant select on alerts to authenticated;
grant select, insert, update, delete on client_snapshots to service_role;
grant select, insert, update, delete on alert_rules to service_role;
grant select, insert, update, delete on alerts to service_role;
grant select, insert, update, delete on alert_settings to service_role;
grant select, insert, update, delete on alert_deliveries to service_role;

-- At most 20 rules per client. The lock makes two clicks at the same moment wait for each other.
create or replace function alert_rules_limit() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('alert_rules:' || new.client_id::text, 0));
  if (select count(*) from public.alert_rules where client_id = new.client_id) >= 20 then
    raise exception 'alert_rules_limit';
  end if;
  return new;
end;
$$;

drop trigger if exists alert_rules_limit_trg on alert_rules;
create trigger alert_rules_limit_trg before insert on alert_rules
  for each row execute function alert_rules_limit();
