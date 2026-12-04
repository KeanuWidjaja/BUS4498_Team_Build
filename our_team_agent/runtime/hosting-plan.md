# Hosting plan

Written in plain words with the BUS 4498 Agent Builder Kit. Our AI assistant turns it into a GitHub Pages website and a Supabase backend, following `runtime/hosting-rules.md`. Where this plan and our task specifications disagree, this plan wins.

## Our project

- GitHub repository: https://github.com/KeanuWidjaja/BUS4498_Team_Build
- Our agent’s folder: `our_team_agent` (our plans are in `our_team_agent/runtime/`)
- Supabase project: https://uaultozpzbnppqwpjvuo.supabase.co
- Owner of the repository and the Supabase project: Keanu Widjaja
- Teammate: Angel Losoya, a collaborator on GitHub and a Developer in the Supabase organization
- We say “I’m working on it” and “pushed” in: imessage chat. One of us works at a time.

## What our agent does

For individuals and organizations managing recurring expenses, reduce average monthly overspending across food, clothing, events, and similar categories by 25%, measured by the difference between planned and actual spending, moving from a baseline established during the user’s first month to the target within 90 days, without making purchases or financial transfers, overriding user priorities, or presenting estimates as guaranteed outcomes. The agent will read receipts, have access to refund requests, and have access to fundraiser information.

## Our tasks

Use the tasks in our task specifications: `our_team_agent/agent/workflow-of-tasks.md` and `our_team_agent/agent/task-specs/`.

## Who can see or change what

All board members will be able to see what the agent gives, but the treasurer is the only one that is allowed to use the agent.

## External tools and applications

| # | Tool or application | What the agent uses it for | What it does with it | Most sensitive data it touches | How it connects |
|---|---|---|---|---|---|
| 1 | Google Spreadsheets | BudgetPilot reads the Money Mastersheet in read-only mode to analyze historical and planned spending. It does not write to or modify the spreadsheet. Because the data may not be current, the system displays the last update date and requires the treasurer to confirm current funds before making recommendations about available spending. | Reads from it | Confidential | A sign-in (OAuth) |

## Files people upload

photos of calendars, receipts, venmo balance screenshots
