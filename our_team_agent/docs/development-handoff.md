# Development Handoff — BudgetPilot

For the system engineer or the next builder. It describes the system as delivered on 2026-12-04. Change history is in Git and in [`build-record.md`](build-record.md).

## 1. System and readiness snapshot

- **What it does:** BudgetPilot helps one club treasurer turn a written planning request into two or three budget options within available funds, keeping an emergency reserve. A person reviews and signs off the result. After an event, BudgetPilot learns one cautious lesson from the treasurer's post-event review.
- **Who uses it:**
  - The **treasurer** (signed in) does all the work.
  - A **board viewer** (signed in) can read reviewed results only.
  - Nobody else has access. The website is public, but every piece of data needs a sign-in, enforced by RLS and by checks in the functions.
- **Delivery:**
  - Static website on GitHub Pages: `https://keanuwidjaja.github.io/BUS4498_Team_Build/`, published by [`.github/workflows/pages.yml`](../../.github/workflows/pages.yml).
  - Backend on Supabase, project `uaultozpzbnppqwpjvuo`: Postgres, Auth (email and password), two Edge Functions, Vault and pg_cron.
- **Status:**
  - Feature groups G1–G7 have been built and accepted by the team. T5 was rebuilt as a Level 3 agent loop.
  - G8 test mode works on both functions.
  - The team's `runtime/test-plan.md` has not been written yet, so the test-plan cases and `HANDOFF.md` are still pending (see §9).

## 2. Architecture and repository map

```
Browser (GitHub Pages: our_team_agent/site)
  ├─ supabase-js (publishable key) → Postgres tables via RLS (reads, reviewer RPCs)
  ├─ POST /functions/v1/agent  → workflow controller (T1–T7, post_event) → Claude API
  └─ POST /functions/v1/sheet  → Google Sheets (read-only) → sheet_reads
```

| Path | What it is |
| --- | --- |
| `our_team_agent/site/` | Website: `index.html`, `app.js` (all views, hash routing `#/…`), `styles.css`, and `config.js` (Project URL and publishable key only). |
| `our_team_agent/supabase/functions/agent/` | The workflow controller. Files: `index.ts` (routes, states, retries, caps); `planning.ts` (T1–T3); `options.ts` (T4 comparison, the T5 checker, T7 review edits); `t5agent.ts` (the Level 3 T5 tools and prompt); `lessons.ts` (post-event parsing and lesson checks); `money.ts` (cents math). |
| `our_team_agent/supabase/functions/sheet/` | Google OAuth connection and the Money Mastersheet reader (`mastersheet.ts` parser). |
| `our_team_agent/supabase/migrations/` | Eight migrations, G1–G7: tables, RLS, grants, triggers, RPCs, the cron job. |
| `our_team_agent/tests/` | Node tests for the pure code (50 tests). |
| `our_team_agent/skills/draft-budget-planning-options/` | The T5 skill package that the agent loop follows. |
| `our_team_agent/agent/`, `our_team_agent/runtime/` | Specifications and the team's plans. Where they differ, the plans win. |
| `our_team_agent/context/` | Approved budget rules (memory #1). Only the builders change it. |
| `our_team_agent/fixtures/` | Made-up test data (`TEST-money-mastersheet.csv`). |

## 3. Final runtime, model, and configuration setup

- **Model:**
  - `claude-haiku-5-5` is used for every AI step (chosen at Stage 5 as the cheapest), through `npm:@anthropic-ai/sdk@0.131.0`.
  - Structured output uses `output_config` json_schema.
  - In test mode only, a request may choose `claude-sonnet-5-5` or `claude-opus-5-5` (`TEST_MODELS`).
- **Limits:**
  - A daily AI-run cap (`settings.daily_ai_cap`, currently 40).
  - About 110 s per attempt and up to 3 attempts.
  - The T5 loop is capped at 8 steps.
- **Edge Function secrets** (Supabase dashboard → Edge Functions → Secrets; never in the repository):
  - `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
  - Optionally `SITE_ORIGINS`, for extra website addresses allowed to come back from Google sign-in. The local preview and `https://keanuwidjaja.github.io` are already allowed in code.
  - `SUPABASE_URL` and the secret keys are provided by Supabase.
- **Function settings:** both functions are deployed with `verify_jwt: false` and check the caller's sign-in and role themselves. Current versions: `agent` v14, `sheet` v6.
- **Website config:** `site/config.js` holds the Project URL, the publishable key and the two function URLs. Nothing else may go there.

## 4. Tools and external integrations

- **Claude API:**
  - Called only from the `agent` function.
  - T5 is a Level 3 loop with four code tools: `look_up_past_spending`, `look_up_lessons`, `check_draft` and `submit_options`. Code refuses a submission until `checkOptions` passes. The model can't approve, spend, or change the limit.
- **Google Sheets:**
  - Read-only access (`spreadsheets.readonly`) to the Money Mastersheet, through OAuth.
  - The refresh token is kept in Supabase Vault (`google_token_get` / `google_token_save`) and never reaches the browser.
  - The OAuth callback is `…/functions/v1/sheet/callback`.
- **Failure behavior:**
  - AI timeouts, rate limits and 5xx errors are retried. An auth failure or refusal stops the run with a plain reason.
  - Google `invalid_grant` marks the sheet disconnected and asks the treasurer to reconnect.

## 5. Data, documents, and persistence

- **Tables (all with RLS, `revoke all` from anon and authenticated, and explicit grants):**
  - `people`, `settings`, `settings_history`
  - `sheet_connection`, `oauth_states`, `sheet_reads`, `funds_confirmations`
  - `planning_requests`, `task_runs` (drafts are saved here), `clarification_questions`, `clarification_answers`
  - `reviews`, `reviewed_results`, `problem_reports`
  - `post_event_reviews`, `lessons`
- **Permanence:** financial records are append-only.
  - Triggers `block_changes` and `guard_paused_and_cap` stop edits and deletes, and stop new work while BudgetPilot is paused or over the cap.
  - Every retry saves a new version.
- **Lessons:**
  - One lesson per post-event review. Each keeps its source, topic and expiry (1 year).
  - The only change allowed is the on/off switch, through `set_lesson_active` (treasurer only, needs a reason).
  - pg_cron job `budgetpilot-expire-lessons` (`15 8 * * *` UTC) switches expired lessons off.
- **Data used so far:** made-up data only. Real club data needs the instructor's OK first.

## 6. Workflow controls and human review

- **Flow:**
  - T1 register → T2 completeness → T3 questions (the treasurer answers or marks details unavailable) → T4 compare with past spending → T5 draft options (L3) → T6 review by a person → T7 revise and save the reviewed result.
  - After the event: `post_event` → lesson.
- **Human controls:**
  - The off switch (Paused) needs a reason.
  - An over-limit option needs a recorded sign-off.
  - Reviewer edits are re-checked by code.
  - Duplicate approvals are refused.
  - "Report a problem" sits beside each result.
  - Reserve percent and cap changes are logged with a reason.
- **Never rules** are enforced in code and the database:
  - no spending
  - no approving by AI
  - no lowering of the reserve by AI
  - money math only in code
  - input text treated as data
  - user text shown with `textContent`
- **Test mode:** `dry_run: true` on `agent` and `sheet` decides as usual but saves, sends and changes nothing. It answers with `status`, `reasons`, `dry_run`, `ms` and `usage`.
- **Schedules:** only the lesson-expiry cron job. There are no emails.

## 7. Setup, operation, and release runbook

1. **Local preview:**
   - Serve `our_team_agent/site` on port 5500 (for example VS Code Live Server) and open `http://localhost:5500`.
   - `?preview=treasurer` shows sample data without signing in (localhost only).
2. **Tests:** from the repository root run `node --test our_team_agent/tests/*.test.ts` (Node 22+; 50/50 should pass).
3. **Readiness:**
   - `GET https://uaultozpzbnppqwpjvuo.supabase.co/functions/v1/agent` should answer `ready: true`.
   - `GET …/functions/v1/sheet` should answer `google_connected: true`.
4. **Publish the website** (not yet done, see §9):
   - Push to `main` with GitHub Desktop.
   - In GitHub, set repository Settings → Pages → Source to **GitHub Actions**.
   - The "Publish website to GitHub Pages" workflow then deploys `our_team_agent/site`. It refuses to publish if a secret-looking value is in the folder.
5. **Backend changes:**
   - Apply new SQL as a new migration file; never edit an applied one.
   - Redeploy a function with every file in its folder.
6. **Logs:** Supabase dashboard → Edge Functions → Logs. Each run is also recorded in `task_runs` (seconds and tokens).
7. **Rollback:**
   - Website: revert the commit and the workflow republishes.
   - Functions: redeploy the previous files from Git.
   - Data can't be rolled back by a code revert, and records are permanent by design.

## 8. Verification evidence and limits

| Capability | Environment | Data mode | Observed result | Check | Gap |
| --- | --- | --- | --- | --- | --- |
| Pure code (money, parsing, checker, T5 tools, lessons) | Local Node | Made-up | 50/50 pass | `node --test our_team_agent/tests/*.test.ts` | — |
| G1–G7 flows | localhost:5500 → live Supabase | Made-up | Accepted by the team (see build record) | Walkthroughs in `build-record.md` | Corrections, unresolved and over-limit sign-off were not run end to end live |
| T5 Level 3 loop | Live, test mode | Made-up | 7 steps; options $950 / $950 / $800 within the limit | `dry_run` request | A saved (non-test) draft citing a lesson hasn't been seen on the website |
| Readiness / test mode | Live | — | Both functions answer GET; `dry_run` saves nothing | `curl` GET | — |
| Test-plan cases | — | — | **Not run** | — | `runtime/test-plan.md` doesn't exist yet |
| GitHub Pages | — | — | **Not published** | — | Waiting on a push and the Pages setting |

## 9. System engineer review register

| ID | Component | Finding | Next check / pass criterion | Status | Owner | Blocks release? |
| --- | --- | --- | --- | --- | --- | --- |
| R1 | `runtime/test-plan.md`, `HANDOFF.md` | There's no test plan, so no acceptance cases have been run and there's no HANDOFF.md | The team writes the plan with the Kit; every normal case passes in test mode | Open | Team | Yes. The final requires it |
| R2 | GitHub Pages | Not published yet | The site loads at the Pages URL; signing in, opening a request and "Connect Google" all work there | Open | Team | Yes |
| R3 | `settings.daily_ai_cap` (40) | Test-plan runs on several models may hit the cap | Check the cap before a test run; raise it with a reason if needed | Open | Treasurer | No |
| R4 | `settings.reserve_percent` | Changed from 30 to 10 during the demo | Decide the intended value and set it back with a reason | Open | Team | No |
| R5 | Google OAuth consent screen | Probably in "Testing" mode, which limits it to listed test users | Confirm the treasurer's Google account is a listed test user | Unverified | Team | No |
| R6 | Data | Only made-up data has been used | Get the instructor's OK before using real club data | Open | Team | Yes, for real use |

## 10. Maintenance references

- Specifications: `our_team_agent/agent/`. Plans and rules: `our_team_agent/runtime/`.
- T5 skill: `our_team_agent/skills/draft-budget-planning-options/`.
- Schema: `our_team_agent/supabase/migrations/`. Feature ledger and evidence: [`build-record.md`](build-record.md).
- Whoever changes the model, a table, a function or the hosting updates this file in the same commit.
