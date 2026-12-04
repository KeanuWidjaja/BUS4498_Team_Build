-- BudgetPilot · Group 4: Answer the agent's questions (T3 request missing details)
--
-- clarification_questions  one question per gap the completeness check found, drafted by T3 and
--                          checked by code. Written only by the agent function. Permanent.
-- clarification_answers    the treasurer's answer to each question (or "unanswered" /
--                          "unavailable"), with who and when. One per question. Permanent.
-- Answers never change what the treasurer first typed: each round of answers raises the
-- request's input_version, and T1/T2 run again on the form plus all answers so far.
-- Questions appear in the app (plans P2, P4): nothing is sent outside it.

create table public.clarification_questions (
  id            bigint generated always as identity primary key,
  request_id    uuid not null references public.planning_requests (id) on delete restrict,
  input_version int  not null constraint version_positive check (input_version >= 1),
  question_no   int  not null constraint question_no_positive check (question_no >= 1),
  finding_id    text not null constraint finding_id_format check (finding_id ~ '^F[0-9]{1,2}$'),
  finding       text not null constraint finding_length check (length(trim(finding)) between 1 and 400),
  related_input text constraint related_input_length check (related_input is null or length(related_input) <= 200),
  question      text not null constraint question_length check (length(trim(question)) between 1 and 400),
  why           text constraint why_length check (why is null or length(why) <= 400),
  required      boolean not null default true,
  created_at    timestamptz not null default now(),
  constraint question_no_unique unique (request_id, question_no),
  constraint one_question_per_finding unique (request_id, input_version, finding_id),
  constraint question_and_request unique (id, request_id)
);
create index clarification_questions_by_request on public.clarification_questions (request_id, input_version);

create table public.clarification_answers (
  id           bigint generated always as identity primary key,
  question_id  bigint not null,
  request_id   uuid   not null,
  outcome      text   not null constraint outcome_values check (outcome in ('answered', 'unanswered', 'unavailable')),
  answer_text  text   constraint answer_length check (answer_text is null or length(trim(answer_text)) between 1 and 2000),
  answered_by  uuid   not null references auth.users (id) on delete restrict,
  answered_at  timestamptz not null default now(),
  constraint one_answer_per_question unique (question_id),
  constraint answer_matches_outcome check ((outcome = 'answered') = (answer_text is not null)),
  -- the answer must belong to the same request as its question
  constraint answer_question_fk foreign key (question_id, request_id)
    references public.clarification_questions (id, request_id) on delete restrict
);
create index clarification_answers_by_request on public.clarification_answers (request_id);

-- Permanent: no edits, no deletes.
create trigger clarification_questions_are_permanent
  before update or delete on public.clarification_questions
  for each row execute function public.block_changes();
create trigger clarification_answers_are_permanent
  before update or delete on public.clarification_answers
  for each row execute function public.block_changes();

-- Nothing new is saved while BudgetPilot is paused.
create trigger clarification_questions_guard before insert on public.clarification_questions
  for each row execute function public.guard_paused_and_cap();
create trigger clarification_answers_guard before insert on public.clarification_answers
  for each row execute function public.guard_paused_and_cap();

-- Permissions: treasurer reads; only the agent function (server key) writes.
alter table public.clarification_questions enable row level security;
alter table public.clarification_answers enable row level security;
revoke all on public.clarification_questions, public.clarification_answers from anon, authenticated;
grant select on public.clarification_questions, public.clarification_answers to authenticated;

create policy "clarification_questions: treasurer only"
  on public.clarification_questions for select to authenticated
  using (public.my_role() = 'treasurer');
create policy "clarification_answers: treasurer only"
  on public.clarification_answers for select to authenticated
  using (public.my_role() = 'treasurer');
