-- BudgetPilot · Group 3 fix: the guard read `new.model` on planning_requests, which has no
-- such column (PL/pgSQL does not short-circuit AND). Read it through to_jsonb(new) instead.
create or replace function public.guard_paused_and_cap() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_paused boolean;
  v_cap int;
begin
  select (value)::boolean into v_paused from public.settings where key = 'paused';
  if coalesce(v_paused, false) then
    raise exception 'paused: BudgetPilot is paused, so nothing new is saved.' using errcode = 'P0001';
  end if;
  if tg_table_name = 'task_runs' then
    if (to_jsonb(new) ->> 'model') is not null then
      select (value)::int into v_cap from public.settings where key = 'daily_ai_cap';
      if public.ai_runs_today() >= coalesce(v_cap, 0) then
        raise exception 'daily_cap: the daily AI limit is reached.' using errcode = 'P0001';
      end if;
    end if;
  end if;
  return new;
end $$;
revoke all on function public.guard_paused_and_cap() from public, anon, authenticated;
