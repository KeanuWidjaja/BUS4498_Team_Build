-- BudgetPilot G7: learn from events (memory #4 and #5; plan rows P10, P11; Q4).
-- post_event_reviews: the treasurer's review after an event (final spending by category,
--   attendance, reasons for big differences). One per reviewed result; permanent.
-- lessons: one short lesson per post-event review, written only by the agent function right
--   after the review is saved (a trusted outcome; never from text in a request). Each keeps its
--   source and topic. The treasurer can switch a lesson off or on with a reason; nothing else in
--   a lesson can change, and lessons can't be deleted. Lessons expire 1 year after they are
--   learned (Q4); a daily scheduled job switches expired lessons off, and the function also
--   skips expired lessons when it reads them.

create table public.post_event_reviews (
  id           bigint generated always as identity primary key,
  request_id   uuid not null references public.planning_requests (id) on delete restrict,
  result_id    bigint not null references public.reviewed_results (id) on delete restrict,
  actuals      jsonb not null constraint actuals_is_array check (jsonb_typeof(actuals) = 'array' and jsonb_array_length(actuals) between 1 and 30),
  attendance   int constraint attendance_range check (attendance is null or attendance between 0 and 100000),
  reasons      text not null constraint reasons_length check (length(trim(reasons)) between 1 and 4000),
  reviewed_by  uuid not null references auth.users (id) on delete restrict,
  reviewed_at  timestamptz not null default now(),
  constraint one_post_event_review_per_result unique (result_id)
);

create table public.lessons (
  id               bigint generated always as identity primary key,
  lesson           text not null constraint lesson_length check (length(trim(lesson)) between 1 and 300),
  topic            text not null constraint topic_length check (length(trim(topic)) between 1 and 60),
  learned_from     bigint not null references public.post_event_reviews (id) on delete restrict,
  outcome          text not null default 'post_event_review' constraint lesson_outcome check (outcome = 'post_event_review'),
  created_at       timestamptz not null default now(),
  expires_at       timestamptz not null default (now() + interval '1 year'),
  active           boolean not null default true,
  switched_by      uuid references auth.users (id) on delete restrict,
  switched_reason  text constraint switched_reason_length check (switched_reason is null or length(switched_reason) <= 1000),
  switched_at      timestamptz,
  constraint one_lesson_per_outcome unique (learned_from, outcome)
);

create trigger post_event_reviews_permanent before update or delete on public.post_event_reviews for each row execute function public.block_changes();
create trigger post_event_reviews_guard before insert on public.post_event_reviews for each row execute function public.guard_paused_and_cap();
create trigger lessons_guard before insert on public.lessons for each row execute function public.guard_paused_and_cap();
create trigger lessons_no_delete before delete on public.lessons for each row execute function public.block_changes();

-- Only the on/off switch (and who, why, when) may change in a lesson.
create function public.lessons_only_switch() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.lesson is distinct from old.lesson or new.topic is distinct from old.topic
     or new.learned_from is distinct from old.learned_from or new.outcome is distinct from old.outcome
     or new.created_at is distinct from old.created_at or new.expires_at is distinct from old.expires_at then
    raise exception 'Only a lesson''s on/off switch can change.' using errcode = '42501';
  end if;
  return new;
end $$;
create trigger lessons_only_switch before update on public.lessons for each row execute function public.lessons_only_switch();

alter table public.post_event_reviews enable row level security;
alter table public.lessons enable row level security;
revoke all on public.post_event_reviews, public.lessons from anon, authenticated;
grant select on public.post_event_reviews, public.lessons to authenticated;
create policy "post_event_reviews: treasurer only" on public.post_event_reviews for select to authenticated
  using (public.my_role() = 'treasurer');
create policy "lessons: treasurer only" on public.lessons for select to authenticated
  using (public.my_role() = 'treasurer');

-- The treasurer switches a lesson off or on, with a reason. An expired lesson can't come back on.
create function public.set_lesson_active(p_id bigint, p_active boolean, p_reason text) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v public.lessons;
begin
  if public.my_role() is distinct from 'treasurer' then
    raise exception 'Only the treasurer can switch lessons on or off.' using errcode = '42501';
  end if;
  if length(trim(coalesce(p_reason, ''))) = 0 then
    raise exception 'Give a reason.' using errcode = '22023';
  end if;
  select * into v from public.lessons where id = p_id;
  if not found then
    raise exception 'No such lesson.' using errcode = 'P0002';
  end if;
  if p_active and v.expires_at <= now() then
    raise exception 'This lesson has expired (1 year after it was learned) and can''t be switched back on.' using errcode = '22023';
  end if;
  update public.lessons set active = p_active, switched_by = auth.uid(), switched_reason = left(trim(p_reason), 1000), switched_at = now()
  where id = p_id;
end $$;
revoke all on function public.set_lesson_active(bigint, boolean, text) from public, anon, authenticated;
grant execute on function public.set_lesson_active(bigint, boolean, text) to authenticated;

-- Daily expiry job (Q4: 1 year).
create extension if not exists pg_cron;
select cron.schedule('budgetpilot-expire-lessons', '15 8 * * *',
  $$update public.lessons set active = false, switched_at = now(), switched_reason = 'Expired 1 year after it was learned (scheduled job).'
    where active and expires_at <= now()$$);
