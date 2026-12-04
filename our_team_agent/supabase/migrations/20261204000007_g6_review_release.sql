-- BudgetPilot G6: review and release.
-- reviews: the treasurer's one outcome per review (approved / corrections / unresolved), with
--   notes, any approved amount corrections, and the over-limit sign-off (SO1). Who and when (P13).
-- reviewed_results: the saved result after approval (T7). The only planning output board
--   viewers can see.
-- problem_reports: "Report a problem" (REP1); keeps a snapshot, goes to the treasurer.
-- All three are permanent (no update/delete) and written only by the agent function or the
-- report_problem function; clients can only read.

alter table public.planning_requests drop constraint status_values;
alter table public.planning_requests add constraint status_values check (
  status in ('received', 'registered', 'needs_details', 'ready_for_comparison', 'options_ready', 'needs_signoff',
             'reviewed', 'held', 'failed'));

create table public.reviews (
  id                 bigint generated always as identity primary key,
  request_id         uuid not null references public.planning_requests (id) on delete restrict,
  input_version      int not null,
  t5_run_id          bigint not null references public.task_runs (id) on delete restrict,
  outcome            text not null constraint outcome_values check (outcome in ('approved', 'corrections', 'unresolved')),
  chosen_option      text constraint chosen_option_format check (chosen_option is null or chosen_option ~ '^[A-D]$'),
  corrections        jsonb not null default '[]'::jsonb constraint corrections_is_array check (jsonb_typeof(corrections) = 'array' and jsonb_array_length(corrections) <= 60),
  notes              text constraint notes_length check (notes is null or length(notes) <= 4000),
  over_limit_signoff boolean not null default false,
  reviewed_by        uuid not null references auth.users (id) on delete restrict,
  reviewed_at        timestamptz not null default now(),
  constraint approved_needs_option check ((outcome = 'approved') = (chosen_option is not null)),
  constraint other_outcomes_need_notes check (outcome = 'approved' or length(trim(coalesce(notes, ''))) > 0),
  constraint one_review_per_draft unique (t5_run_id)
);

create table public.reviewed_results (
  id             bigint generated always as identity primary key,
  request_id     uuid not null references public.planning_requests (id) on delete restrict,
  review_id      bigint not null unique references public.reviews (id) on delete restrict,
  title          text not null,
  result         jsonb not null,
  signed_off_by  uuid not null references auth.users (id) on delete restrict,
  signed_off_at  timestamptz not null default now()
);

create table public.problem_reports (
  id           bigint generated always as identity primary key,
  request_id   uuid references public.planning_requests (id) on delete restrict,
  result_id    bigint references public.reviewed_results (id) on delete restrict,
  report_text  text not null constraint report_length check (length(trim(report_text)) between 1 and 2000),
  snapshot     jsonb not null default '{}'::jsonb,
  reported_by  uuid not null references auth.users (id) on delete restrict,
  reported_at  timestamptz not null default now()
);

create trigger reviews_permanent before update or delete on public.reviews for each row execute function public.block_changes();
create trigger reviewed_results_permanent before update or delete on public.reviewed_results for each row execute function public.block_changes();
create trigger problem_reports_permanent before update or delete on public.problem_reports for each row execute function public.block_changes();
create trigger reviews_guard before insert on public.reviews for each row execute function public.guard_paused_and_cap();
create trigger reviewed_results_guard before insert on public.reviewed_results for each row execute function public.guard_paused_and_cap();

alter table public.reviews enable row level security;
alter table public.reviewed_results enable row level security;
alter table public.problem_reports enable row level security;
revoke all on public.reviews, public.reviewed_results, public.problem_reports from anon, authenticated;
grant select on public.reviews, public.reviewed_results, public.problem_reports to authenticated;

create policy "reviews: treasurer only" on public.reviews for select to authenticated
  using (public.my_role() = 'treasurer');
-- Board viewers see reviewed results only (permissions plan); the treasurer sees them too.
create policy "reviewed_results: everyone signed in" on public.reviewed_results for select to authenticated
  using (public.my_role() is not null);
create policy "problem_reports: treasurer only" on public.problem_reports for select to authenticated
  using (public.my_role() = 'treasurer');

-- Anyone signed in (treasurer or board viewer) can report a problem with a reviewed result.
-- The snapshot keeps the result as it was; reports can't be edited or deleted.
create function public.report_problem(p_result_id bigint, p_text text) returns bigint
language plpgsql security definer set search_path = '' as $$
declare
  v_res public.reviewed_results;
  v_id bigint;
begin
  if public.my_role() is null then
    raise exception 'Only people in BudgetPilot can report a problem.' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_text, ''))) = 0 then
    raise exception 'Say what looks wrong.' using errcode = '22023';
  end if;
  select * into v_res from public.reviewed_results where id = p_result_id;
  if not found then
    raise exception 'No such reviewed result.' using errcode = 'P0002';
  end if;
  insert into public.problem_reports (request_id, result_id, report_text, snapshot, reported_by)
  values (v_res.request_id, v_res.id, left(trim(p_text), 2000),
          jsonb_build_object('title', v_res.title, 'result', v_res.result, 'signed_off_at', v_res.signed_off_at),
          auth.uid())
  returning id into v_id;
  return v_id;
end $$;
revoke all on function public.report_problem(bigint, text) from public, anon, authenticated;
grant execute on function public.report_problem(bigint, text) to authenticated;
