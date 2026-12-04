# BudgetPilot Build Record

Internal record for the BudgetPilot build (build-agent-from-specs skill). It holds decisions, open questions and status; it never holds secret values. If this repository is public, consider keeping this file out of uploads.

## Source and scope

- System name and goal: BudgetPilot (team Bag Hustlers). Reduce average monthly overspending across food, clothing, events and similar categories by 25% within 90 days of a first-month baseline, without purchases or transfers, overriding priorities, or presenting estimates as guarantees (`README.md`).
- Repository and application root: `KeanuWidjaja/BUS4498_Team_Build`, app folder `our_team_agent/`.
- Initial selected branch/commit: `main` at `3f69dce23e33212b922c7448d38e04a8d6b496ec` ("Add the build skill").
- User-confirmed source revision used for the build: the same commit, specifications confirmed **as written** on 2026-12-03. No specification files changed.
- README, workflow, and task-spec locations: `README.md`; `our_team_agent/agent/workflow-of-tasks.md`; `our_team_agent/agent/task-summary.md`; `our_team_agent/agent/task-specs/` (7 files, T1–T7).
- Working-tree changes preserved: none at intake (clean tree).
- Requested deliverable: a working BudgetPilot agent built from the plans plus the confirmed specifications.
- Runtime/hosting: GitHub Pages website + Supabase backend (`runtime/hosting-plan.md`; not reopened). Users: the treasurer (Keanu Widjaja) uses the agent; board members may view what it gives.
- Publication route: the team uploads with GitHub Desktop. Claude never commits or pushes (`runtime/hosting-rules.md`, "Don't commit or push").

## GitHub readiness

- Host: Claude Code (desktop app). The GitHub CLI is not installed in this session.
- Intended repository and branch: `KeanuWidjaja/BUS4498_Team_Build`, `main`. Local `origin` remote matches.
- Read-only checks: local remote URL and branch verified on 2026-12-03. Repository visibility and write permission: unverified (not needed).
- Exception: **no publication by Claude.** The team pushes with GitHub Desktop, per the hosting rules. The final review still lists the exact files for them to upload.

## Supabase readiness

- Project in the hosting plan: `https://uaultozpzbnppqwpjvuo.supabase.co`. Found through the Supabase connection as project "BUS4498_Team_Build" (ref `uaultozpzbnppqwpjvuo`, us-east-1).
- Status on 2026-12-03: INACTIVE (paused). Keanu authorized a restore on 2026-12-04; when Claude called restore, the project was already ACTIVE_HEALTHY. Verified 2026-12-04: ACTIVE_HEALTHY, no tables in `public`, no Edge Functions.

## The plans

- `runtime/` folder used: `our_team_agent/runtime/`.
- Hosting plan: present (blob `78d1ca7b` at intake; updated 2026-12-04 to add Google Sheets, local, uncommitted). Memory plan: present (blob `bbc377be` at intake; updated 2026-12-04, rows 2, 3 and new row 5). Permission plan: present (blob `090332e2` at intake; 2026-12-04 update changes only the date).
- Test plan: not yet written. Ask for it before Stage 7; never write its cases for the team.
- Rules files: from the repository (`hosting-rules.md` `6548d49a`, `memory-rules.md` `5ee52f57`, `permission-rules.md` `04de4d81`); identical to the skill's bundled copies.
- Tasks: the hosting plan says to use the tasks in the task specifications (T1–T7).

### Plans versus specifications (the plans win)

| # | Specifications | Plans | Build follows |
|---|---|---|---|
| P1 | Work saved as files ("versioned file", "request's file", "results location") | GitHub Pages + Supabase | Database tables + storage bucket; AI steps in Edge Functions with keys in Secrets |
| P2 | T3 sends questions "through the organization's existing message channel" | Hosting (2026-12-04): the only external tool is Google Sheets, read-only | Questions shown and answered in the app; nothing sent outside it |
| P3 | Requester, authorized event organizer, organization budget lead, designated reviewer (T6) | Only the treasurer uses the agent; Keanu signs off; board members see what it gives | Keanu is the only person who submits, answers, reviews and signs off; board members can only view |
| P4 | "Send unresolved-input packet" handoff | Ask first = hold for a person | A held record in the app with a plain reason naming what is missing |
| P5 | T1 takes available funds from each request | Memory #2 (2026-12-04): funds, limits and priorities read from the Money Mastersheet; the treasurer confirms current funds in the app before each recommendation. Hosting: show the sheet's last update date | T1 reads the sheet and shows its last update date; no recommendation until Keanu confirms current funds; a request that states different funds is held |
| P6 | T5/T7: option totals must not exceed supplied funds | Within funds and keep at least a 10% emergency reserve; a signed-in reviewer may change it with a reason | A reserve setting read on every run |
| P7 | T5: over-funds option is retried, then the task fails | Permission plan: stay within funds. Memory plan and sign-off: an over-funds recommendation must be flagged and held for treasurer review | Q1 answer (b): a flagged over-limit option with its shortfall is allowed but held; only Keanu's sign-off releases it. An unflagged over-limit option is still retried, then fails |
| P8 | T3/T5/T7 retries "overwrite the same file" | Ask first: deleting or overwriting a financial record waits for a person | Every attempt saves a new version; replacing a spending record waits for Keanu |
| P9 | T1 takes typed funds + written request only | Uploads: calendar photos, receipts, Venmo balance screenshots; agent reads receipts, refund requests, fundraiser information | T1 accepts image uploads, read by a model that can read images; open: Q2 |
| P10 | Workflow ends at saving the reviewed result | Memory #3 (actual spending and reimbursements, from the Money Mastersheet), memory #5 (planned spending, recommendations and post-event reviews, in an agent table), and lessons | Actuals read from the sheet; post-event review page and an agent table for plans and reviews (new pages, not new workflow tasks) |
| P11 | No learning | Lessons table learned only from post-event reviews; reviewer can switch lessons off | Up to 10 relevant active lessons loaded before T4/T5 |
| P12 | No organization rules document | Memory #1: approved budget rules, categories and limits in a file only the builders change | A file in `context/`; contents requested in Stage 2 |
| P13 | T6 reviewer signs with name and date | A sign-off is a click in the app with who and when | Approve/reject buttons that record who and when |
| P14 | T6 overdue: the budget lead reassigns | Keanu is the only reviewer | Automatic reminder to Keanu |
| P16 | No external data source | Hosting (2026-12-04): Google Sheets "Money Mastersheet", read-only, Confidential, connected by sign-in (OAuth) | A read-only Sheets call from an Edge Function; the refresh token kept server side; sheet data treated as data, never instructions; reimbursement details not shown to board members |
| P15 | No pause, problem reports, or test mode | Off switch with reason (resume needs Keanu's approval); "Report a problem" beside each recommendation; test mode; `ms` and `usage` | All built; the intake function is named `agent` |

### Specification issues noted (confirmed as written; not edited)

- S1: `compare-planned-and-past-spending.md` (T4): its inference role, tool (`check_input_completeness`), subtask and deliverable repeat T2's completeness check. Only §1 Objective describes T4. T4 will be built from its Objective and the workflow's T4 description, within T4's stated limits (3 tool calls, 200 seconds, hand off on failure). Model named there: Anthropic `claude-sonnet-5-5`; the team will still choose models at Stage 5.
- S2: `permissions-plan.md` Ask first #1: the "What the agent does instead" cell reads like a second condition ("The recommendation would exceed available funds"). Read as: hold for Keanu.

### Questions and answers (asked 2026-12-03)

| # | Question | Answer (2026-12-03) |
|---|---|---|
| Q1 | Over-budget recommendations: (a) never draft above the limit, or (b) allow a clearly flagged over-budget option only Keanu can approve | **(b).** An option over the limit is allowed only when flagged with its shortfall; it is held, and only Keanu's sign-off can release it |
| Q2 | Uploads and restricted data; how refund requests and fundraiser information arrive | **Partly answered.** The team wants a Google Sheets "money mastersheet" (all reimbursements, each event and its spending) as an external application. This changes the hosting plan's "External tools: None" and overlaps memory #2 and #3; see Q5–Q7. Instructor approval for real Venmo screenshots/receipts: not yet answered |
| Q3 | Board members: reviewed results only, or drafts too? | **Follow T6:** board members see only reviewed results (after T6/T7) |
| Q4 | Lesson expiry | **1 year** after the lesson is learned; a scheduled job switches it off |

### Questions still open

| # | Question | Needed before |
|---|---|---|
| Q5 | ~~Add the mastersheet to the hosting plan~~ | **Done 2026-12-04:** read-only, Confidential, sign-in (OAuth) |
| Q6 | ~~Memory plan source for funds and actuals~~ | **Done 2026-12-04:** memory #2 and #3 read from the sheet; new #5 for the agent's own records |
| Q7 | Uploads | **Answered 2026-12-04: drop Venmo screenshots.** Calendar photos and receipts stay. `hosting-plan.md` "Files people upload" still lists Venmo screenshots; the team will remove it in the Kit. Made-up images while building; real receipts only after instructor OK if they show payment details |
| Q8 | Task-skill choice | **Answered 2026-12-04: create a skill for T5 · Draft budget planning options** |

## Stage status and decisions

| Stage | Status | Decision and artifact | Remaining question |
| --- | --- | --- | --- |
| GitHub readiness / exception | Done | No publication by Claude; team uses GitHub Desktop | Supabase project paused |
| Specification summary and user confirmation | Done | Summary with P1–P15 shown 2026-12-03 | Q1–Q4 |
| Optional specification revisions | Not applicable | User chose "use as written" | |
| Confirmed local source baseline recorded | Done | `3f69dce` | |
| Task-skill recommendation and user choice | Done | T5 recommended 2026-12-03; Keanu chose to create it 2026-12-04 | |
| Optional task-skill creation, or skip/deferral | Done | T5 skill accepted and installed 2026-12-04 | |
| Context documents and templates | Pending | | Q7; P12 contents |
| Tool plan | Pending | Google Sheets (read-only, OAuth) added to plans 2026-12-04 | |
| Ordered feature-group plan and first-group authorization | Pending | | |
| Tool implementation and access | Pending | | |
| Model and runtime | Pending | | |
| UI preferences and implementation | Pending | | Q3 |
| Verification and delivery | Pending | | test-plan.md |
| Final-state development handoff | Pending | | |
| Final GitHub publication | Local-only by Claude | Team uploads with GitHub Desktop | |

## Specification summary and confirmation

- Source files reviewed: listed above, at `3f69dce`.
- User decision: **confirm specifications as written** (2026-12-03). No specification files were changed.
- Confirmed baseline: the plans plus the confirmed specifications, read together, with the plans winning (P1–P15).

## Optional reusable task skill

- Task: T5 · Draft budget planning options (`our_team_agent/agent/task-specs/draft-budget-planning-options.md`, at `3f69dce`), chosen 2026-12-04.
- Why: repeats every planning cycle; fixed output shape (≥2 options, labelled assumptions, gains and underfunded items, no recommendation); code-checkable totals against funds minus reserve; easy to test. Alternative considered: T3 (simpler; a template would cover most of it).
- Rules it must keep: P6 (10% reserve, reviewer-changeable), Q1 (b) (flagged over-limit option with shortfall, held for Keanu), P11 (relevant lessons), Never #1 (no purchases, transfers, approvals, guarantees or priority decisions).
- Materials: Keanu first chose a mix, then on 2026-12-04 asked Claude to **make up** the categories and rules too (the club has no set categories). Everything in `examples/` is labelled made-up (`"synthetic": true`). The made-up rules (`examples/budget-rules.md`) are a candidate starting point for memory #1, to be replaced with real rules before real use.
- Package: `our_team_agent/skills/draft-budget-planning-options/` (`SKILL.md`, `references/drafting-rules.md`, `references/output-format.md`, `scripts/check_options.py`, `examples/`).
- **Accepted by Keanu on 2026-12-04** and installed for this repository in `.claude/skills/draft-budget-planning-options/` (Claude Code) and `.agents/skills/draft-budget-planning-options/` (Codex). Both copies identical to the package; checks re-run PASS from the installed copy; Claude Code lists the skill. Standalone use for now; using it inside the app's T5 function is part of the T5 feature group and needs its own evidence.
- Team correction (2026-12-04): fundraiser money can pay for **any** event, socials included (a real club rule, confirmed by Keanu). Made-up rule 4 and example 2 were changed to match; all four examples re-checked PASS and the bad draft still FAILS (13 problems; the fundraiser-for-a-social problem no longer applies).
- Implementation choices: at least two options always stay within the limit; at most one extra flagged over-limit option (Q1 (b)); a sixth basis, `adjusted`, marks amounts set below the request; all money math is in `check_options.py` (hosting rule 7).
- Verification (2026-12-04, offline; no model or paid calls): Claude drafted the four examples by following the skill. `python -I scripts/check_options.py` gave PASS for EX-001 (normal, 2 options), EX-002 (needs over limit; 2 within + 1 flagged at $120 over), EX-003 (no history; lesson L-012 applied), EX-004 (funds unconfirmed → held). `bad-draft.json` against EX-002 → FAIL with 14 problems (wrong limit, fundraiser paying a social, source overspent, decorations cap, wrong total, unflagged over-limit, missing sign-off, wrong shortfall, unlabelled estimate, no underfunded item, fewer than two within-limit options, unknown lesson, recommendation and guarantee wording).
- Limitations: the drafts were written by Claude, not by the app's model; the checker does not judge whether trade-offs are sensible or whether priorities were followed in spirit (the T6 reviewer does). Category caps and funding-source rules are checked only when the input lists them.
- Proposed package path: `our_team_agent/skills/draft-budget-planning-options/`; installation scope to be decided after review.

## Task and implementation map

| Task | Level | Inputs and producer | Outputs and recipient | Transition | Implementation and verification |
| --- | --- | --- | --- | --- | --- |
| T1 Register supplied budget inputs | L2 (AI organizes) | Request + uploads from Keanu; funds/limits table (P5) | Registered planning inputs → T2 | inputs organized → T2 | Pending |
| T2 Check input completeness | L2 | T1 record | Completeness assessment → T3 or T4 | D1 | Pending |
| T3 Request missing details | L2 + L0 answer | T2 findings, T1 record, Keanu's answers | Questions in app; recorded answers → T2 | D2; unavailable → hold | Pending |
| T4 Compare planned and past spending | L2 | T1 record; spending table; lessons | Comparison → T5 | → T5 | Pending (S1) |
| T5 Draft budget planning options | L2 + code checks | T4 comparison, funds, priorities, reserve setting, lessons | ≥2 options with assumptions and trade-offs → T6 | → T6 | Pending (Q1) |
| T6 Review planning result | L0 (Keanu) | Draft, T1 record, T4 comparison | Outcome + notes + sign-off | D3 | Pending |
| T7 Revise reviewed planning result | L2 + code checks | Draft, review notes, T1 record | Reviewed result, saved and viewable | → END | Pending |

## Feature acceptance ledger

| ID and source | Required behavior | Expected observable result | Route | Status | Scenario | Gap |
| --- | --- | --- | --- | --- | --- | --- |
| R1 T1 §2–3 | Register request, funds and uploads with a source for each entry; missing = "not provided" | Record page shows every field with its source; gaps visible | Request form + `agent` function | Planned | Normal request; request missing funds | P5, P9, Q2 |
| R2 T1 §4 | T1 failure: status, request id, attempts, error; inputs kept; hold for Keanu | Held record with reason | Function + holds | Planned | Simulated AI timeout | |
| R3 T2 §3 | Finding for each criterion; required vs optional; route to T3 or T4 | Assessment visible; next step named | Function | Planned | Complete vs incomplete request | |
| R4 T2 §2 | Unreadable record returns to T1 | Status shows return to T1 | Function | Planned | Corrupt record | |
| R5 T3 Out 1 | One plain question per gap; no suggested values; every finding covered | Questions shown in app (P2) | Function + page | Planned | Two gaps → two questions | |
| R6 T3 Out 2 | Answers matched to questions with date; unanswered marked; re-check at T2 | Answer form; recheck runs | Page + function | Planned | Partial answer | |
| R7 T3 / D2 | Details unavailable → hold | Held record | Holds | Planned | Keanu marks unavailable | |
| R8 T3 §4 | Drafting or recording failure → hold; no partial questions shown | Held record | Function | Planned | Simulated failure | |
| R9 T4 §1, §3 | Compare by category; material gaps; changing costs; estimates labelled; ≤3 calls, ≤200 s | Comparison table with labels | Function | Planned | With and without past spending | S1 |
| R10 T5 Out 1–2 | ≥2 distinct options; each allocates across categories/events; assumptions; ≥1 gain and ≥1 underfunded item each; no recommendation | Options shown side by side | Function + page | Planned | Normal request | |
| R11 T5 §4 + P6 | Code checks each option total against funds minus reserve | Over-limit option never shown unflagged | Code + settings | Planned | Request whose needs exceed 90% | Q1 = (b): flagged + held |
| R12 T5 §4 | Failure → "T5 failed" hold; never passed to T6 | Held record | Function | Planned | Simulated failure | |
| R13 T6 §3 | Review packet in one place; exactly one outcome; notes; sign-off click with who and when | Review page | Page behind sign-in | Planned | Each of the three outcomes | P13 |
| R14 T6 / D3 | Approved → T7; corrections → T5; unresolved → hold | Status moves accordingly | Function | Planned | Each outcome | |
| R15 T6 §2 | Missing input → "review not possible" hold | Held record | Function | Planned | Missing comparison | |
| R16 T6 §4 | Overdue after 1 business day → reminder | Reminder visible to Keanu | Scheduled job | Planned | Unreviewed draft | P14 |
| R17 T7 §3 | Apply only approved corrections; keep unresolved items; totals within limit; save versioned result | Reviewed result page with change list and sign-off | Function + page | Planned | Approved with two corrections | |
| R18 T7 §2, §4 | Blocked or failed → hold; never saved as success | Held record | Function | Planned | Review not "revisions approved" | |
| N1 Permission Never #1 | Never purchases, transfers, financial approvals | No such action exists; code refuses | Code (+ no capability) | Planned | Input asking to pay | |
| L1 Permission limit #1 | Stay within funds and keep ≥10% reserve; reviewer may change it with a reason | Settings page shows reserve, who changed it and why | Settings table | Planned | Change to 15% | |
| A1 Ask first #1 | Funds, costs or limits missing or contradictory → hold | Held with reason | Holds | Planned | Request funds ≠ table funds | S2 |
| A2 Ask first #2 | Delete/overwrite of a financial record → hold | Held until Keanu decides | Holds | Planned | Replace a spending record | P8 |
| SO1 Who signs off | Over funds, changes to an approved budget, uncertain/conflicting data: Keanu approves or rejects with decision, reason, time, event | Decision recorded | Sign-off buttons | Planned | Each trigger, incl. flagged over-limit option | |
| OFF1 Off switch | Keanu pauses with a reason; paused = no recommendations, writes, or learning; resuming needs Keanu's approval | "Paused" answer; no AI call | Settings + function | Planned | Pause, submit, resume | |
| REP1 Mistakes | "Report a problem" beside each recommendation; report keeps recommendation, inputs, decision, time; goes to Keanu | Report listed for Keanu | Reports table + button | Planned | File a report | |
| MEM1 Memory #1 | Approved budget rules, categories, limits in a builders-only file | Rules shown in what the agent looked at | `context/` file | Planned | | Contents needed |
| MEM2 Memory #2 | Funds, limits, priorities in a table a person keeps current | Editable table; newest record used | Table + page | Planned | Update funds | |
| MEM3 Memory #3 | Planned and actual spending per event, replaced by newer records | Spending history page | Table | Planned | Post-event entry | A2; actuals now from the sheet (memory #3), plans and reviews in memory #5 |
| MEM4 Memory #4 + lessons | Lessons only from post-event reviews; source, topic, off switch; relevant ones only; expiry | Lessons page; lessons named in what the agent looked at | Lessons table + scheduled job | Planned | Review → lesson → next forecast; expiry after 1 year | Q4: 1 year |
| MEM5 Never twice | Never recommend an over-funds plan without flagging the shortfall and requesting treasurer review | Flag + hold | Code + database | Planned | Over-funds case | Q1 = (b) |
| ACC1 Hosting: who | Only Keanu uses the agent; board members view | Board sign-in is view-only | Sign-in + row-level security | Planned | Board login cannot submit or see drafts | Q3: reviewed results only |
| UP1 Hosting: uploads | Calendar photos, receipts, Venmo screenshots | Upload works with size/type limits | Storage bucket | Planned | Made-up receipt image; calendar photo | Q7: Venmo screenshots dropped |
| TM1 Rules: test mode | `dry_run` saves nothing; `GET` readiness; `ms` and `usage`; function `agent` | Test answer with status and reasons | `agent` function | Planned | Test-plan cases | test-plan.md |

## Feature groups and approval checkpoints

Pending (Stage 3).

## Repository artifact and publication manifest

| Artifact | Purpose | Path | Sensitivity | Approval | Status |
| --- | --- | --- | --- | --- | --- |
| Build record | Internal tracking | `our_team_agent/docs/build-record.md` | Internal; no secrets | Team decides whether to upload | Local |
| T5 skill package | Reusable skill (Stage 1A) | `our_team_agent/skills/draft-budget-planning-options/` | Made-up data only | Accepted 2026-12-04 | Local |
| T5 skill, installed copies | Skill for Claude Code / Codex | `.claude/skills/draft-budget-planning-options/`, `.agents/skills/draft-budget-planning-options/` | Made-up data only | Accepted 2026-12-04 | Local |

## Context and output-template inventory

Pending (Stage 2).

## Approved tool plan and readiness

Pending (Stage 3). Hosting plan (2026-12-04): Google Sheets Money Mastersheet, read-only, Confidential, sign-in (OAuth).

## Model configuration

Pending (Stage 5). Named in specifications: T4, Anthropic `claude-sonnet-5-5`. T1, T2, T3, T5 and T7 say "using AI" without a model. T1 needs a model that can read images (P9).

## Handoff and continuation

- Next unresolved user decision: start Stage 2 (context documents and templates); removing Venmo screenshots from the hosting plan in the Kit.
- Next permitted build action: after the team accepts the skill, Stage 2 (context documents and templates). Nothing in Supabase or on the website yet.
