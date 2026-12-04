# Examples (ALL MADE-UP)

Every file in this folder is **made-up test data**, labelled `"synthetic": true` inside. None of it is the club's real money, events, or rules.

| Example | What it tests | Files |
|---|---|---|
| 1. Lunar New Year Night Market | Normal case: the needs fit within the spending limit | `event-1-normal.input.json`, `event-1-normal.draft.json` |
| 2. Mid-Autumn Festival + two boba socials | Needs exceed the limit: two options within it, one flagged over-limit option held for the treasurer | `event-2-shortfall.input.json`, `event-2-shortfall.draft.json` |
| 3. Club jerseys, no past spending | No history to compare with; a lesson adds caution | `event-3-no-history.input.json`, `event-3-no-history.draft.json` |
| 4. Funds not confirmed | The treasurer hasn't confirmed current funds, so nothing is drafted | `event-4-unconfirmed.input.json`, `event-4-unconfirmed.draft.json` |
| Bad draft | The checker must catch an unflagged over-limit option, an overspent funding source, a missing trade-off, a wrong total, and a recommendation | `bad-draft.json` (checked against example 2's input) |

The budget rules are made up except rule 4 (fundraiser money can pay for any event), which Keanu confirmed on 2026-12-04.

Check a draft:

```bash
python -I scripts/check_options.py examples/event-1-normal.input.json examples/event-1-normal.draft.json
```
