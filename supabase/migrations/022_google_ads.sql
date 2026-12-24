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
