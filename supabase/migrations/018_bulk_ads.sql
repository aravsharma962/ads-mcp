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
