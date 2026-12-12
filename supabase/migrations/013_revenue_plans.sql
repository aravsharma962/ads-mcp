-- Revenue feedback (ENTYLO) and plans.
-- conversion_events: append-only business outcomes sent by ENTYLO. Only opaque ids, never a name, phone or email.
-- revenue_settings: per client switch + secret version (the signing secret is derived from a master key, never stored).
-- tenant_subscriptions: which plan a tenant is on (changed by the platform admin; no payment is connected).
-- Idempotent: safe to run more than once.

create table if not exists conversion_events (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  client_id   uuid not null references clients(id) on delete cascade,
  source      text not null default 'entylo',
  dedup_key   text not null check (char_length(dedup_key) between 1 and 200),
  lead_ref    text check (lead_ref is null or char_length(lead_ref) <= 200),
  campaign_id text check (campaign_id is null or char_length(campaign_id) <= 100),
  adset_id    text check (adset_id is null or char_length(adset_id) <= 100),
  ad_id       text check (ad_id is null or char_length(ad_id) <= 100),
  event_name  text not null check (event_name in ('lead','qualified','appointment','sale')),
  event_time  timestamptz not null,
  revenue     numeric check (revenue is null or revenue >= 0),
  currency    text check (currency is null or char_length(currency) = 3),
  received_at timestamptz not null default now(),
  unique (client_id, event_name, dedup_key)
);

create index if not exists conversion_events_client_time_idx on conversion_events (client_id, event_time desc);
create index if not exists conversion_events_client_ad_idx on conversion_events (client_id, ad_id);

create table if not exists revenue_settings (
  client_id      uuid primary key references clients(id) on delete cascade,
  tenant_id      uuid not null references tenants(id) on delete cascade,
  enabled        boolean not null default false,
  secret_version integer not null default 1 check (secret_version >= 1),
  updated_at     timestamptz not null default now()
);

create table if not exists tenant_subscriptions (
  tenant_id    uuid primary key references tenants(id) on delete cascade,
  plan         text not null default 'starter' check (plan in ('starter','growth','agency','agency_pro')),
  status       text not null default 'trial' check (status in ('trial','active','past_due','cancelled')),
  period_start timestamptz,
  period_end   timestamptz,
  updated_at   timestamptz not null default now()
);

alter table conversion_events enable row level security;
alter table revenue_settings enable row level security;
alter table tenant_subscriptions enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists conversion_events_select on conversion_events;
create policy conversion_events_select on conversion_events for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists revenue_settings_select on revenue_settings;
create policy revenue_settings_select on revenue_settings for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists tenant_subscriptions_select on tenant_subscriptions;
create policy tenant_subscriptions_select on tenant_subscriptions for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own checks.
revoke insert, update, delete on conversion_events from authenticated;
revoke insert, update, delete on revenue_settings from authenticated;
revoke insert, update, delete on tenant_subscriptions from authenticated;
grant select on conversion_events to authenticated;
grant select on revenue_settings to authenticated;
grant select on tenant_subscriptions to authenticated;
grant select, insert, update, delete on conversion_events to service_role;
grant select, insert, update, delete on revenue_settings to service_role;
grant select, insert, update, delete on tenant_subscriptions to service_role;

-- Append-only: an event can never be edited. A direct delete is refused too; only the automatic clean-up
-- when a client or tenant is deleted (trigger depth above 1) may remove rows, so privacy deletion still works.
create or replace function conversion_events_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;
    end if;
    if current_setting('app.erase_conversion_event', true) = 'on' then
      return old;
    end if;
    raise exception 'conversion_events rows cannot be deleted directly';
  end if;
  raise exception 'conversion_events rows cannot be changed';
end;
$$ language plpgsql;

drop trigger if exists conversion_events_guard_trg on conversion_events;
create trigger conversion_events_guard_trg before update or delete on conversion_events
  for each row execute function conversion_events_guard();


-- Consent withdrawal: the only sanctioned way to delete a single event. Service role only.
create or replace function erase_conversion_event(p_client uuid, p_event_name text, p_dedup_key text)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  n integer;
begin
  perform set_config('app.erase_conversion_event', 'on', true);
  delete from public.conversion_events where client_id = p_client and event_name = p_event_name and dedup_key = p_dedup_key;
  get diagnostics n = row_count;
  perform set_config('app.erase_conversion_event', 'off', true);
  return n;
end;
$$;

revoke all on function erase_conversion_event(uuid, text, text) from public, anon, authenticated;
grant execute on function erase_conversion_event(uuid, text, text) to service_role;

-- Existing tenants keep full access when plan enforcement is switched on later (idempotent).
insert into tenant_subscriptions (tenant_id, plan, status) select id, 'agency_pro', 'trial' from tenants on conflict (tenant_id) do nothing;
