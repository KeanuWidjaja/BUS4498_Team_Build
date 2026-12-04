# Drafting rules

These rules come from the T5 task specification and the team's plans (`runtime/permissions-plan.md`, `runtime/memory-plan.md`, `runtime/hosting-plan.md`). Where they differ, the plans win.

## Money

- **Spending limit** = available funds minus the reserve percentage (10% by default; a reviewer can change it in the app with a reason). Every option except a flagged over-limit option stays at or under the limit.
- **Totals are exact.** An option's `total` is the sum of its allocations; `unallocated` is the spending limit minus the total (zero for an over-limit option). The checker recomputes both.
- **Funding sources.** When the input lists `funds_sources`, each allocation names its source; a source's allocations never exceed its amount, and a source with `allowed_events` pays only for those events (for example, a grant given for one festival). A source with `allowed_events: null` can pay for any event.
- **Category caps.** `rule_checks.category_share_caps_percent` caps a category's share of each event's allocation (for example Decorations ≤ 15%).
- **Per-event review threshold.** When an event's allocation in any option exceeds `rule_checks.per_event_review_threshold`, name that event in `notes_for_reviewer`.

## Over-limit option (team decision, 2026-12-04)

When the needs do not fit, one extra option may exceed the limit if it is flagged with `over_limit: true`, its `shortfall` (total minus spending limit), `over_funds` (true if the total also exceeds available funds), and `needs_treasurer_signoff: true`. Its underfunded list must say how much of the reserve it uses. At least two options stay within the limit.

## Estimates and evidence

- Every allocation and assumption carries a `basis`: `supplied` (the requester's number), `past_spending` (from the comparison), `estimate` (worked out, for example per-person cost × attendance), `lesson` (from an applied lesson), `rule` (from the budget rules), or `adjusted` (the option sets less than was requested to fit the limit, a cap, or a source; its `note` says what was requested).
- Anything with basis `estimate` or `lesson`, or built on a comparison row marked `is_estimate`, has `is_estimate: true` and says "estimate" in its text.
- When past spending is missing, say so in an assumption; do not invent a history.

## Priorities and lessons

- Follow the requester's priorities in the order given. An option may underfund a lower priority to protect a higher one; it says so in its underfunded list.
- Apply a lesson only when its topic matches an event or category in the request. Name it in `lessons_applied`. A lesson can add a buffer, a check, or a note; it never removes the reserve, raises a cap, or approves anything.

## Wording

Neutral and plain. Describe what each option does and costs. Do not use "recommend", "best option", "should choose", "guarantee", or "definitely". Each option gets a short descriptive name (for example "Food covered first"), not a ranking.
