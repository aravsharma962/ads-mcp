-- Phase 2 database updates 018 to 022 in one file, in the right order. Safe to run again. Needs 001 to 017 first.
-- Supabase > SQL Editor > New query > paste everything > Run.

-- ===== 018_bulk_ads.sql =====
-- Bulk ads: one plan (pictures x texts) and the small steps that build it in Meta, always paused.
-- Needs 016 only for library pictures. Additive and safe to run more than once.

create table if not exists bulk_jobs (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  name          text not null default '' check (char_length(name) <= 200),
  status        text not null default 'draft' check (status in ('draft','running','stopped','done','cancelled')),
  -- What the owner filled in. Frozen by the trigger below once the job has been started.
  plan          jsonb not null check (pg_column_size(plan) <= 200000),
  account       text check (account is null or account ~ '^act_[0-9]{1,30}$'),
  campaign_id   text check (campaign_id is null or campaign_id ~ '^[0-9]{5,30}$'),
  ad_set_id     text check (ad_set_id is null or ad_set_id ~ '^[0-9]{5,30}$'),
  ads_total     integer not null default 0 check (ads_total between 0 and 50),
  ads_done      integer not null default 0 check (ads_done >= 0),
  -- Failures in a row. Three stop the job.
  fail_streak   integer not null default 0 check (fail_streak >= 0),
  stop_reason   text check (stop_reason is null or char_length(stop_reason) <= 500),
  -- When the campaign builder last answered.
  warm_at       timestamptz,
  created_by    uuid,
  started_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  started_at    timestamptz,
  unique (id, client_id)
);
create index if not exists bulk_jobs_client_idx on bulk_jobs (client_id, created_at desc);

-- One row is one single request to Meta: a picture upload, the campaign, the ad set, a creative or an ad.
create table if not exists bulk_items (
  id           uuid primary key default gen_random_uuid(),
  tenant_id    uuid not null references tenants(id) on delete cascade,
  client_id    uuid not null references clients(id) on delete cascade,
  job_id       uuid not null,
  position     integer not null check (position >= 0),
  kind         text not null check (kind in ('image','campaign','adset','creative','ad')),
  -- 'video' is reserved: the app accepts only 'image' today.
  media_kind   text not null default 'image' check (media_kind in ('image','video')),
  picture_no   integer check (picture_no is null or picture_no between 1 and 10),
  text_no      integer check (text_no is null or text_no between 1 and 5),
  name         text not null check (char_length(name) between 1 and 200),
  -- 'check' = sent, but no clear answer came back. A person must look in Meta; it is never sent again by itself.
  status       text not null default 'pending' check (status in ('pending','working','done','failed','check','cancelled')),
  -- The id Meta gave back; for a picture, its hash.
  meta_id      text check (meta_id is null or meta_id ~ '^[0-9A-Za-z]{5,128}$'),
  -- True for a campaign or ad set that an earlier run had already made.
  reused       boolean not null default false,
  error        text check (error is null or char_length(error) <= 500),
  claim_id     uuid,
  claimed_at   timestamptz,
  finished_at  timestamptz,
  created_at   timestamptz not null default now(),
  unique (job_id, position),
  check (status <> 'done' or meta_id is not null),
  foreign key (job_id, client_id) references bulk_jobs (id, client_id) on delete cascade
);
-- At most one request to Meta at a time per job, whatever the number of open tabs.
create unique index if not exists bulk_items_one_working_uq on bulk_items (job_id) where status = 'working';

alter table bulk_jobs enable row level security;
alter table bulk_items enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists bulk_jobs_select on bulk_jobs;
create policy bulk_jobs_select on bulk_jobs for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists bulk_items_select on bulk_items;
create policy bulk_items_select on bulk_items for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own owner check.
revoke insert, update, delete on bulk_jobs from anon, authenticated;
revoke insert, update, delete on bulk_items from anon, authenticated;
grant select on bulk_jobs to authenticated;
grant select on bulk_items to authenticated;
grant select, insert, update, delete on bulk_jobs to service_role;
grant select, insert, update, delete on bulk_items to service_role;

-- A started plan and a finished step never change.
create or replace function bulk_jobs_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if new.tenant_id is distinct from old.tenant_id or new.client_id is distinct from old.client_id then
    raise exception 'bulk_jobs owner cannot be changed';
  end if;
  if old.status <> 'draft' and new.plan is distinct from old.plan then
    raise exception 'bulk_jobs plan cannot be changed after the start';
  end if;
  return new;
end;
$$;
drop trigger if exists bulk_jobs_guard_trg on bulk_jobs;
create trigger bulk_jobs_guard_trg before update on bulk_jobs for each row execute function bulk_jobs_guard();

create or replace function bulk_items_guard() returns trigger
language plpgsql set search_path = public, pg_temp as $$
begin
  if old.status = 'done' then
    raise exception 'bulk_items row is final';
  end if;
  return new;
end;
$$;
drop trigger if exists bulk_items_guard_trg on bulk_items;
create trigger bulk_items_guard_trg before update on bulk_items for each row execute function bulk_items_guard();


-- ===== 019_creative_videos.sql =====
-- Private video library for ads, and which video was sent to which ad account. Needs 016.
-- Additive and safe to run more than once.

create table if not exists creative_videos (
  id                uuid primary key default gen_random_uuid(),
  tenant_id         uuid not null references tenants(id) on delete cascade,
  client_id         uuid not null references clients(id) on delete cascade,
  -- 'removed' rows, and uploads that never finished, are deleted by the clean-up once their upload link has run out.
  status            text not null default 'uploading' check (status in ('uploading','ready','removed')),
  label             text not null default '' check (char_length(label) <= 80),
  storage_path      text not null unique check (char_length(storage_path) <= 200),
  mime              text not null check (mime in ('video/mp4','video/quicktime')),
  bytes             integer not null check (bytes between 1 and 52428800),
  -- Read in the browser. Only used for advice, never trusted.
  duration_seconds  numeric(8,2) check (duration_seconds is null or duration_seconds > 0),
  width             integer check (width is null or width between 1 and 20000),
  height            integer check (height is null or height between 1 and 20000),
  cover_image_id    uuid references creative_images(id) on delete set null,
  created_by        uuid,
  created_at        timestamptz not null default now(),
  unique (id, client_id)
);
create index if not exists creative_videos_client_idx on creative_videos (client_id, created_at desc);
create index if not exists creative_videos_created_idx on creative_videos (created_at) where status <> 'ready';

-- One row per video and ad account, so a video is sent to Meta once and only ids from here are ever used in an ad.
create table if not exists creative_video_sends (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants(id) on delete cascade,
  client_id      uuid not null references clients(id) on delete cascade,
  video_id       uuid not null,
  account        text not null check (account ~ '^act_[0-9]{1,30}$'),
  meta_video_id  text check (meta_video_id is null or meta_video_id ~ '^[0-9]{5,30}$'),
  status         text not null check (status in ('sending','processing','ready','failed','unknown')),
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (video_id, account),
  foreign key (video_id, client_id) references creative_videos (id, client_id) on delete cascade
);
create index if not exists creative_video_sends_client_idx on creative_video_sends (client_id);

alter table creative_videos enable row level security;
alter table creative_video_sends enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists creative_videos_select on creative_videos;
create policy creative_videos_select on creative_videos for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists creative_video_sends_select on creative_video_sends;
create policy creative_video_sends_select on creative_video_sends for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own role check.
revoke insert, update, delete on creative_videos from authenticated;
revoke insert, update, delete on creative_video_sends from authenticated;
grant select on creative_videos to authenticated;
grant select on creative_video_sends to authenticated;
grant select, insert, update, delete on creative_videos to service_role;
grant select, insert, update, delete on creative_video_sends to service_role;

-- At most 20 videos and 300 MB per client, unfinished uploads included. Same numbers as web/src/lib/video/types.ts.
-- The lock makes two uploads started at the same moment run one after the other.
create or replace function creative_videos_limit() returns trigger as $$
declare
  n integer;
  total bigint;
begin
  perform pg_advisory_xact_lock(hashtextextended('creative_videos:' || new.client_id::text, 0));
  select count(*), coalesce(sum(v.bytes), 0) into n, total
    from public.creative_videos v where v.client_id = new.client_id and v.status <> 'removed';
  if n >= 20 or total + new.bytes > 314572800 then
    raise exception 'video limit reached';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists creative_videos_limit_trg on creative_videos;
create trigger creative_videos_limit_trg before insert on creative_videos
  for each row execute function creative_videos_limit();

-- Private file storage, 50 MB per file. There is no policy on storage.objects for it: files are reached only through
-- short links the web app makes after its own checks.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('creative-videos', 'creative-videos', false, 52428800, array['video/mp4','video/quicktime'])
  on conflict (id) do nothing;
-- If the bucket was made by hand and left public, close it.
update storage.buckets set public = false where id = 'creative-videos' and public;


-- ===== 020_overview_alerts.sql =====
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


-- ===== 021_lead_inbox.sql =====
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


-- ===== 022_google_ads.sql =====
-- Google Ads, read only: one Google login per agency, and the Google Ads accounts linked to each client.
-- google_connections: the encrypted Google refresh token. Kept apart from ad_connections on purpose, so code that
--   reads Meta tokens can never pick up a Google one. No member can read this table.
-- google_oauth_states: one short-lived row per press of "Connect Google Ads". It is deleted when it is used.
-- client_accounts: linked accounts are rows with platform 'google' (the 10-digit customer ID, no dashes).
-- Idempotent: safe to run more than once.

create table if not exists google_connections (
  tenant_id    uuid primary key references tenants(id) on delete cascade,
  refresh_enc  text not null check (char_length(refresh_enc) <= 8000),
  connected_at timestamptz not null default now()
);

create table if not exists google_oauth_states (
  state_hash text primary key check (state_hash ~ '^[0-9a-f]{64}$'),
  tenant_id  uuid not null references tenants(id) on delete cascade,
  client_id  uuid not null references clients(id) on delete cascade,
  user_id    uuid not null,
  expires_at timestamptz not null
);

create index if not exists google_oauth_states_expires_idx on google_oauth_states (expires_at);

alter table client_accounts add column if not exists login_customer_id text;
alter table client_accounts add column if not exists account_name text;
alter table client_accounts add column if not exists account_currency text;

alter table client_accounts drop constraint if exists client_accounts_google_check;
alter table client_accounts add constraint client_accounts_google_check check (
  platform <> 'google' or (external_id ~ '^[0-9]{10}$' and (login_customer_id is null or login_customer_id ~ '^[0-9]{10}$'))
);

alter table google_connections enable row level security;
alter table google_oauth_states enable row level security;

-- No policy for members: the hub and the web server use the service role after their own checks.
revoke all on google_connections from anon, authenticated;
revoke all on google_oauth_states from anon, authenticated;
grant select, insert, update, delete on google_connections to service_role;
grant select, insert, update, delete on google_oauth_states to service_role;

