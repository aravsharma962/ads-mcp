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
