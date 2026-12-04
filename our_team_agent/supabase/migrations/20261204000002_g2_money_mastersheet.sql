-- BudgetPilot · Group 2: See the money (Money Mastersheet, read-only)
--
-- sheet_connection   which Google Sheet and tab to read (one row). No secrets here.
-- oauth_states       one-time codes for the "Connect Google" round trip. Function-only.
-- sheet_reads        every read of the sheet: funds, events, reimbursements, unreadable cells,
--                    and a fingerprint of the values for "last changed (as seen by BudgetPilot)".
--                    Permanent.
-- funds_confirmations the treasurer's confirmation of the starting funds. Permanent.
--
-- The Google refresh token is kept in Supabase Vault (encrypted), reachable only through two
-- functions that only the server's secret key may call. It never reaches the website.
-- Everything here is treasurer-only (memory plan: the sheet is Confidential; board members
-- see reviewed results only).

-- 1. Which sheet ------------------------------------------------------------------------------
create table public.sheet_connection (
  id              int primary key default 1 constraint single_row check (id = 1),
  spreadsheet_id  text constraint spreadsheet_id_format check (spreadsheet_id ~ '^[A-Za-z0-9_-]{20,100}$'),
  tab_name        text constraint tab_name_length check (tab_name is null or length(tab_name) between 1 and 100),
  google_connected boolean not null default false,
  connected_by    uuid references auth.users (id) on delete restrict,
  connected_at    timestamptz,
  updated_by      uuid references auth.users (id) on delete restrict,
  updated_at      timestamptz not null default now()
);
insert into public.sheet_connection (id) values (1);

create trigger sheet_connection_cannot_be_deleted
  before delete on public.sheet_connection
  for each row execute function public.block_changes();

-- 2. One-time codes for the Google sign-in round trip (function-only) ------------------------
create table public.oauth_states (
  state       text primary key constraint state_format check (state ~ '^[A-Za-z0-9_-]{32,128}$'),
  user_id     uuid not null references auth.users (id) on delete restrict,
  return_to   text not null,
  created_at  timestamptz not null default now(),
  used_at     timestamptz
);

-- 3. Every read of the sheet (permanent) -----------------------------------------------------
create table public.sheet_reads (
  id              bigint generated always as identity primary key,
  read_at         timestamptz not null default now(),
  read_by         uuid not null references auth.users (id) on delete restrict,
  spreadsheet_id  text not null,
  tab_name        text,
  fingerprint     text not null constraint fingerprint_format check (fingerprint ~ '^[0-9a-f]{64}$'),
  first_seen_at   timestamptz not null,
  wallet_cents    bigint,
  venmo_cents     bigint,
  total_cents     bigint,
  events          jsonb not null default '[]'::jsonb,
  reimbursements  jsonb not null default '[]'::jsonb,
  problems        jsonb not null default '[]'::jsonb,
  constraint total_is_sum check (
    (total_cents is null and (wallet_cents is null or venmo_cents is null))
    or total_cents = wallet_cents + venmo_cents)
);
create index sheet_reads_latest on public.sheet_reads (id desc);

create trigger sheet_reads_are_permanent
  before update or delete on public.sheet_reads
  for each row execute function public.block_changes();

-- 4. The treasurer's confirmation of starting funds (permanent) -----------------------------
create table public.funds_confirmations (
  id            bigint generated always as identity primary key,
  sheet_read_id bigint not null references public.sheet_reads (id) on delete restrict,
  wallet_cents  bigint not null,
  venmo_cents   bigint not null,
  total_cents   bigint not null,
  confirmed_by  uuid not null references auth.users (id) on delete restrict,
  confirmed_at  timestamptz not null default now(),
  constraint confirmed_total_is_sum check (total_cents = wallet_cents + venmo_cents)
);

create trigger funds_confirmations_are_permanent
  before update or delete on public.funds_confirmations
  for each row execute function public.block_changes();

-- 5. Functions -------------------------------------------------------------------------------
-- The treasurer chooses which sheet and tab to read.
create function public.set_sheet(p_spreadsheet_id text, p_tab_name text)
returns public.sheet_connection
language plpgsql security definer set search_path = '' as $$
declare
  v_row public.sheet_connection;
begin
  if public.my_role() is distinct from 'treasurer' then
    raise exception 'Only the treasurer can choose the sheet.' using errcode = '42501';
  end if;
  update public.sheet_connection
     set spreadsheet_id = trim(p_spreadsheet_id),
         tab_name = nullif(trim(coalesce(p_tab_name, '')), ''),
         updated_by = auth.uid(),
         updated_at = now()
   where id = 1
  returning * into v_row;
  return v_row;
end $$;

-- The treasurer confirms the funds from the latest read. Amounts are copied from that read,
-- so the website cannot send different numbers.
create function public.confirm_funds(p_read_id bigint)
returns public.funds_confirmations
language plpgsql security definer set search_path = '' as $$
declare
  v_read public.sheet_reads;
  v_latest bigint;
  v_row public.funds_confirmations;
begin
  if public.my_role() is distinct from 'treasurer' then
    raise exception 'Only the treasurer can confirm funds.' using errcode = '42501';
  end if;
  select max(id) into v_latest from public.sheet_reads;
  if v_latest is null or p_read_id is distinct from v_latest then
    raise exception 'stale_read: read the sheet again, then confirm the newest figures.' using errcode = 'P0001';
  end if;
  select * into v_read from public.sheet_reads where id = p_read_id;
  if v_read.total_cents is null then
    raise exception 'funds_unreadable: Wallet or Venmo could not be read from the sheet.' using errcode = 'P0001';
  end if;
  insert into public.funds_confirmations (sheet_read_id, wallet_cents, venmo_cents, total_cents, confirmed_by)
  values (v_read.id, v_read.wallet_cents, v_read.venmo_cents, v_read.total_cents, auth.uid())
  returning * into v_row;
  return v_row;
end $$;

-- Vault access for the Google refresh token: server only (secret key).
create function public.google_token_save(p_token text)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  select id into v_id from vault.secrets where name = 'budgetpilot_google_refresh_token';
  if v_id is null then
    perform vault.create_secret(coalesce(p_token, ''), 'budgetpilot_google_refresh_token',
      'BudgetPilot: Google read-only refresh token for the Money Mastersheet');
  else
    perform vault.update_secret(v_id, coalesce(p_token, ''));
  end if;
end $$;

create function public.google_token_get()
returns text
language sql stable security definer set search_path = '' as $$
  select nullif(decrypted_secret, '') from vault.decrypted_secrets
   where name = 'budgetpilot_google_refresh_token' limit 1
$$;

-- 6. Permissions -----------------------------------------------------------------------------
alter table public.sheet_connection   enable row level security;
alter table public.oauth_states       enable row level security;
alter table public.sheet_reads        enable row level security;
alter table public.funds_confirmations enable row level security;

revoke all on public.sheet_connection, public.oauth_states, public.sheet_reads, public.funds_confirmations
  from anon, authenticated;
revoke all on function public.set_sheet(text, text), public.confirm_funds(bigint),
  public.google_token_save(text), public.google_token_get() from public, anon, authenticated;

grant select on public.sheet_connection, public.sheet_reads, public.funds_confirmations to authenticated;
grant execute on function public.set_sheet(text, text), public.confirm_funds(bigint) to authenticated;
grant execute on function public.google_token_save(text), public.google_token_get() to service_role;
-- oauth_states: no grants to anon or authenticated, and no policies: only the server reads it.

create policy "sheet_connection: treasurer only"
  on public.sheet_connection for select to authenticated
  using (public.my_role() = 'treasurer');
create policy "sheet_reads: treasurer only"
  on public.sheet_reads for select to authenticated
  using (public.my_role() = 'treasurer');
create policy "funds_confirmations: treasurer only"
  on public.funds_confirmations for select to authenticated
  using (public.my_role() = 'treasurer');
