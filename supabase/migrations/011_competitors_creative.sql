-- Competitor intelligence and Creative studio.
-- competitors: public pages the agency watches. competitor_observations: what we saw, when (append-only, never edited).
-- creative_assets: copy and briefs with versions (an edit adds a new row, old versions stay).
-- Idempotent: safe to run more than once.
create table if not exists competitors (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  client_id   uuid not null references clients(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 120),
  url         text not null check (char_length(url) between 8 and 2000),
  notes       text check (notes is null or char_length(notes) <= 1000),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  deleted_at  timestamptz
);

-- One live row per client and address. A deleted row does not block adding the address again.
create unique index if not exists competitors_client_url_uq on competitors (client_id, url) where deleted_at is null;
create index if not exists competitors_client_idx on competitors (client_id, created_at desc);

create table if not exists competitor_observations (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id) on delete cascade,
  client_id          uuid not null references clients(id) on delete cascade,
  competitor_id      uuid not null references competitors(id) on delete cascade,
  observed_at        timestamptz not null,
  source             text not null check (source in ('landing_page','ad_manual','note')),
  url                text,
  facts              jsonb not null default '[]'::jsonb,
  hypotheses         jsonb not null default '[]'::jsonb,
  recommended_tests  jsonb not null default '[]'::jsonb,
  unknowns           jsonb not null default '[]'::jsonb,
  limitations        text not null default '',
  ai_status          text not null default 'not_configured' check (ai_status in ('ok','not_configured','failed','not_used')),
  raw_excerpt        text check (raw_excerpt is null or char_length(raw_excerpt) <= 4000),
  created_by         uuid,
  created_at         timestamptz not null default now()
);

create index if not exists competitor_observations_comp_idx on competitor_observations (competitor_id, observed_at desc);
create index if not exists competitor_observations_client_day_idx on competitor_observations (client_id, created_at desc);

create table if not exists creative_assets (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  root_id       uuid not null,
  parent_id     uuid references creative_assets(id) on delete set null,
  version       int  not null default 1 check (version >= 1),
  kind          text not null check (kind in ('headline','primary_text','cta','hook','video_brief','image_brief')),
  content       text not null check (char_length(content) between 1 and 5000),
  angle         text check (angle is null or char_length(angle) <= 200),
  status        text not null default 'draft' check (status in ('draft','approved','retired')),
  ad_id         text,
  policy_flags  jsonb not null default '[]'::jsonb,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (root_id, version)
);

create index if not exists creative_assets_client_idx on creative_assets (client_id, created_at desc);
create index if not exists creative_assets_root_idx on creative_assets (root_id, version);

alter table competitors enable row level security;
alter table competitor_observations enable row level security;
alter table creative_assets enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists competitors_select on competitors;
create policy competitors_select on competitors for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists competitor_observations_select on competitor_observations;
create policy competitor_observations_select on competitor_observations for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists creative_assets_select on creative_assets;
create policy creative_assets_select on creative_assets for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own role check.
revoke insert, update, delete on competitors from authenticated;
revoke insert, update, delete on competitor_observations from authenticated;
revoke insert, update, delete on creative_assets from authenticated;
grant select on competitors to authenticated;
grant select on competitor_observations to authenticated;
grant select on creative_assets to authenticated;
grant select, insert, update, delete on competitors to service_role;
grant select, insert, update on competitor_observations to service_role;
grant select, insert, update, delete on creative_assets to service_role;

-- Observations are a record of what was seen at one time: they are never edited.
create or replace function competitor_observations_guard() returns trigger as $$
begin
  raise exception 'competitor_observations rows cannot be edited';
end;
$$ language plpgsql;

drop trigger if exists competitor_observations_guard_trg on competitor_observations;
create trigger competitor_observations_guard_trg before update on competitor_observations
  for each row execute function competitor_observations_guard();

-- An older version of a creative asset keeps its text for good. Only status and updated_at may change.
create or replace function creative_assets_guard() returns trigger as $$
begin
  if new.content is distinct from old.content
     or new.kind is distinct from old.kind
     or new.root_id is distinct from old.root_id
     or new.version is distinct from old.version
     or new.client_id is distinct from old.client_id
     or new.tenant_id is distinct from old.tenant_id then
    raise exception 'creative_assets content cannot be changed; add a new version instead';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists creative_assets_guard_trg on creative_assets;
create trigger creative_assets_guard_trg before update on creative_assets
  for each row execute function creative_assets_guard();
