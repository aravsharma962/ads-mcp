-- Lead quality: a cost limit per qualified lead, and sending lead results back to Meta (Conversions API for CRM).
-- quality_settings: advice only, the most a client wants to pay per qualified lead.
-- meta_feedback_settings: per client opt-in, off by default. meta_feedback_queue: one row per event, no personal data.
-- The Meta lead id lives only on conversion_events, so erasing an event (consent withdrawn) also erases the id.
-- Run after 013. Idempotent: safe to run more than once.

alter table conversion_events add column if not exists meta_lead_id text
  check (meta_lead_id is null or meta_lead_id ~ '^[1-9][0-9]{14,16}$');

create index if not exists conversion_events_client_meta_lead_idx on conversion_events (client_id, meta_lead_id) where meta_lead_id is not null;

create table if not exists quality_settings (
  client_id                   uuid primary key references clients(id) on delete cascade,
  tenant_id                   uuid not null references tenants(id) on delete cascade,
  max_cost_per_qualified_lead numeric check (max_cost_per_qualified_lead is null or max_cost_per_qualified_lead > 0),
  updated_at                  timestamptz not null default now()
);

create table if not exists meta_feedback_settings (
  client_id            uuid primary key references clients(id) on delete cascade,
  tenant_id            uuid not null references tenants(id) on delete cascade,
  enabled              boolean not null default false,
  dataset_id           text check (dataset_id is null or dataset_id ~ '^[0-9]{5,30}$'),
  external_id          text check (external_id is null or char_length(external_id) <= 40),
  confirmed_by         uuid,
  confirmed_at         timestamptz,
  no_consent_count     integer not null default 0 check (no_consent_count >= 0),
  already_sent_count   integer not null default 0 check (already_sent_count >= 0),
  updated_at           timestamptz not null default now(),
  check (not enabled or (dataset_id is not null and external_id is not null and confirmed_at is not null))
);

create table if not exists meta_feedback_queue (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id) on delete cascade,
  client_id        uuid not null references clients(id) on delete cascade,
  event_name       text not null check (event_name in ('lead','qualified','appointment','sale')),
  dedup_key        text not null check (char_length(dedup_key) between 1 and 200),
  event_time       timestamptz not null,
  status           text not null check (status in ('waiting','sending','sent','skipped','failed','cancelled')),
  reason           text check (reason is null or char_length(reason) <= 40),
  attempts         integer not null default 0 check (attempts >= 0),
  first_attempt_at timestamptz,
  next_attempt_at  timestamptz not null default now(),
  locked_at        timestamptz,
  sent_at          timestamptz,
  created_at       timestamptz not null default now(),
  unique (client_id, event_name, dedup_key)
);

create index if not exists meta_feedback_queue_due_idx on meta_feedback_queue (client_id, status, next_attempt_at);

alter table quality_settings enable row level security;
alter table meta_feedback_settings enable row level security;
alter table meta_feedback_queue enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists quality_settings_select on quality_settings;
create policy quality_settings_select on quality_settings for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists meta_feedback_settings_select on meta_feedback_settings;
create policy meta_feedback_settings_select on meta_feedback_settings for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists meta_feedback_queue_select on meta_feedback_queue;
create policy meta_feedback_queue_select on meta_feedback_queue for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own checks.
revoke insert, update, delete on quality_settings from authenticated;
revoke insert, update, delete on meta_feedback_settings from authenticated;
revoke insert, update, delete on meta_feedback_queue from authenticated;
grant select on quality_settings to authenticated;
grant select on meta_feedback_settings to authenticated;
grant select on meta_feedback_queue to authenticated;
grant select, insert, update, delete on quality_settings to service_role;
grant select, insert, update, delete on meta_feedback_settings to service_role;
grant select, insert, update, delete on meta_feedback_queue to service_role;

-- Counts events that leave no queue row of their own: refused for lack of consent, or repeated after being sent.
create or replace function bump_meta_feedback(p_client uuid, p_reason text)
returns void
language sql
set search_path = public, pg_temp
as $$
  update public.meta_feedback_settings
  set no_consent_count = no_consent_count + (case when p_reason = 'no_consent' then 1 else 0 end),
      already_sent_count = already_sent_count + (case when p_reason = 'already_sent' then 1 else 0 end)
  where client_id = p_client and enabled;
$$;

revoke all on function bump_meta_feedback(uuid, text) from public, anon, authenticated;
grant execute on function bump_meta_feedback(uuid, text) to service_role;
