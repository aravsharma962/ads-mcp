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
