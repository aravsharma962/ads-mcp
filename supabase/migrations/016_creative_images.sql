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
