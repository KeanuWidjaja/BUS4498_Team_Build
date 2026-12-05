// Tests for the Level 3 T5 tools (code only; no AI). Made-up data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { runTool, T5_TOOLS } from "../supabase/functions/agent/t5agent.ts";
import { comparePast, limits } from "../supabase/functions/agent/options.ts";

const CATS = ["Food", "Decorations", "Venue & Equipment", "Other"];
// deno-lint-ignore no-explicit-any
const reg: any = {
  categories: CATS, priorities: [{ text: "Food first" }], restrictions: [],
  events: [{ name: "Lunar New Year Night", date_text: "2/14/2027", needs: [{ item: "food", amount_cents: 60000, category: "Food" }] }],
};
const cmp = comparePast(reg, [{ row: 2, event: "Lunar New Year 2026", planned_cents: 50000, actual_cents: 55000 }], "read 4");
const lim = limits(105710, 10);
const lessons = [{ id: 7, lesson: "Food runs over with big turnout.", topic: "Food", created_at: "", expires_at: "2099-01-01", active: true }];
const ctx = () => ({ reg, cmp, lim, lessons, used: new Set<number>() });
const opt = (name: string, amt: number) => ({ name, summary: "s", allocations: [{ event: "Lunar New Year Night", category: "Food", amount_dollars: amt, basis: "supplied", note: "" }], assumptions: [{ text: "a", basis: "supplied" }], gains: ["g"], underfunded: [{ item: "u", note: "" }] });

test("L3 tools: the agent can choose among four permitted tools only", () => {
  assert.deepEqual(T5_TOOLS.map((t) => t.name), ["look_up_past_spending", "look_up_lessons", "check_draft", "submit_options"]);
  assert.equal(runTool("approve_budget", {}, ctx()).isError, true);
});

test("L3 tools: look-ups return code's data and record which lessons were used", () => {
  const c = ctx();
  assert.match(runTool("look_up_past_spending", { event: "Lunar New Year Night" }, c).content, /\$550\.00/);
  assert.equal(runTool("look_up_past_spending", { event: "Spring Gala" }, c).isError, true);
  assert.match(runTool("look_up_lessons", { category: "Food" }, c).content, /L-7/);
  assert.deepEqual([...c.used], [7]);
});

test("L3 tools: submission is refused until the draft passes the checker", () => {
  const bad = runTool("submit_options", { options: [opt("A", 600)], notes_for_reviewer: [] }, ctx());
  assert.equal(bad.isError, true);
  assert.equal(bad.draft, undefined);
  assert.match(bad.content, /at least two options within/);
  const check = runTool("check_draft", { options: [opt("A", 600), opt("B", 500)], notes_for_reviewer: [] }, ctx());
  assert.match(check.content, /Passes the checker.*\$600\.00/);
  const ok = runTool("submit_options", { options: [opt("A", 600), opt("B", 500)], notes_for_reviewer: [] }, ctx());
  assert.equal(ok.draft!.options.length, 2);
});
