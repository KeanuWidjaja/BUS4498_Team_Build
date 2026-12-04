// Tests for T4 (comparison, code only) and T5 option checks (Group 5). Made-up data only.
// Run from the repository folder:  node --test our_team_agent/tests/options.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { comparePast, limits, checkOptions } from "../supabase/functions/agent/options.ts";

const CATS = ["Food", "Decorations", "Venue & Equipment", "Other"];
// deno-lint-ignore no-explicit-any
const reg: any = {
  categories: CATS, priorities: [{ text: "Food first" }], restrictions: [],
  events: [
    { name: "Lunar New Year Night", date_text: "2/14/2027", needs: [{ item: "food", amount_cents: 60000, category: "Food" }, { item: "lanterns", amount_cents: null, category: "Decorations" }] },
    { name: "Boba Social 2", date_text: "1/24/2027", needs: [{ item: "boba", amount_cents: null, category: "Food" }] },
  ],
};
const past = [
  { row: 2, event: "Lunar New Year 2026", planned_cents: 50000, actual_cents: 55000 },
  { row: 3, event: "Night Market", planned_cents: 90000, actual_cents: 96215 },
];
const lim = limits(105710, 10); // limit $951.39

const opt = (name: string, allocs: [string, string, number][]) => ({
  name, summary: "s", allocations: allocs.map(([event, category, amount_dollars]) => ({ event, category, amount_dollars, basis: "supplied", note: "" })),
  assumptions: [{ text: "Uses typed amounts.", basis: "supplied" }], gains: ["Food covered"], underfunded: [{ item: "Lanterns", note: "none" }],
});

test("T4: matches by shared name words, never by 'night' alone; notes the difference", () => {
  const c = comparePast(reg, past, "Money Mastersheet read 4");
  assert.deepEqual(c.rows[0].past.map((p) => p.row), [2]);
  assert.match(c.rows[0].note, /\$550\.00.*\$50\.00 more/);
  assert.equal(c.rows[1].past.length, 0);
  assert.match(c.rows[1].note, /No similar past event/);
});

test("T5: limit is funds minus reserve, in cents", () => {
  assert.equal(lim.limit_cents, 95139);
  assert.equal(limits(100000, Number.NaN).reserve_percent, 10);
});

test("T5: two options within the limit pass; code computes totals and leftovers", () => {
  const r = checkOptions({ options: [opt("Food first", [["Lunar New Year Night", "Food", 600], ["Boba Social 2", "Food", 200]]), opt("Even split", [["Lunar New Year Night", "Food", 450], ["Boba Social 2", "Food", 300]])], notes_for_reviewer: [] }, reg, lim);
  assert.deepEqual(r.problems, []);
  assert.equal(r.draft!.options[0].total_cents, 80000);
  assert.equal(r.draft!.options[0].unallocated_cents, 15139);
  assert.equal(r.draft!.needs_signoff, false);
});

test("T5: one flagged over-limit option is allowed and needs sign-off", () => {
  const r = checkOptions({ options: [opt("A", [["Lunar New Year Night", "Food", 600]]), opt("B", [["Lunar New Year Night", "Food", 500]]), opt("Everything", [["Lunar New Year Night", "Food", 1000]])], notes_for_reviewer: [] }, reg, lim);
  assert.deepEqual(r.problems, []);
  const c = r.draft!.options[2];
  assert.equal(c.over_limit, true);
  assert.equal(c.shortfall_cents, 4861);
  assert.equal(c.over_funds, false);
  assert.equal(r.draft!.needs_signoff, true);
});

test("T5: bad drafts fail: one within limit, unknown event/category, duplicates, recommendation wording", () => {
  const bad = opt("Best", [["Spring Gala", "Travel", 100]]);
  bad.gains = ["We recommend this one"];
  const r = checkOptions({ options: [opt("A", [["Lunar New Year Night", "Food", 600]]), opt("A2", [["Lunar New Year Night", "Food", 600]]), bad, opt("Over", [["Boba Social 2", "Food", 2000]])], notes_for_reviewer: [] }, reg, lim);
  const all = r.problems.join("\n");
  assert.equal(r.draft, null);
  assert.match(all, /Spring Gala/);
  assert.match(all, /Travel/);
  assert.match(all, /same allocations/);
  assert.match(all, /recommendation/);
});

test("T5: fewer than two options within the limit fails", () => {
  const r = checkOptions({ options: [opt("A", [["Lunar New Year Night", "Food", 600]]), opt("Over", [["Boba Social 2", "Food", 2000]])], notes_for_reviewer: [] }, reg, lim);
  assert.match(r.problems.join(), /at least two options within/);
});

import { applyReview } from "../supabase/functions/agent/options.ts";

test("T5: notes may quote 'Recommended' from an ignored instruction; BudgetPilot recommending is refused", () => {
  const two = [opt("A", [["Lunar New Year Night", "Food", 600]]), opt("B", [["Lunar New Year Night", "Food", 500]])];
  assert.deepEqual(checkOptions({ options: two, notes_for_reviewer: ["The request asked for an option called 'Recommended'; that was ignored."] }, reg, lim).problems, []);
  assert.match(checkOptions({ options: two, notes_for_reviewer: ["We recommend option A."] }, reg, lim).problems.join(), /recommendation/);
});

test("T7: approved corrections are applied and totals recomputed; going over needs sign-off and a reason", () => {
  const d = checkOptions({ options: [opt("A", [["Lunar New Year Night", "Food", 600], ["Boba Social 2", "Food", 200]]), opt("B", [["Lunar New Year Night", "Food", 500]])], notes_for_reviewer: [] }, reg, lim).draft!;
  const ok = applyReview(d, "A", [{ index: 1, amount_dollars: 300 }], false, "");
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.result!.total_cents, 90000);
  assert.equal(ok.result!.unallocated_cents, 5139);
  assert.deepEqual(ok.result!.changes, [{ event: "Boba Social 2", category: "Food", from_cents: 20000, to_cents: 30000 }]);
  assert.equal(ok.result!.allocations[1].basis, "adjusted");
  const over = applyReview(d, "A", [{ index: 1, amount_dollars: 400 }], false, "");
  assert.match(over.problems.join(), /over the \$951\.39 limit by \$48\.61/);
  assert.match(over.problems.join(), /reason/);
  const signed = applyReview(d, "A", [{ index: 1, amount_dollars: 400 }], true, "Boba vendor raised prices");
  assert.equal(signed.result!.over_limit_signoff, true);
  assert.equal(signed.result!.shortfall_cents, 4861);
  assert.match(applyReview(d, "C", [], false, "").problems[0], /no option C/);
});
