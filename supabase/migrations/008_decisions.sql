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
