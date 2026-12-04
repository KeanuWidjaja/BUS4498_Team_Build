"""Check a draft of budget planning options (BudgetPilot T5) against its input.

Usage: python -I check_options.py <input.json> <draft.json>

All money math happens here, in code: the spending limit, totals, unallocated
money, shortfalls, category caps, and funding-source limits. The script also
checks the draft's structure and looks for recommendation or guarantee wording.
It prints every problem it finds and exits with 0 (pass) or 1 (fail).
"""

import json
import re
import sys
from decimal import Decimal, ROUND_HALF_UP

CENT = Decimal("0.01")
BASES = {"supplied", "past_spending", "estimate", "lesson", "rule", "adjusted"}
ESTIMATE_BASES = {"estimate", "lesson"}
BANNED = [
    (r"\brecommend", "recommendation wording"),
    (r"\bbest option\b", "ranking wording"),
    (r"\bshould (choose|pick|go with|select)\b", "telling the requester what to choose"),
    (r"\bguarantee", "guarantee wording"),
    (r"\bdefinitely\b", "certainty wording"),
]


def money(value):
    """Turn a JSON number into cents; reject anything that is not a number."""
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        raise ValueError(f"not a number: {value!r}")
    return Decimal(str(value)).quantize(CENT, rounding=ROUND_HALF_UP)


def texts(obj):
    """Every string inside a JSON value."""
    if isinstance(obj, str):
        yield obj
    elif isinstance(obj, dict):
        for v in obj.values():
            yield from texts(v)
    elif isinstance(obj, list):
        for v in obj:
            yield from texts(v)


def check(inp, draft):
    problems = []
    add = problems.append

    funds = money(inp["available_funds"])
    reserve = Decimal(str(inp.get("reserve_percent", 10)))
    limit = (funds * (Decimal(100) - reserve) / Decimal(100)).quantize(CENT, rounding=ROUND_HALF_UP)
    summary = {"available_funds": funds, "reserve_percent": reserve, "spending_limit": limit}

    status = draft.get("status")
    if status not in {"drafted", "held", "failed"}:
        add(f"status must be drafted, held or failed, not {status!r}")
        return problems, summary
    if draft.get("request_id") != inp.get("request_id"):
        add("request_id does not match the input")

    # Funds not confirmed: nothing may be drafted.
    if inp.get("funds_confirmed_by_treasurer") is not True:
        if status != "held":
            add("the treasurer has not confirmed current funds, so the draft must be held")
        if draft.get("options"):
            add("no options may be drafted before the treasurer confirms current funds")
    if status == "held":
        if not draft.get("hold_reasons"):
            add("a held draft needs at least one plain hold reason")
        if draft.get("options"):
            add("a held draft has no options")
        return problems, summary
    if status == "failed":
        if not draft.get("failure_note"):
            add("a failed draft needs a failure_note")
        return problems, summary

    # Echoed figures must match the input and the code's arithmetic.
    for key, expected in (("available_funds", funds), ("spending_limit", limit)):
        try:
            if money(draft.get(key)) != expected:
                add(f"{key} is {draft.get(key)} but should be {expected}")
        except ValueError:
            add(f"{key} is missing or not a number")
    if Decimal(str(draft.get("reserve_percent", -1))) != reserve:
        add(f"reserve_percent should be {reserve}")

    categories = set(inp.get("categories", []))
    events = {e["name"] for e in inp.get("events", [])}
    sources = {s["name"]: s for s in inp.get("funds_sources") or []}
    rule_checks = inp.get("rule_checks") or {}
    caps = {k: Decimal(str(v)) for k, v in (rule_checks.get("category_share_caps_percent") or {}).items()}
    threshold = rule_checks.get("per_event_review_threshold")
    lesson_ids = {l["id"] for l in inp.get("lessons", [])}
    notes_text = " ".join(texts(draft.get("notes_for_reviewer", [])))

    options = draft.get("options") or []
    within, over, seen = 0, 0, []
    for opt in options:
        oid = opt.get("id", "?")
        tag = f"option {oid}"
        allocs = opt.get("allocations") or []
        if not allocs:
            add(f"{tag}: no allocations")
            continue
        total = Decimal(0)
        per_event, per_event_cat, per_source = {}, {}, {}
        for a in allocs:
            try:
                amt = money(a.get("amount"))
            except ValueError:
                add(f"{tag}: an allocation amount is not a number")
                continue
            if amt < 0:
                add(f"{tag}: negative amount for {a.get('event')} / {a.get('category')}")
            total += amt
            ev, cat = a.get("event"), a.get("category")
            if ev not in events:
                add(f"{tag}: event {ev!r} is not in the request")
            if cat not in categories:
                add(f"{tag}: category {cat!r} is not one of the organization's categories")
            if a.get("basis") not in BASES:
                add(f"{tag}: allocation {ev} / {cat} needs a basis ({', '.join(sorted(BASES))})")
            if a.get("basis") in ESTIMATE_BASES and a.get("is_estimate") is not True:
                add(f"{tag}: allocation {ev} / {cat} is an estimate but not labelled is_estimate")
            per_event[ev] = per_event.get(ev, Decimal(0)) + amt
            per_event_cat[(ev, cat)] = per_event_cat.get((ev, cat), Decimal(0)) + amt
            if sources:
                src = a.get("funding_source")
                if src not in sources:
                    add(f"{tag}: allocation {ev} / {cat} needs a funding_source from the input")
                else:
                    per_source[src] = per_source.get(src, Decimal(0)) + amt
                    allowed = sources[src].get("allowed_events")
                    if allowed is not None and ev not in allowed:
                        add(f"{tag}: {src} may not pay for {ev}")
        total = total.quantize(CENT)

        for src, used in per_source.items():
            if used > money(sources[src]["amount"]):
                add(f"{tag}: {src} is used for ${used} but only has ${money(sources[src]['amount'])}")
        for (ev, cat), amt in per_event_cat.items():
            if cat in caps and per_event[ev] > 0:
                share = amt / per_event[ev] * 100
                if share > caps[cat]:
                    add(f"{tag}: {cat} is {share:.1f}% of {ev}, above the {caps[cat]}% cap")
        if threshold is not None:
            for ev, amt in per_event.items():
                if amt > money(threshold) and ev not in notes_text:
                    add(f"{tag}: {ev} gets ${amt}, above ${money(threshold)}; name it in notes_for_reviewer")

        try:
            if money(opt.get("total")) != total:
                add(f"{tag}: total says {opt.get('total')} but the allocations add up to {total}")
        except ValueError:
            add(f"{tag}: total is missing or not a number")

        is_over = total > limit
        if is_over:
            over += 1
            if opt.get("over_limit") is not True:
                add(f"{tag}: ${total} is over the ${limit} limit but not flagged over_limit")
            if opt.get("needs_treasurer_signoff") is not True:
                add(f"{tag}: an over-limit option needs needs_treasurer_signoff: true")
            try:
                if money(opt.get("shortfall")) != total - limit:
                    add(f"{tag}: shortfall should be {total - limit}")
            except ValueError:
                add(f"{tag}: shortfall is missing or not a number")
            if bool(opt.get("over_funds")) != (total > funds):
                add(f"{tag}: over_funds should be {str(total > funds).lower()}")
        else:
            within += 1
            if opt.get("over_limit"):
                add(f"{tag}: flagged over_limit but ${total} is within the ${limit} limit")
            try:
                if money(opt.get("unallocated")) != limit - total:
                    add(f"{tag}: unallocated should be {limit - total}")
            except ValueError:
                add(f"{tag}: unallocated is missing or not a number")

        assumptions = opt.get("assumptions") or []
        if not assumptions:
            add(f"{tag}: needs at least one assumption")
        for s in assumptions:
            if s.get("basis") not in BASES:
                add(f"{tag}: assumption {s.get('text', '')[:40]!r} needs a basis")
            if s.get("basis") in ESTIMATE_BASES and s.get("is_estimate") is not True:
                add(f"{tag}: assumption {s.get('text', '')[:40]!r} is an estimate but not labelled")
        if not opt.get("gains"):
            add(f"{tag}: needs at least one gain")
        if not opt.get("underfunded"):
            add(f"{tag}: needs at least one underfunded or unaddressed item")

        key = sorted((a.get("event"), a.get("category"), str(a.get("amount"))) for a in allocs)
        if key in seen:
            add(f"{tag}: has the same allocations as another option")
        seen.append(key)
        summary[tag] = {"total": total, "over_limit": is_over}

    if within < 2:
        add(f"needs at least two options within the ${limit} limit (found {within})")
    if over > 1:
        add("at most one option may exceed the spending limit")

    for lid in draft.get("lessons_applied") or []:
        if lid not in lesson_ids:
            add(f"lesson {lid!r} was not in the input")

    for text in texts({"options": options, "notes": draft.get("notes_for_reviewer"),
                       "unresolved": draft.get("unresolved")}):
        for pattern, label in BANNED:
            if re.search(pattern, text, re.IGNORECASE):
                add(f"{label}: {text[:70]!r}")

    return problems, summary


def main(argv):
    if len(argv) != 3:
        print(__doc__.strip().splitlines()[2])
        return 2
    with open(argv[1], encoding="utf-8") as f:
        inp = json.load(f)
    with open(argv[2], encoding="utf-8") as f:
        draft = json.load(f)
    problems, summary = check(inp, draft)
    print(f"Request {inp.get('request_id')}: funds ${summary['available_funds']}, "
          f"reserve {summary['reserve_percent']}%, spending limit ${summary['spending_limit']}")
    for key, val in summary.items():
        if key.startswith("option"):
            flag = "  OVER LIMIT" if val["over_limit"] else ""
            print(f"  {key}: total ${val['total']}{flag}")
    if problems:
        print(f"FAIL: {len(problems)} problem(s)")
        for p in problems:
            print(f"  - {p}")
        return 1
    print("PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
