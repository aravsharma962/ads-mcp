-- All database updates 008 to 017 in one file, in the right order. Safe to run again.
-- Supabase > SQL Editor > New query > paste everything > Run.

-- ===== 008_decisions.sql =====
-- Approvals: a proposed change (pause / raise budget) that an owner must approve before it can run.
-- What was approved (payload, hash, ad, kind) can never change, and finished rows can never change or be deleted.
-- Idempotent: safe to run more than once.
create table if not exists decisions (
  id              uuid primary key default gen_random_uuid(),
  tenant_id       uuid not null references tenants(id) on delete cascade,
  client_id       uuid not null references clients(id) on delete cascade,
  created_by      uuid,
  created_at      timestamptz not null default now(),
  kind            text not null check (kind in ('pause','scale')),
  ad_id           text not null,
  ad_name         text,
  payload         jsonb not null,
  payload_hash    text not null,
  status          text not null default 'pending' check (status in ('pending','approved','executing','executed','rejected','expired','failed','blocked')),
  expires_at      timestamptz not null,
  approved_by     uuid,
  approved_at     timestamptz,
  rejected_by     uuid,
  rejected_at     timestamptz,
  reject_reason   text,
  executed_at     timestamptz,
  result          jsonb,
  error           text,
  idempotency_key text not null,
  policy_version  text not null,
  confidence      text,
  unique (client_id, idempotency_key)
);

create index if not exists decisions_client_created_idx on decisions (client_id, created_at desc);

-- At most one open proposal per ad and kind: stops duplicates from double clicks and repeated audits.
create unique index if not exists decisions_open_uq on decisions (client_id, ad_id, kind) where status in ('pending','approved','executing');

alter table decisions enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists decisions_select on decisions;
create policy decisions_select on decisions for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own owner check.
revoke insert, update, delete on decisions from authenticated;
grant select on decisions to authenticated;
grant select, insert, update, delete on decisions to service_role;

-- Immutability: no deletes, no edits to finished rows, and the approved content never changes on any row.
create or replace function decisions_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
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

drop trigger if exists decisions_guard_trg on decisions;
create trigger decisions_guard_trg before update or delete on decisions
  for each row execute function decisions_guard();


-- ===== 009_profile_roles.sql =====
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


-- ===== 010_brain.sql =====
-- Marketing Brain: sources, searchable chunks (keyword + optional vector), reviewed before they can be cited.
-- Tenant isolation everywhere. The web app writes with the service role after its own role check.
-- Idempotent: safe to run more than once.
create extension if not exists vector;

create table if not exists brain_sources (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid references clients(id) on delete cascade,   -- null = visible to every client of the agency
  collection    text not null check (collection in ('algorithm','performance_marketing','consumer_psychology','creative','competitor','conversion','experience')),
  title         text not null,
  kind          text not null check (kind in ('text','url','csv')),
  original_url  text,
  author        text,
  published_at  timestamptz,
  retrieved_at  timestamptz not null default now(),
  content_hash  text not null,
  version       int not null default 1,
  rights        text,
  review_status text not null default 'pending' check (review_status in ('pending','approved','rejected')),
  status        text not null default 'processing' check (status in ('processing','ready','failed')),
  error         text,
  chunk_count   int not null default 0,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  deleted_at    timestamptz
);

create index if not exists brain_sources_tenant_client_idx on brain_sources (tenant_id, client_id, created_at desc);

-- The same text cannot be added twice in the same scope (tenant-wide or one client) while it is not deleted.
create unique index if not exists brain_sources_dedupe_uq
  on brain_sources (tenant_id, coalesce(client_id, '00000000-0000-0000-0000-000000000000'::uuid), content_hash)
  where deleted_at is null;

create table if not exists brain_chunks (
  id         uuid primary key default gen_random_uuid(),
  source_id  uuid not null references brain_sources(id) on delete cascade,
  tenant_id  uuid not null references tenants(id) on delete cascade,
  client_id  uuid references clients(id) on delete cascade,
  ord        int not null,
  content    text not null,
  tokens     int not null default 0,
  embedding  vector(1536),
  tsv        tsvector generated always as (to_tsvector('simple', content)) stored,
  unique (source_id, ord)
);

create index if not exists brain_chunks_tenant_client_idx on brain_chunks (tenant_id, client_id);
create index if not exists brain_chunks_tsv_idx on brain_chunks using gin (tsv);

-- Vector index is a speed-up only. If the server's pgvector version cannot build it, search still works.
do $$
begin
  create index if not exists brain_chunks_embedding_idx on brain_chunks using hnsw (embedding vector_cosine_ops);
exception when others then
  raise notice 'skipping vector index: %', sqlerrm;
end
$$;

alter table brain_sources enable row level security;
alter table brain_chunks enable row level security;

drop policy if exists brain_sources_select on brain_sources;
create policy brain_sources_select on brain_sources for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists brain_chunks_select on brain_chunks;
create policy brain_chunks_select on brain_chunks for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

revoke insert, update, delete on brain_sources from authenticated;
revoke insert, update, delete on brain_chunks from authenticated;
grant select on brain_sources to authenticated;
grant select on brain_chunks to authenticated;
grant select, insert, update, delete on brain_sources to service_role;
grant select, insert, update, delete on brain_chunks to service_role;

-- Retrieval. Both functions filter by tenant themselves and only return chunks of approved, ready, not deleted sources.
create or replace function match_brain_chunks(p_tenant uuid, p_client uuid, p_embedding vector(1536), p_limit int default 8)
returns table (chunk_id uuid, source_id uuid, tenant_id uuid, client_id uuid, ord int, content text, score float8,
               title text, original_url text, author text, published_at timestamptz, retrieved_at timestamptz,
               version int, collection text, review_status text)
language sql stable security invoker
as $$
  select c.id, c.source_id, c.tenant_id, c.client_id, c.ord, c.content, (1 - (c.embedding <=> p_embedding))::float8,
         s.title, s.original_url, s.author, s.published_at, s.retrieved_at, s.version, s.collection, s.review_status
  from brain_chunks c
  join brain_sources s on s.id = c.source_id
  where c.tenant_id = p_tenant and s.tenant_id = p_tenant
    and (c.client_id is null or c.client_id = p_client)
    and (s.client_id is null or s.client_id = p_client)
    and s.deleted_at is null and s.review_status = 'approved' and s.status = 'ready'
    and c.embedding is not null
  order by c.embedding <=> p_embedding
  limit least(greatest(coalesce(p_limit, 8), 1), 50)
$$;

create or replace function search_brain_chunks(p_tenant uuid, p_client uuid, p_query text, p_limit int default 8)
returns table (chunk_id uuid, source_id uuid, tenant_id uuid, client_id uuid, ord int, content text, score float8,
               title text, original_url text, author text, published_at timestamptz, retrieved_at timestamptz,
               version int, collection text, review_status text)
language sql stable security invoker
as $$
  select c.id, c.source_id, c.tenant_id, c.client_id, c.ord, c.content,
         ts_rank_cd(c.tsv, websearch_to_tsquery('simple', p_query))::float8,
         s.title, s.original_url, s.author, s.published_at, s.retrieved_at, s.version, s.collection, s.review_status
  from brain_chunks c
  join brain_sources s on s.id = c.source_id
  where c.tenant_id = p_tenant and s.tenant_id = p_tenant
    and (c.client_id is null or c.client_id = p_client)
    and (s.client_id is null or s.client_id = p_client)
    and s.deleted_at is null and s.review_status = 'approved' and s.status = 'ready'
    and c.tsv @@ websearch_to_tsquery('simple', p_query)
  order by 7 desc
  limit least(greatest(coalesce(p_limit, 8), 1), 50)
$$;

revoke all on function match_brain_chunks(uuid, uuid, vector, int) from public, anon, authenticated;
revoke all on function search_brain_chunks(uuid, uuid, text, int) from public, anon, authenticated;
grant execute on function match_brain_chunks(uuid, uuid, vector, int) to service_role;
grant execute on function search_brain_chunks(uuid, uuid, text, int) to service_role;


-- ===== 011_competitors_creative.sql =====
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


-- ===== 012_growth_experiments.sql =====
-- Growth goals, experiments, outcomes and playbook lessons.
-- Goals and outcomes are append-only. Finished experiments and decided lessons never change. Nothing is ever deleted.
-- Tenant lessons stay private: there is no global table and no cross-tenant policy.
-- Idempotent: safe to run more than once.

create table if not exists growth_goals (
  id                 uuid primary key default gen_random_uuid(),
  tenant_id          uuid not null references tenants(id) on delete cascade,
  client_id          uuid not null references clients(id) on delete cascade,
  version            int  not null check (version >= 1),
  multiplier         int  not null check (multiplier in (2,5,10,20)),
  objective          text not null check (objective in ('qualified_leads','sales','revenue','profit')),
  horizon_days       int  not null check (horizon_days between 7 and 365),
  baseline           jsonb not null default '{}'::jsonb,
  max_spend          numeric not null check (max_spend > 0),
  target_cpa         numeric check (target_cpa is null or target_cpa > 0),
  min_roas           numeric check (min_roas is null or min_roas > 0),
  risk               text not null check (risk in ('low','medium','high')),
  capacity_per_month numeric check (capacity_per_month is null or capacity_per_month > 0),
  created_by         uuid,
  created_at         timestamptz not null default now(),
  unique (client_id, version)
);
create index if not exists growth_goals_client_idx on growth_goals (client_id, version desc);

create table if not exists experiments (
  id                      uuid primary key default gen_random_uuid(),
  tenant_id               uuid not null references tenants(id) on delete cascade,
  client_id               uuid not null references clients(id) on delete cascade,
  name                    text not null,
  hypothesis              text not null default '',
  primary_metric          text not null default '',
  guardrails              jsonb not null default '[]'::jsonb,
  treatment               jsonb not null default '{}'::jsonb,
  baseline                jsonb not null default '{}'::jsonb,
  scope_ids               text[] not null default '{}',
  attribution_window_days int  not null default 7 check (attribution_window_days between 0 and 90),
  min_sample              int  not null default 0 check (min_sample >= 0),
  duration_days           int  not null default 0 check (duration_days >= 0 and duration_days <= 365),
  stopping_rules          text not null default '',
  start_date              date,
  status                  text not null default 'draft' check (status in ('draft','running','concluded','cancelled')),
  created_by              uuid,
  created_at              timestamptz not null default now(),
  concluded_at            timestamptz
);
create index if not exists experiments_client_idx on experiments (client_id, created_at desc);

create table if not exists experiment_outcomes (
  id            uuid primary key default gen_random_uuid(),
  experiment_id uuid not null references experiments(id) on delete cascade,
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  recorded_at   timestamptz not null default now(),
  control       jsonb not null,
  treatment     jsonb not null,
  analysis      jsonb not null,
  verdict       text not null check (verdict in ('positive','negative','inconclusive')),
  notes         text,
  recorded_by   uuid
);
create index if not exists experiment_outcomes_exp_idx on experiment_outcomes (experiment_id, recorded_at desc);

create table if not exists playbook_lessons (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  experiment_id uuid not null references experiments(id) on delete cascade,
  lesson        text not null,
  verdict       text not null check (verdict in ('positive','negative','inconclusive')),
  status        text not null default 'proposed' check (status in ('proposed','promoted','rejected')),
  version       int  check (version is null or version >= 1),
  proposed_by   uuid,
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  created_at    timestamptz not null default now()
);
create index if not exists playbook_lessons_client_idx on playbook_lessons (client_id, created_at desc);
-- The playbook version is the number of the promotion: unique per client, only on promoted lessons.
create unique index if not exists playbook_lessons_version_uq on playbook_lessons (client_id, version) where version is not null;
-- One lesson per experiment outcome is enough; stops double clicks from filing it twice.
create unique index if not exists playbook_lessons_exp_uq on playbook_lessons (experiment_id) where status in ('proposed','promoted');

alter table growth_goals enable row level security;
alter table experiments enable row level security;
alter table experiment_outcomes enable row level security;
alter table playbook_lessons enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists growth_goals_select on growth_goals;
create policy growth_goals_select on growth_goals for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists experiments_select on experiments;
create policy experiments_select on experiments for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists experiment_outcomes_select on experiment_outcomes;
create policy experiment_outcomes_select on experiment_outcomes for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists playbook_lessons_select on playbook_lessons;
create policy playbook_lessons_select on playbook_lessons for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own role check.
revoke insert, update, delete on growth_goals from authenticated;
revoke insert, update, delete on experiments from authenticated;
revoke insert, update, delete on experiment_outcomes from authenticated;
revoke insert, update, delete on playbook_lessons from authenticated;
grant select on growth_goals to authenticated;
grant select on experiments to authenticated;
grant select on experiment_outcomes to authenticated;
grant select on playbook_lessons to authenticated;
grant select, insert, update, delete on growth_goals to service_role;
grant select, insert, update, delete on experiments to service_role;
grant select, insert, update, delete on experiment_outcomes to service_role;
grant select, insert, update, delete on playbook_lessons to service_role;

-- Goals and outcomes are append-only. A direct delete is refused; only the automatic clean-up when a client,
-- experiment or tenant is deleted (trigger depth above 1) may remove rows, so privacy deletion still works.
create or replace function append_only_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' and pg_trigger_depth() > 1 then
    return old;
  end if;
  raise exception '% rows are append-only', tg_table_name;
end;
$$ language plpgsql;

drop trigger if exists growth_goals_append_only on growth_goals;
create trigger growth_goals_append_only before update or delete on growth_goals
  for each row execute function append_only_guard();
drop trigger if exists experiment_outcomes_append_only on experiment_outcomes;
create trigger experiment_outcomes_append_only before update or delete on experiment_outcomes
  for each row execute function append_only_guard();

-- Experiments: never deleted, finished ones are final, owner and creation facts never change.
create or replace function experiments_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;          -- cascade from a client or tenant delete
    end if;
    raise exception 'experiments rows cannot be deleted';
  end if;
  if old.status in ('concluded','cancelled') then
    raise exception 'experiments row is final (status %)', old.status;
  end if;
  if new.tenant_id is distinct from old.tenant_id
     or new.client_id is distinct from old.client_id
     or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'experiments owner and creation facts cannot be changed';
  end if;
  if old.status = 'running' and new.status = 'draft' then
    raise exception 'a running experiment cannot go back to draft';
  end if;
  if old.status = 'running' and (new.hypothesis is distinct from old.hypothesis
     or new.primary_metric is distinct from old.primary_metric
     or new.scope_ids is distinct from old.scope_ids
     or new.start_date is distinct from old.start_date) then
    raise exception 'a running experiment definition cannot be changed';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists experiments_guard_trg on experiments;
create trigger experiments_guard_trg before update or delete on experiments
  for each row execute function experiments_guard();

-- Lessons: never deleted; once promoted or rejected they are final; the text and source never change.
create or replace function playbook_lessons_guard() returns trigger as $$
begin
  if tg_op = 'DELETE' then
    if pg_trigger_depth() > 1 then
      return old;          -- cascade from a client, experiment or tenant delete
    end if;
    raise exception 'playbook_lessons rows cannot be deleted';
  end if;
  if old.status in ('promoted','rejected') then
    raise exception 'playbook_lessons row is final (status %)', old.status;
  end if;
  if new.lesson is distinct from old.lesson
     or new.verdict is distinct from old.verdict
     or new.experiment_id is distinct from old.experiment_id
     or new.client_id is distinct from old.client_id
     or new.tenant_id is distinct from old.tenant_id then
    raise exception 'playbook_lessons text, source and owner cannot be changed';
  end if;
  return new;
end;
$$ language plpgsql;

drop trigger if exists playbook_lessons_guard_trg on playbook_lessons;
create trigger playbook_lessons_guard_trg before update or delete on playbook_lessons
  for each row execute function playbook_lessons_guard();


-- ===== 013_revenue_plans.sql =====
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


-- ===== 014_lead_quality.sql =====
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


-- ===== 015_reports.sql =====
-- Client reports: agency branding, read-only share links, daily summaries and the optional outgoing webhook.
-- report_branding: name, colour, logo and contact line shown on reports only.
-- report_links: a frozen report behind a random link. Only the SHA-256 of the token is stored, never the token.
-- daily_summaries: one short text per client per day.
-- report_webhooks: where an agency wants daily summaries sent (the signing secret is derived from a master key, never stored).
-- Idempotent: safe to run more than once.

create table if not exists report_branding (
  tenant_id    uuid primary key references tenants(id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) <= 80),
  accent       text check (accent is null or accent ~ '^#[0-9a-f]{6}$'),
  logo_mime    text check (logo_mime is null or logo_mime in ('image/png','image/jpeg','image/webp')),
  logo_base64  text check (logo_base64 is null or char_length(logo_base64) <= 280000),
  contact_line text check (contact_line is null or char_length(contact_line) <= 160),
  updated_at   timestamptz not null default now()
);

create table if not exists report_settings (
  client_id     uuid primary key references clients(id) on delete cascade,
  tenant_id     uuid not null references tenants(id) on delete cascade,
  daily_enabled boolean not null default false,
  language      text not null default 'hinglish' check (language in ('hinglish','english')),
  updated_at    timestamptz not null default now()
);

create table if not exists report_links (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  client_id   uuid not null references clients(id) on delete cascade,
  token_hash  text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  snapshot    jsonb,
  period_from date not null,
  period_to   date not null,
  created_by  uuid,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  revoked_at  timestamptz
);

create index if not exists report_links_client_created_idx on report_links (client_id, created_at desc);

create table if not exists daily_summaries (
  id               uuid primary key default gen_random_uuid(),
  tenant_id        uuid not null references tenants(id) on delete cascade,
  client_id        uuid not null references clients(id) on delete cascade,
  day              date not null,
  language         text not null check (language in ('hinglish','english')),
  body             text not null check (char_length(body) between 1 and 2000),
  webhook_status   text not null default 'off' check (webhook_status in ('off','pending','sending','sent','failed')),
  webhook_attempts integer not null default 0 check (webhook_attempts >= 0),
  webhook_at       timestamptz,
  created_at       timestamptz not null default now(),
  unique (client_id, day)
);

create table if not exists report_webhooks (
  tenant_id      uuid primary key references tenants(id) on delete cascade,
  url            text check (url is null or (url like 'https://%' and char_length(url) <= 2000)),
  enabled        boolean not null default false,
  secret_version integer not null default 1 check (secret_version >= 1),
  updated_at     timestamptz not null default now()
);

alter table report_branding enable row level security;
alter table report_settings enable row level security;
alter table report_links enable row level security;
alter table daily_summaries enable row level security;
alter table report_webhooks enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists report_branding_select on report_branding;
create policy report_branding_select on report_branding for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists report_settings_select on report_settings;
create policy report_settings_select on report_settings for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

drop policy if exists daily_summaries_select on daily_summaries;
create policy daily_summaries_select on daily_summaries for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- report_links (token hashes) and report_webhooks (the address may contain a key) have no member policy at all:
-- the web app reads them with the service role after its own owner check.

revoke insert, update, delete on report_branding from anon, authenticated;
revoke insert, update, delete on report_settings from anon, authenticated;
revoke insert, update, delete on daily_summaries from anon, authenticated;
revoke all on report_links from anon, authenticated;
revoke all on report_webhooks from anon, authenticated;
grant select on report_branding to authenticated;
grant select on report_settings to authenticated;
grant select on daily_summaries to authenticated;
grant select, insert, update, delete on report_branding to service_role;
grant select, insert, update, delete on report_settings to service_role;
grant select, insert, update, delete on report_links to service_role;
grant select, insert, update, delete on daily_summaries to service_role;
grant select, insert, update, delete on report_webhooks to service_role;

-- At most 10 working links per client. The lock makes two clicks at the same moment wait for each other.
create or replace function report_links_limit() returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended('report_links:' || new.client_id::text, 0));
  if (select count(*) from public.report_links where client_id = new.client_id and revoked_at is null and expires_at > now()) >= 10 then
    raise exception 'report_links_limit';
  end if;
  return new;
end;
$$;

drop trigger if exists report_links_limit_trg on report_links;
create trigger report_links_limit_trg before insert on report_links
  for each row execute function report_links_limit();


-- ===== 016_creative_images.sql =====
-- Creative concepts, the ads linked to them, the private image library, and ads pasted from the Meta Ad Library.
-- Needs 011. Additive and safe to run more than once.

-- One concept is one whole ad idea. Its text is never edited: a changed idea is saved as a new concept.
create table if not exists creative_concepts (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  set_id        uuid not null,
  source        text not null check (source in ('ai','manual')),
  language      text not null check (language in ('en','hi','hinglish')),
  angle         text not null check (char_length(angle) between 1 and 200),
  audience      text not null check (char_length(audience) between 1 and 300),
  hook          text not null check (char_length(hook) between 1 and 200),
  primary_text  text not null check (char_length(primary_text) between 1 and 1000),
  headline      text not null check (char_length(headline) between 1 and 80),
  cta           text not null check (char_length(cta) between 1 and 40),
  image_idea    text not null default '' check (char_length(image_idea) <= 800),
  reel_script   text not null default '' check (char_length(reel_script) <= 1500),
  policy_flags  jsonb not null default '[]'::jsonb,
  created_by    uuid,
  created_at    timestamptz not null default now(),
  archived_at   timestamptz,
  unique (id, client_id)
);
create index if not exists creative_concepts_client_idx on creative_concepts (client_id, created_at desc);

-- Which concept an ad in Meta was made from. A person links them. An ad belongs to one concept.
create table if not exists creative_concept_ads (
  id          uuid primary key default gen_random_uuid(),
  tenant_id   uuid not null references tenants(id) on delete cascade,
  client_id   uuid not null references clients(id) on delete cascade,
  concept_id  uuid not null,
  ad_id       text not null check (ad_id ~ '^[0-9]{5,30}$'),
  created_by  uuid,
  created_at  timestamptz not null default now(),
  unique (client_id, ad_id),
  foreign key (concept_id, client_id) references creative_concepts (id, client_id) on delete cascade
);
create index if not exists creative_concept_ads_concept_idx on creative_concept_ads (concept_id);

create table if not exists creative_images (
  id            uuid primary key default gen_random_uuid(),
  tenant_id     uuid not null references tenants(id) on delete cascade,
  client_id     uuid not null references clients(id) on delete cascade,
  source        text not null check (source in ('generated','uploaded','composed')),
  storage_path  text not null unique check (char_length(storage_path) <= 200),
  mime          text not null check (mime in ('image/png','image/jpeg','image/webp')),
  bytes         integer not null check (bytes > 0),
  prompt        text check (prompt is null or char_length(prompt) <= 1000),
  created_by    uuid,
  created_at    timestamptz not null default now(),
  deleted_at    timestamptz
);
create index if not exists creative_images_client_idx on creative_images (client_id, created_at desc);

-- How many AI images an agency made in a month (UTC). Only the two functions below change it.
create table if not exists creative_image_usage (
  tenant_id  uuid not null references tenants(id) on delete cascade,
  month      date not null,
  used       integer not null default 0 check (used >= 0),
  primary key (tenant_id, month)
);

-- Ads a person copied from the public Meta Ad Library. Nothing is fetched.
create table if not exists competitor_ads (
  id             uuid primary key default gen_random_uuid(),
  tenant_id      uuid not null references tenants(id) on delete cascade,
  client_id      uuid not null references clients(id) on delete cascade,
  competitor_id  uuid not null references competitors(id) on delete cascade,
  library_id     text check (library_id is null or library_id ~ '^[0-9]{5,30}$'),
  advertiser     text not null default '' check (char_length(advertiser) <= 200),
  started_on     date,
  ad_text        text not null default '' check (char_length(ad_text) <= 3000),
  format         text not null default 'unknown' check (format in ('image','video','carousel','unknown')),
  dedupe_key     text not null check (char_length(dedupe_key) between 1 and 100),
  created_by     uuid,
  created_at     timestamptz not null default now(),
  unique (competitor_id, dedupe_key)
);
create index if not exists competitor_ads_client_idx on competitor_ads (client_id, created_at desc);

alter table creative_concepts enable row level security;
alter table creative_concept_ads enable row level security;
alter table creative_images enable row level security;
alter table creative_image_usage enable row level security;
alter table competitor_ads enable row level security;

-- Tenant isolation: members read only their own tenant's rows.
drop policy if exists creative_concepts_select on creative_concepts;
create policy creative_concepts_select on creative_concepts for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists creative_concept_ads_select on creative_concept_ads;
create policy creative_concept_ads_select on creative_concept_ads for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists creative_images_select on creative_images;
create policy creative_images_select on creative_images for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists creative_image_usage_select on creative_image_usage;
create policy creative_image_usage_select on creative_image_usage for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));
drop policy if exists competitor_ads_select on competitor_ads;
create policy competitor_ads_select on competitor_ads for select to authenticated
  using (tenant_id in (select tenant_id from memberships where user_id = auth.uid()));

-- No write policy for members: the web app writes with the service role after its own role check.
revoke insert, update, delete on creative_concepts from authenticated;
revoke insert, update, delete on creative_concept_ads from authenticated;
revoke insert, update, delete on creative_images from authenticated;
revoke insert, update, delete on creative_image_usage from authenticated;
revoke insert, update, delete on competitor_ads from authenticated;
grant select on creative_concepts to authenticated;
grant select on creative_concept_ads to authenticated;
grant select on creative_images to authenticated;
grant select on creative_image_usage to authenticated;
grant select on competitor_ads to authenticated;
grant select, insert, update, delete on creative_concepts to service_role;
grant select, insert, update, delete on creative_concept_ads to service_role;
grant select, insert, update, delete on creative_images to service_role;
grant select, insert, update, delete on creative_image_usage to service_role;
grant select, insert, update, delete on competitor_ads to service_role;

-- Takes one image from this month's allowance, in one statement, so parallel requests cannot pass the cap.
-- Returns the month it was taken from, or null when the allowance is used up.
create or replace function reserve_creative_image(p_tenant uuid, p_cap integer) returns date
language plpgsql set search_path = public, pg_temp as $$
declare
  m date := date_trunc('month', now() at time zone 'utc')::date;
  taken integer;
begin
  if p_cap is null or p_cap < 1 then
    return null;
  end if;
  insert into creative_image_usage as u (tenant_id, month, used) values (p_tenant, m, 1)
    on conflict (tenant_id, month) do update set used = u.used + 1 where u.used < p_cap
    returning u.used into taken;
  if taken is null then
    return null;
  end if;
  return m;
end;
$$;

-- Gives one image back, for a request the image service refused before making anything.
create or replace function release_creative_image(p_tenant uuid, p_month date) returns void
language sql set search_path = public, pg_temp as $$
  update creative_image_usage set used = greatest(used - 1, 0) where tenant_id = p_tenant and month = p_month;
$$;

revoke all on function reserve_creative_image(uuid, integer) from public, anon, authenticated;
revoke all on function release_creative_image(uuid, date) from public, anon, authenticated;
grant execute on function reserve_creative_image(uuid, integer) to service_role;
grant execute on function release_creative_image(uuid, date) to service_role;

-- Private file storage. There is no policy on storage.objects for it, so only the web app's service role can reach the files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
  values ('creative-images', 'creative-images', false, 10485760, array['image/png','image/jpeg','image/webp'])
  on conflict (id) do nothing;
-- If the bucket was made by hand and left public, close it.
update storage.buckets set public = false where id = 'creative-images' and public;


-- ===== 017_demo_reduce.sql =====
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

