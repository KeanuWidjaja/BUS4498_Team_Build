-- BudgetPilot · Group 1: people, settings, settings history
-- Plans: permissions-plan.md (limit #1 reserve, off switch, owner), hosting-plan.md (who sees what),
-- permission-rules.md rules 3 and 4, hosting-rules.md rules 3 and 11, memory-rules.md rule 11.

-- 1. people: who may sign in, and what they may do -------------------------------------------
create table public.people (
  user_id      uuid primary key references auth.users (id) on delete restrict,
  display_name text not null check (length(trim(display_name)) between 1 and 80),
  role         text not null check (role in ('treasurer', 'board_viewer')),
  added_at     timestamptz not null default now()
);
comment on table public.people is
  'One row per person allowed in BudgetPilot. treasurer = may use the agent and change settings (only one); board_viewer = may only view reviewed results.';

-- Only one treasurer (the owner who answers for the agent).
create unique index people_one_treasurer on public.people (role) where role = 'treasurer';

-- 2. settings: switches and numbers a reviewer may change -------------------------------------
create table public.settings (
  key        text primary key,
  label      text not null,
  kind       text not null check (kind in ('number', 'boolean', 'text')),
  value      jsonb not null,
  reason     text not null check (length(trim(reason)) > 0),
  changed_by uuid references auth.users (id) on delete restrict,
  changed_at timestamptz not null default now(),
  constraint settings_value_matches_kind check (
    (kind = 'number'  and jsonb_typeof(value) = 'number') or
    (kind = 'boolean' and jsonb_typeof(value) = 'boolean') or
    (kind = 'text'    and jsonb_typeof(value) = 'string')
  ),
  constraint settings_reserve_range check (
    case when key = 'reserve_percent' then (value)::numeric between 0 and 90 else true end
  ),
  constraint settings_daily_cap_range check (
    case when key = 'daily_ai_cap'
         then (value)::numeric between 0 and 500 and (value)::numeric = floor((value)::numeric)
         else true end
  ),
  constraint settings_club_name_length check (
    case when key = 'club_name' then length(trim(value #>> '{}')) between 1 and 80 else true end
  )
);
comment on table public.settings is
  'One row per switch or limit. The agent reads it on every run, so a change needs no redeploy. Changed only through change_setting(), by the treasurer, with a reason.';

insert into public.settings (key, label, kind, value, reason) values
  ('club_name',       'Club name',                       'text',    '"Cal Poly Taiwanese Culture Organization"', 'Starting value: this copy belongs to the Taiwanese Culture Organization.'),
  ('reserve_percent', 'Emergency reserve (% of funds)',  'number',  '10',    'Starting value from permissions-plan.md: keep at least a 10% emergency reserve.'),
  ('paused',          'Agent paused',                    'boolean', 'false', 'Starting value: the agent starts switched on.'),
  ('daily_ai_cap',    'AI runs allowed per day',         'number',  '30',    'Starting value from the approved tool plan (hosting-rules.md rule 9).');

-- 3. settings_history: every change, kept for good ----------------------------------------------
create table public.settings_history (
  id         bigint generated always as identity primary key,
  key        text not null references public.settings (key) on delete restrict,
  old_value  jsonb,
  new_value  jsonb not null,
  reason     text not null check (length(trim(reason)) > 0),
  changed_by uuid references auth.users (id) on delete restrict,
  changed_at timestamptz not null default now()
);
comment on table public.settings_history is
  'One row per settings change: what it was, what it became, who changed it, when, and why. Cannot be edited or deleted.';

create function public.block_changes() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'This record cannot be changed or deleted.' using errcode = '42501';
end $$;

create trigger settings_history_is_permanent
  before update or delete on public.settings_history
  for each row execute function public.block_changes();

create trigger settings_cannot_be_deleted
  before delete on public.settings
  for each row execute function public.block_changes();

-- 4. Helper and the one way to change a setting ----------------------------------------------
create function public.my_role() returns text
language sql stable security definer set search_path = '' as $$
  select role from public.people where user_id = auth.uid()
$$;

create function public.change_setting(p_key text, p_value jsonb, p_reason text)
returns public.settings
language plpgsql security definer set search_path = '' as $$
declare
  v_old jsonb;
  v_row public.settings;
begin
  if public.my_role() is distinct from 'treasurer' then
    raise exception 'Only the treasurer can change settings.' using errcode = '42501';
  end if;
  if p_reason is null or length(trim(p_reason)) = 0 then
    raise exception 'A reason is required for every change.' using errcode = '22023';
  end if;
  select value into v_old from public.settings where key = p_key for update;
  if not found then
    raise exception 'Unknown setting: %', p_key using errcode = '22023';
  end if;
  update public.settings
     set value = p_value, reason = trim(p_reason), changed_by = auth.uid(), changed_at = now()
   where key = p_key
  returning * into v_row;
  insert into public.settings_history (key, old_value, new_value, reason, changed_by)
  values (p_key, v_old, p_value, trim(p_reason), auth.uid());
  return v_row;
end $$;

-- 5. Access: nothing by default, then exactly what the website needs --------------------------
alter table public.people           enable row level security;
alter table public.settings         enable row level security;
alter table public.settings_history enable row level security;

revoke all on public.people, public.settings, public.settings_history from anon, authenticated;
revoke all on function public.my_role(), public.change_setting(text, jsonb, text), public.block_changes() from public, anon, authenticated;

grant select on public.people, public.settings, public.settings_history to authenticated;
grant execute on function public.my_role() to authenticated;
grant execute on function public.change_setting(text, jsonb, text) to authenticated;

create policy "people: see yourself; the treasurer sees everyone"
  on public.people for select to authenticated
  using (user_id = auth.uid() or public.my_role() = 'treasurer');

create policy "settings: anyone on the people list can read"
  on public.settings for select to authenticated
  using (public.my_role() is not null);

create policy "settings history: only the treasurer can read"
  on public.settings_history for select to authenticated
  using (public.my_role() = 'treasurer');
