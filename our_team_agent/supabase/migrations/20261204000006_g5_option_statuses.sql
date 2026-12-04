-- BudgetPilot G5: request statuses for the spending comparison and budget options.
-- options_ready: options drafted, waiting for review (G6).
-- needs_signoff: one option is over the spending limit; held until the treasurer signs off (Q1 (b)).
alter table public.planning_requests drop constraint status_values;
alter table public.planning_requests add constraint status_values check (
  status in ('received', 'registered', 'needs_details', 'ready_for_comparison', 'options_ready', 'needs_signoff', 'held', 'failed'));
