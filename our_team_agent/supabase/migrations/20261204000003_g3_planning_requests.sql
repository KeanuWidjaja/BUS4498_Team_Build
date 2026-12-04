-- BudgetPilot · Group 3: Start a planning request (T1 register inputs, T2 completeness check)
--
-- settings            + budget_rules and categories (text the treasurer edits with a reason).
-- planning_requests   what the treasurer typed. The inputs can never be edited or deleted;
--                     only the status and hold reason move as the workflow runs.
-- task_runs           every attempt of every task, with its output, model, tokens and seconds.
--                     Permanent. Two database rules guard AI spending and the off switch:
--                     no AI run is saved past the daily limit, and nothing is saved while paused.
-- storage bucket      calendar-photos: private, images only, 5 MB, treasurer only.
-- Everything here is treasurer-only (board members see reviewed results only, in Group 6).

-- 1. Budget rules and categories become settings -------------------------------------------
alter table public.settings
  add constraint settings_budget_rules_length check (
    key <> 'budget_rules' or length(trim(value #>> '{}')) between 1 and 8000),
  add constraint settings_categories_length check (
    key <> 'categories' or length(trim(value #>> '{}')) between 1 and 2000);

insert into public.settings (key, label, kind, value, reason) values
  ('categories', 'Spending categories (one per line)', 'text',
   to_jsonb(E'Food\nDecorations\nClothing & Merch\nVenue & Equipment\nSupplies\nMarketing\nOther'::text),
   'Starting draft (made-up categories); replace with the club''s own'),
  ('budget_rules', 'Budget rules', 'text',
   to_jsonb(E'MADE-UP DRAFT, except rule 4. Replace with the club''s real rules before real use.\n1. Emergency reserve: keep at least the reserve percentage (a setting) unspent. The spending limit for any plan is available funds minus the reserve.\n2. Food first: at events with expected attendance, Food is funded before Decorations, Clothing & Merch, and Marketing, unless the treasurer states a different priority.\n3. Decorations cap: Decorations get at most 15% of an event''s allocation.\n4. Fundraiser money can pay for any event the club holds, socials included. (Real rule, confirmed by Keanu 2026-12-04.)\n5. Per-event check: any single event allocated more than $1,500 is pointed out to the treasurer in the review notes.\n6. Other: every amount in Other carries a one-line reason.'::text),
   'Starting draft (made-up rules; rule 4 is real)');

-- 2. Planning requests ----------------------------------------------------------------------
create table public.planning_requests (
  id                    uuid primary key default gen_random_uuid(),
  created_by            uuid not null references auth.users (id) on delete restrict,
  created_at            timestamptz not null default now(),
  title                 text not null constraint title_length check (length(trim(title)) between 1 and 120),
  request_text          text not null constraint request_text_length check (length(trim(request_text)) between 1 and 6000),
  events                jsonb not null default '[]'::jsonb constraint events_is_array check (jsonb_typeof(events) = 'array' and jsonb_array_length(events) <= 20),
  priorities            text constraint priorities_length check (priorities is null or length(priorities) <= 2000),
  stated_funds_text     text constraint stated_funds_length check (stated_funds_text is null or length(stated_funds_text) <= 60),
  photo_path            text constraint photo_path_format check (photo_path is null or photo_path ~ '^[0-9a-f-]{36}/[A-Za-z0-9._-]{1,120}$'),
  funds_confirmation_id bigint references public.funds_confirmations (id) on delete restrict,
  status                text not null default 'received' constraint status_values check (
                          status in ('received', 'registered', 'needs_details', 'ready_for_comparison', 'held', 'failed')),
  hold_reason           text,
  input_version         int not null default 1,
  updated_at            timestamptz not null default now()
);
create index planning_requests_newest on public.planning_requests (created_at desc);

-- Inputs are permanent; only status, hold_reason, input_version and updated_at may change.
create function public.planning_inputs_are_permanent() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'A planning request cannot be deleted.' using errcode = '42501';
  end if;
  if (new.id, new.created_by, new.created_at, new.title, new.request_text, new.events, new.priorities,
      new.stated_funds_text, new.photo_path, new.funds_confirmation_id)
     is distinct from
     (old.id, old.created_by, old.created_at, old.title, old.request_text, old.events, old.priorities,
      old.stated_funds_text, old.photo_path, old.funds_confirmation_id) then
    raise exception 'What the treasurer typed cannot be changed.' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end $$;

create trigger planning_inputs_permanent
  before update or delete on public.planning_requests
  for each row execute function public.planning_inputs_are_permanent();

-- 3. Task runs (permanent) ------------------------------------------------------------------
create table public.task_runs (
  id            bigint generated always as identity primary key,
  request_id    uuid not null references public.planning_requests (id) on delete restrict,
  task          text not null constraint task_values check (task in ('T1', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'lesson')),
  input_version int not null default 1,
  attempt       int not null constraint attempt_range check (attempt between 1 and 3),
  status        text not null constraint run_status_values check (status in ('completed', 'failed', 'retry_scheduled', 'held')),
  output        jsonb,
  error         text,
  model         text,
  input_tokens  int,
  output_tokens int,
  ms            int,
  created_at    timestamptz not null default now(),
  constraint one_row_per_attempt unique (request_id, task, input_version, attempt)
);
-- At most one completed result per task and input version, even if a retry races.
create unique index task_runs_one_completed on public.task_runs (request_id, task, input_version) where status = 'completed';
create index task_runs_today on public.task_runs (created_at) where model is not null;

create trigger task_runs_are_permanent
  before update or delete on public.task_runs
  for each row execute function public.block_changes();

-- AI runs counted per day, Pacific time (the club's day).
create function public.ai_runs_today() returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.task_runs
   where model is not null
     and created_at >= (date_trunc('day', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')
$$;

-- Database guards: nothing is saved while paused, and no AI run beyond the daily limit.
create function public.guard_paused_and_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_paused boolean;
  v_cap int;
begin
  select (value)::boolean into v_paused from public.settings where key = 'paused';
  if coalesce(v_paused, false) then
    raise exception 'paused: BudgetPilot is paused, so nothing new is saved.' using errcode = 'P0001';
  end if;
  if tg_table_name = 'task_runs' and new.model is not null then
    select (value)::int into v_cap from public.settings where key = 'daily_ai_cap';
    if public.ai_runs_today() >= coalesce(v_cap, 0) then
      raise exception 'daily_cap: the daily AI limit is reached.' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

create trigger planning_requests_guard before insert on public.planning_requests
  for each row execute function public.guard_paused_and_cap();
create trigger task_runs_guard before insert on public.task_runs
  for each row execute function public.guard_paused_and_cap();

-- 4. Calendar photos bucket -----------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('calendar-photos', 'calendar-photos', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'image/gif']);

create policy "calendar-photos: treasurer uploads into own folder"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'calendar-photos' and public.my_role() = 'treasurer'
              and (storage.foldername(name))[1] = auth.uid()::text);
create policy "calendar-photos: treasurer reads"
  on storage.objects for select to authenticated
  using (bucket_id = 'calendar-photos' and public.my_role() = 'treasurer');
-- No update or delete policies: uploaded photos stay as they were.

-- 5. Permissions ----------------------------------------------------------------------------
alter table public.planning_requests enable row level security;
alter table public.task_runs enable row level security;

revoke all on public.planning_requests, public.task_runs from anon, authenticated;
revoke all on function public.ai_runs_today(), public.guard_paused_and_cap(), public.planning_inputs_are_permanent()
  from public, anon, authenticated;

grant select on public.planning_requests, public.task_runs to authenticated;
grant execute on function public.ai_runs_today() to authenticated;
-- Requests and runs are written only by the agent function (server key).

create policy "planning_requests: treasurer only"
  on public.planning_requests for select to authenticated
  using (public.my_role() = 'treasurer');
create policy "task_runs: treasurer only"
  on public.task_runs for select to authenticated
  using (public.my_role() = 'treasurer');
