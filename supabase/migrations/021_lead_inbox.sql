-- Lead inbox: leads from Meta instant forms, kept inside the app.
-- lead_inbox_settings: per client, how long leads are kept and whether results may be shared with Meta (off by default).
-- lead_inbox_forms: which forms are followed and how far each one has been read.
-- inbox_leads: one row per lead. Name, phone, email, answers and the note are encrypted by the web app (AES-256-GCM) before
-- they get here. The key is never in the database. phone_hash is a keyed hash, only good for finding the same number twice.
-- A deleted lead leaves an empty row (Meta's own lead id and the time) until its time is up, so the next read of the form
-- does not bring it back.
-- Run after 017. Idempotent: safe to run more than once.

create table if not exists lead_inbox_settings (
  client_id       uuid primary key references clients(id) on delete cascade,
  tenant_id       uuid not null references tenants(id) on delete cascade,
  keep_days       integer not null default 180 check (keep_days between 30 and 365),
  share_with_meta boolean not null default false,
  confirmed_by    uuid,
  confirmed_at    timestamptz,
  updated_at      timestamptz not null default now(),
  check (not share_with_meta or confirmed_at is not null)
);

create table if not exists lead_inbox_forms (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  external_id   text not null check (external_id ~ '^act_[0-9]{1,30}$'),
  page_id       text not null check (page_id ~ '^[0-9]{5,30}$'),
  page_name     text check (page_name is null or char_length(page_name) <= 200),
  form_id       text not null check (form_id ~ '^[0-9]{5,30}$'),
  form_name     text not null check (char_length(form_name) between 1 and 200),
  following     boolean not null default true,
  -- Everything up to synced_to has been read. cycle_* and next_cursor belong to a reading that is not finished yet.
  synced_to     timestamptz,
  cycle_since   timestamptz,
  cycle_started timestamptz,
  next_cursor   text check (next_cursor is null or char_length(next_cursor) <= 2048),
  due_at        timestamptz not null default now(),
  locked_until  timestamptz not null default '1970-01-01T00:00:00Z',
  last_sync_at  timestamptz,
  last_error    text check (last_error is null or char_length(last_error) <= 40),
  created_at    timestamptz not null default now(),
  unique (client_id, form_id)
);

create index if not exists lead_inbox_forms_due_idx on lead_inbox_forms (due_at) where following;
create index if not exists lead_inbox_forms_form_idx on lead_inbox_forms (form_id);

create table if not exists inbox_leads (
  id              uuid primary key,
  tenant_id       uuid not null references tenants(id) on delete cascade,
  client_id       uuid not null references clients(id) on delete cascade,
  form_id         text not null check (form_id ~ '^[0-9]{5,30}$'),
  meta_lead_id    text not null check (meta_lead_id ~ '^[0-9]{5,20}$'),
  ref             text not null check (ref ~ '^inbox_[0-9a-f]{32}$'),
  created_time    timestamptz not null,
  contact_enc     text check (contact_enc is null or (contact_enc like 'v1.%' and char_length(contact_enc) <= 40000)),
  note_enc        text check (note_enc is null or (note_enc like 'v1.%' and char_length(note_enc) <= 8000)),
  phone_hash      text check (phone_hash is null or phone_hash ~ '^[0-9a-f]{64}$'),
  ad_id           text check (ad_id is null or ad_id ~ '^[0-9]{1,30}$'),
  ad_name         text check (ad_name is null or char_length(ad_name) <= 200),
  adset_id        text check (adset_id is null or adset_id ~ '^[0-9]{1,30}$'),
  campaign_id     text check (campaign_id is null or campaign_id ~ '^[0-9]{1,30}$'),
  status          text not null default 'new' check (status in ('new','called','interested','visit_booked','won','not_useful')),
  status_at       timestamptz not null default now(),
  sale_amount     numeric check (sale_amount is null or sale_amount >= 0),
  -- True while the status still has to be written to conversion_events. The job finishes it if the page could not.
  outcome_pending boolean not null default false,
  -- The person withdrew consent (told by ENTYLO): nothing about this lead goes to Meta any more.
  no_meta         boolean not null default false,
  deleted_at      timestamptz,
  updated_at      timestamptz not null default now(),
  unique (client_id, meta_lead_id),
  check (deleted_at is null or (contact_enc is null and note_enc is null and phone_hash is null))
);

create index if not exists inbox_leads_client_time_idx on inbox_leads (client_id, created_time desc, id desc) where deleted_at is null;
create index if not exists inbox_leads_phone_idx on inbox_leads (client_id, phone_hash) where phone_hash is not null;
create index if not exists inbox_leads_pending_idx on inbox_leads (updated_at) where outcome_pending;
create index if not exists inbox_leads_time_idx on inbox_leads (created_time);

alter table lead_inbox_settings enable row level security;
alter table lead_inbox_forms enable row level security;
alter table inbox_leads enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists lead_inbox_settings_select on lead_inbox_settings;
create policy lead_inbox_settings_select on lead_inbox_settings for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists lead_inbox_forms_select on lead_inbox_forms;
create policy lead_inbox_forms_select on lead_inbox_forms for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- inbox_leads has no member policy at all: the web app reads it with the service role after its own role check.
revoke insert, update, delete on lead_inbox_settings from anon, authenticated;
revoke insert, update, delete on lead_inbox_forms from anon, authenticated;
revoke all on inbox_leads from anon, authenticated;
grant select on lead_inbox_settings to authenticated;
grant select on lead_inbox_forms to authenticated;
grant select, insert, update, delete on lead_inbox_settings to service_role;
grant select, insert, update, delete on lead_inbox_forms to service_role;
grant select, insert, update, delete on inbox_leads to service_role;

create or replace function inbox_lead_counts(p_client uuid)
returns table (status text, n bigint)
language sql
stable
set search_path = public, pg_temp
as $$
  select l.status, count(*) from public.inbox_leads l where l.client_id = p_client and l.deleted_at is null group by l.status;
$$;

-- Deletes one lead (p_lead) or up to p_limit leads of a client, with the results this inbox recorded for them, in one go.
-- Results already sent to Meta cannot be taken back, so their queue rows stay. Returns how many leads were deleted.
create or replace function delete_inbox_leads(p_client uuid, p_lead uuid default null, p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  ids  uuid[];
  keys text[];
begin
  select array_agg(x.id), array_agg(x.ref) into ids, keys from (
    select l.id, l.ref from public.inbox_leads l
    where l.client_id = p_client and l.deleted_at is null and (p_lead is null or l.id = p_lead)
    order by l.created_time limit p_limit for update
  ) x;
  if ids is null then
    return 0;
  end if;
  select array_agg(k || s) into keys from unnest(keys) k, unnest(array['_lead','_qualified','_appointment','_sale']) s;
  delete from public.meta_feedback_queue where client_id = p_client and dedup_key = any(keys) and status = 'waiting';
  perform set_config('app.erase_conversion_event', 'on', true);
  delete from public.conversion_events
    where client_id = p_client and event_name in ('lead','qualified','appointment','sale') and dedup_key = any(keys) and source = 'inbox';
  perform set_config('app.erase_conversion_event', 'off', true);
  update public.inbox_leads
    set contact_enc = null, note_enc = null, phone_hash = null, ad_id = null, ad_name = null, adset_id = null, campaign_id = null,
        status = 'new', sale_amount = null, outcome_pending = false, deleted_at = now(), updated_at = now()
    where id = any(ids);
  return cardinality(ids);
end;
$$;

-- Removes leads that are older than the client's own limit (180 days when nothing was chosen). Returns how many went.
create or replace function purge_inbox_leads(p_limit integer default 5000)
returns integer
language plpgsql
set search_path = public, pg_temp
as $$
declare
  n integer;
begin
  delete from public.inbox_leads where id in (
    select l.id from public.inbox_leads l left join public.lead_inbox_settings s on s.client_id = l.client_id
    where l.created_time < now() - make_interval(days => coalesce(s.keep_days, 180))
    order by l.created_time limit p_limit
  );
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function inbox_lead_counts(uuid) from public, anon, authenticated;
revoke all on function delete_inbox_leads(uuid, uuid, integer) from public, anon, authenticated;
revoke all on function purge_inbox_leads(integer) from public, anon, authenticated;
grant execute on function inbox_lead_counts(uuid) to service_role;
grant execute on function delete_inbox_leads(uuid, uuid, integer) to service_role;
grant execute on function purge_inbox_leads(integer) to service_role;
