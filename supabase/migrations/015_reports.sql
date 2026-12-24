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
