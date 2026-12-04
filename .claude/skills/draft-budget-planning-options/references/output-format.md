# Input and output format

## Input

One JSON object (the planning-input record from T1, plus T4's comparison, the reserve setting, and relevant lessons):

| Field | Meaning |
|---|---|
| `request_id` | The request this draft belongs to |
| `currency` | For example `USD` |
| `available_funds` | Number |
| `funds_confirmed_by_treasurer` | `true` only after the treasurer confirms current funds in the app |
| `funds_note` | Where the funds figure came from (for example the Money Mastersheet's last update date) |
| `funds_sources` | Optional: `[{name, amount, allowed_events (list or null), rule}]` |
| `reserve_percent` | From the app's settings (default 10) |
| `categories` | The organization's spending categories |
| `priorities` | The requester's priorities, most important first |
| `rule_checks` | Optional: `category_share_caps_percent` `{category: percent}`, `per_event_review_threshold` |
| `events` | `[{name, date, cultural_event, expected_attendance, needs: [{category, requested_amount, note}]}]` |
| `comparison` | From T4: `[{event, category, planned, past, past_source, note, is_estimate}]`; `past` may be `null` |
| `lessons` | Up to 10 relevant active lessons: `[{id, topic, lesson, learned_from}]` |

## Draft (JSON)

```json
{
  "request_id": "EX-001",
  "status": "drafted",
  "hold_reasons": [],
  "failure_note": null,
  "currency": "USD",
  "available_funds": 2400,
  "reserve_percent": 10,
  "spending_limit": 2160,
  "options": [
    {
      "id": "A",
      "name": "Food covered first",
      "summary": "One sentence on how this option splits the money.",
      "allocations": [
        {"event": "Lunar New Year Night Market", "category": "Food", "amount": 1225, "funding_source": null,
         "basis": "estimate", "is_estimate": true, "note": "Estimate: last year's $8.75 per person × 140 expected."}
      ],
      "total": 1225,
      "unallocated": 935,
      "over_limit": false,
      "over_funds": false,
      "shortfall": 0,
      "needs_treasurer_signoff": false,
      "assumptions": [{"text": "…", "basis": "past_spending", "is_estimate": false}],
      "gains": ["…"],
      "underfunded": [{"item": "…", "gap_amount": 40, "note": "…"}]
    }
  ],
  "lessons_applied": [],
  "unresolved": [],
  "notes_for_reviewer": []
}
```

- `status`: `drafted`, `held` (nothing drafted; `hold_reasons` say why), or `failed` (`failure_note` says why).
- `funding_source`: the source's name when the input lists `funds_sources`; otherwise `null`.
- `gap_amount`: a number when the gap is known, otherwise `null`.

## Readable layout

After the JSON, show this for the reviewer:

```
Draft budget options: <request_id> (DRAFT, for review)
Available funds $X · reserve Y% · spending limit $Z
Funds: <funds_note>

Option A: <name>  (total $…, $… unallocated)
| Event | Category | Amount | Basis |
|---|---|---|---|
Assumptions: …   (estimates marked "estimate")
Gains: …
Left underfunded: …

Option C: <name>  ⚠ OVER THE LIMIT by $… (needs treasurer sign-off)
…

Lessons applied: …
Unresolved: …
Notes for the reviewer: …
```

Do not add a "recommended" marker or rank the options.
