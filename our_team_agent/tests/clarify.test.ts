// Tests for T3 questions and recorded answers (Group 4). Made-up data only.
// Run from the repository folder:  node --test our_team_agent/tests/clarify.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  readForm, checkFunds, checkRegistration, assess, findingsFrom, checkQuestions, readAnswers, t1Prompt, formSources,
  type Confirmation,
} from "../supabase/functions/agent/planning.ts";

const CATS = ["Food", "Decorations", "Clothing & Merch", "Venue & Equipment", "Supplies", "Marketing", "Other"];
const conf: Confirmation = { id: 7, sheet_read_id: 4, wallet_cents: 74210, venmo_cents: 31500, total_cents: 105710, confirmed_at: "2026-12-04T22:30:00Z" };
const latest = { id: 4, total_cents: 105710, events_count: 7 };
const body = {
  title: "Winter quarter TEST",
  request_text: "Help me split our money between Lunar New Year Night and a boba social.",
  events: [
    { name: "Lunar New Year Night", date: "2/14/2027", needs: "food for 80 people, lanterns", amount: "$600" },
    { name: "Boba Social 2", date: "", needs: "boba for 40", amount: "" },
  ],
  priorities: "",
  stated_funds_text: "",
};
const { form } = readForm(body);
const funds = checkFunds("", conf, latest);
const ai = {
  events: [
    { name: "Lunar New Year Night", source: "request form: event 1 name", date_text: "2/14/2027", date_iso: "2027-02-14", date_source: "request form: event 1 date",
      needs: [{ item: "food for 80 people", amount_text: "$600", category: "Food", source: "request form: event 1 amount" }, { item: "lanterns", amount_text: null, category: "Decorations", source: "request form: event 1 needs" }] },
    { name: "Boba Social 2", source: "request form: event 2 name", date_text: null, date_iso: null, date_source: null,
      needs: [{ item: "boba for 40", amount_text: null, category: "Food", source: "request form: event 2 needs" }] },
  ],
  priorities: [], restrictions: [], not_provided: [], conflicts: [],
};
const reg = checkRegistration(ai, form, false, CATS, funds, latest);
const unclear = { unclear: [{ detail: "Lantern quantity isn't given.", related_input: "event 1 needs", clarification_needed: "How many?", required: false }] };
const a = assess(reg, null, unclear);

test("findings: one per missing date, missing priorities, and unclear item, in order", () => {
  const f = findingsFrom(reg, a);
  assert.deepEqual(f.map((x) => x.id), ["F1", "F2", "F3"]);
  assert.match(f[0].detail, /No date for Boba Social 2/);
  assert.match(f[1].detail, /No priorities/);
  assert.equal(f[2].kind, "unclear");
  assert.equal(f[2].required, false);
});

test("questions: one per gap passes; the order follows the gaps", () => {
  const f = findingsFrom(reg, a);
  const q = checkQuestions({ questions: [
    { finding_id: "F2", question: "What matters most to you in this budget, in order?", why: "Options follow your priorities." },
    { finding_id: "F1", question: "When is Boba Social 2?", why: "Dates decide which money is available." },
    { finding_id: "F3", question: "How many lanterns do you need?", why: "The cost depends on the number." },
  ] }, f, form);
  assert.equal(q.problem, null);
  assert.deepEqual(q.questions.map((x) => x.finding_id), ["F1", "F2", "F3"]);
});

test("questions: a missing question fails the check", () => {
  const f = findingsFrom(reg, a);
  const q = checkQuestions({ questions: [{ finding_id: "F1", question: "When is Boba Social 2?", why: "" }] }, f, form);
  assert.match(q.problem!, /no question for F2.*no question for F3/);
});

test("questions: a suggested value or a number nobody typed fails the check", () => {
  const f = findingsFrom(reg, a).slice(0, 1);
  assert.match(checkQuestions({ questions: [{ finding_id: "F1", question: "Is Boba Social 2 on 1/24/2027?", why: "" }] }, f, form).problem!, /1\/24\/2027/);
  assert.match(checkQuestions({ questions: [{ finding_id: "F1", question: "When is Boba Social 2, for example next Friday?", why: "" }] }, f, form).problem!, /suggests a value/);
  // a number the treasurer typed is fine
  assert.equal(checkQuestions({ questions: [{ finding_id: "F1", question: "When is the boba social for 40 people?", why: "" }] }, f, form).problem, null);
});

test("answers: blanks become unanswered; answers for other questions are refused", () => {
  const r = readAnswers({ answers: [{ question_id: 11, text: " 1/24/2027 " }, { question_id: 99, text: "x" }] }, [11, 12]);
  assert.deepEqual(r.answers, [{ question_id: 11, text: "1/24/2027" }, { question_id: 12, text: null }]);
  assert.equal(r.errors.length, 1);
});

test("answers become sources the AI's record can point to, and are fenced as data", () => {
  const f2 = { ...form, answers: [{ no: 1, question: "When is Boba Social 2?", text: "1/24/2027" }] };
  assert.equal(formSources(f2)["answer to question 1"], "1/24/2027");
  const p = t1Prompt(f2, CATS, false);
  assert.match(p.user, /<questions_asked>/);
  assert.match(p.system, /answer to question N/);
  const ai2 = structuredClone(ai);
  ai2.events[1].date_text = "1/24/2027"; ai2.events[1].date_source = "answer to question 1";
  const reg2 = checkRegistration(ai2, f2, false, CATS, funds, latest);
  assert.equal(reg2.events[1].date_text, "1/24/2027");
  // the same date claimed from the form (where it isn't) is refused
  ai2.events[1].date_source = "request form: event 2 date";
  assert.equal(checkRegistration(ai2, f2, false, CATS, funds, latest).events[1].date_text, null);
});
