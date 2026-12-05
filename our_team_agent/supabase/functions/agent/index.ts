// BudgetPilot · `agent` Edge Function: the workflow controller.
//
// Group 1: readiness, off switch, test mode skeleton.
// Group 3: a new planning request runs T1 (register inputs) then T2 (completeness check).
// Group 5+: T5 runs as a Level 3 agent loop (t5agent.ts): the model picks its own tool steps;
//          code checks every draft and refuses submission until it passes.
// Group 4: when details are missing, T3 drafts one question per gap; answers start a new input
//          version, and T1/T2 run again on the form plus every answer so far.
//
// GET     → readiness, without calling any AI (hosting-rules.md rule 14).
// POST    → {action: "start", ...form}  a new planning request (treasurer only)
//           {action: "continue", request_id}  run the next step (after a retry wait)
//           {action: "answer", request_id, answers: [{question_id, text}], unavailable?: true}
//           {action: "review", request_id, outcome: "approved"|"corrections"|"unresolved", option_id?,
//            amounts?: [{index, amount_dollars}], notes?, over_limit_signoff?}  (Group 6; T6 + T7 in code)
//           {action: "post_event", result_id, actuals: [{category, amount}], attendance?, reasons}
//            (Group 7: saves the post-event review, then learns one lesson from it)
//           dry_run: true decides as usual but saves nothing (permission-rules.md rule 10);
//           "model" may be one of TEST_MODELS, in test mode only.
// OPTIONS → CORS preflight. Every answer carries CORS headers (rule 6).
//
// The controller, not the model, owns the workflow: it checks the off switch and the daily AI
// limit, decides holds, validates every AI answer in planning.ts, and writes one permanent
// task_runs row per attempt. Each attempt is its own call (60 s limit per task attempt, up to
// 2 retries 10 s apart, per the T1/T2 specifications); the website waits and calls "continue".
// Deployed with JWT verification off; it checks the treasurer's sign-in itself (rule 5).
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import Anthropic from "npm:@anthropic-ai/sdk@0.131.0";
import {
  readForm, checkFunds, checkRegistration, assess, t1Prompt, t2Prompt, T1_SCHEMA, T2_SCHEMA,
  findingsFrom, t3Prompt, checkQuestions, readAnswers, T3_SCHEMA,
  type PlanningForm, type Confirmation, type LatestRead, type Registration, type Assessment, type Answer,
} from "./planning.ts";
import { readPostEvent, lessonPrompt, checkLesson, relevantLessons, lessonsBlock, LESSON_SCHEMA, type Lesson } from "./lessons.ts";
import { T5_TOOLS, t5AgentPrompt, runTool, MAX_STEPS, type Step } from "./t5agent.ts";
import { comparePast, limits, t5Prompt, checkOptions, applyReview, T5_SCHEMA, type Comparison, type Draft, type PastEvent, type AmountEdit } from "./options.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const STATUSES = ["paused", "not_ready", "refused", "held", "retrying", "failed", "needs_details", "ready_for_comparison", "options_ready", "needs_signoff", "reviewed"];
const MODEL = "claude-haiku-5-5"; // chosen 2026-12-04 (Stage 5): cheapest, for every AI task
const TEST_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const ATTEMPT_MS = 60_000;
const MAX_ATTEMPTS = 3; // first try + 2 retries
const RETRY_WAIT_S: Record<string, number> = { T1: 10, T2: 10, T3: 30, T5: 10 }; // per the task specifications

function reply(body: Record<string, unknown>, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

function secretKey(): string {
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try {
      const keys = JSON.parse(raw);
      if (keys?.default) return keys.default;
    } catch { /* fall through */ }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
}

const db = createClient(Deno.env.get("SUPABASE_URL")!, secretKey(), { auth: { persistSession: false } });
// The AI key is read on every request, so a key added or replaced in Supabase secrets works
// without redeploying.
let clientKey = "";
let client: Anthropic | null = null;
function ai(): Anthropic | null {
  const key = (Deno.env.get("ANTHROPIC_API_KEY") ?? "").trim();
  if (!key) return null;
  if (key !== clientKey) { clientKey = key; client = new Anthropic({ apiKey: key }); }
  return client;
}
// Names only (never values) of secrets that look like an AI key, to spot a misspelled name.
function aiKeyLookalikes(): string[] {
  return Object.keys(Deno.env.toObject()).filter((n) => /anthropic|claude|ai_?key/i.test(n) && n !== "ANTHROPIC_API_KEY");
}

async function readSettings(): Promise<Record<string, unknown>> {
  const { data, error } = await db.from("settings").select("key, value");
  if (error) throw new Error(`Could not read settings: ${error.message}`);
  return Object.fromEntries((data ?? []).map((r) => [r.key, r.value]));
}

async function caller(req: Request): Promise<{ id: string; role: string | null } | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return null;
  const { data: person } = await db.from("people").select("role").eq("user_id", data.user.id).maybeSingle();
  return { id: data.user.id, role: person?.role ?? null };
}

async function aiRunsToday(): Promise<number> {
  const { data, error } = await db.rpc("ai_runs_today");
  if (error) throw new Error(`Could not count today's AI runs: ${error.message}`);
  return Number(data ?? 0);
}

async function fundsContext(): Promise<{ confirmation: Confirmation | null; latest: LatestRead | null }> {
  const [{ data: c }, { data: r }] = await Promise.all([
    db.from("funds_confirmations").select("id, sheet_read_id, wallet_cents, venmo_cents, total_cents, confirmed_at").order("id", { ascending: false }).limit(1).maybeSingle(),
    db.from("sheet_reads").select("id, total_cents, events").order("id", { ascending: false }).limit(1).maybeSingle(),
  ]);
  return {
    confirmation: c ?? null,
    latest: r ? { id: r.id, total_cents: r.total_cents, events_count: Array.isArray(r.events) ? r.events.length : 0 } : null,
  };
}

function categoriesFrom(settings: Record<string, unknown>): string[] {
  return String(settings.categories ?? "").split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 30);
}

async function photoBlock(path: string | null): Promise<Anthropic.ImageBlockParam | null> {
  if (!path) return null;
  const { data, error } = await db.storage.from("calendar-photos").download(path);
  if (error || !data) throw new Error("The calendar photo could not be opened.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  const type = ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(data.type) ? data.type : "image/jpeg";
  return { type: "image", source: { type: "base64", media_type: type as "image/jpeg", data: btoa(bin) } };
}

// ---------------- the model call ----------------
class Retryable extends Error {}
class Final extends Error {}

type Usage = { model: string; input_tokens: number; output_tokens: number };

async function callModel(model: string, system: string, user: string, schema: unknown, image: Anthropic.ImageBlockParam | null): Promise<{ data: unknown; usage: Usage }> {
  const anthropic = ai();
  if (!anthropic) throw new Final("The AI key isn't set up yet (ANTHROPIC_API_KEY in Supabase secrets).");
  const content: Anthropic.ContentBlockParam[] = image ? [image, { type: "text", text: user }] : [{ type: "text", text: user }];
  let res: Anthropic.Message;
  try {
    res = await anthropic.messages.create({
      model,
      max_tokens: 12000,
      system,
      messages: [{ role: "user", content }],
      // deno-lint-ignore no-explicit-any
      output_config: { effort: "low", format: { type: "json_schema", schema } } as any,
    }, { timeout: ATTEMPT_MS, maxRetries: 0 });
  } catch (err) {
    if (err instanceof Anthropic.APIConnectionError) throw new Retryable("The AI service didn't answer in time.");
    if (err instanceof Anthropic.RateLimitError) throw new Retryable("The AI service is busy (rate limit).");
    if (err instanceof Anthropic.AuthenticationError) throw new Final("The AI key was refused. Check ANTHROPIC_API_KEY in Supabase secrets.");
    if (err instanceof Anthropic.APIError && typeof err.status === "number" && err.status >= 500) throw new Retryable(`The AI service had a temporary problem (${err.status}).`);
    if (err instanceof Anthropic.APIError) throw new Final(`The AI service refused the request (${err.status ?? "?"}): ${err.message}`);
    throw err;
  }
  const usage = { model, input_tokens: res.usage.input_tokens, output_tokens: res.usage.output_tokens };
  if (res.stop_reason === "refusal") throw Object.assign(new Final("The AI declined this request. It's held for you to look at."), { usage });
  if (res.stop_reason === "max_tokens") throw Object.assign(new Final("The AI's answer was cut off."), { usage });
  const text = res.content.filter((b) => b.type === "text").map((b) => (b as Anthropic.TextBlock).text).join("");
  try {
    return { data: JSON.parse(text), usage };
  } catch {
    throw Object.assign(new Final("The AI's answer wasn't readable."), { usage });
  }
}

// ---------------- T5 agent loop (Level 3) ----------------
function apiError(err: unknown): Error {
  if (err instanceof Anthropic.APIConnectionError) return new Retryable("The AI service didn't answer in time.");
  if (err instanceof Anthropic.RateLimitError) return new Retryable("The AI service is busy (rate limit).");
  if (err instanceof Anthropic.AuthenticationError) return new Final("The AI key was refused. Check ANTHROPIC_API_KEY in Supabase secrets.");
  if (err instanceof Anthropic.APIError && typeof err.status === "number" && err.status >= 500) return new Retryable(`The AI service had a temporary problem (${err.status}).`);
  if (err instanceof Anthropic.APIError) return new Final(`The AI service refused the request (${err.status ?? "?"}): ${err.message}`);
  return err as Error;
}

// The model chooses its next step (a tool) each turn; code runs the tool and answers. Ends when a
// submission passes the checker, or fails (retryable) after MAX_STEPS turns or ~110 s.
async function runT5Loop(model: string, system: string, user: string, ctx: Parameters<typeof runTool>[2], steps: Step[]): Promise<{ data: unknown; usage: Usage }> {
  const anthropic = ai();
  if (!anthropic) throw new Final("The AI key isn't set up yet (ANTHROPIC_API_KEY in Supabase secrets).");
  const usage: Usage = { model, input_tokens: 0, output_tokens: 0 };
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: user }];
  const deadline = Date.now() + 110_000;
  for (let turn = 1; turn <= MAX_STEPS; turn++) {
    const left = deadline - Date.now();
    if (left < 5_000) break;
    let res: Anthropic.Message;
    try {
      res = await anthropic.messages.create({
        model, max_tokens: 8000, system, messages,
        tools: T5_TOOLS as unknown as Anthropic.Tool[],
        // deno-lint-ignore no-explicit-any
        output_config: { effort: "low" } as any,
      }, { timeout: Math.min(ATTEMPT_MS, left), maxRetries: 0 });
    } catch (err) {
      throw Object.assign(apiError(err), { usage });
    }
    usage.input_tokens += res.usage.input_tokens;
    usage.output_tokens += res.usage.output_tokens;
    if (res.stop_reason === "refusal") throw Object.assign(new Final("The AI declined this request. It's held for you to look at."), { usage });
    messages.push({ role: "assistant", content: res.content });
    const calls = res.content.filter((b) => b.type === "tool_use") as Anthropic.ToolUseBlock[];
    if (!calls.length) {
      steps.push({ tool: "(no tool)", input: "", result: "reminded to use the tools and submit", ok: false });
      messages.push({ role: "user", content: "Continue with the tools. You must finish by calling submit_options with a draft that passes the checker." });
      continue;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    let submitted: unknown = null;
    for (const c of calls.slice(0, 6)) {
      const r = runTool(c.name, (c.input ?? {}) as Record<string, unknown>, ctx);
      steps.push(r.step);
      results.push({ type: "tool_result", tool_use_id: c.id, content: r.content, is_error: r.isError });
      if (r.draft) submitted = c.input;
    }
    for (const c of calls.slice(6)) results.push({ type: "tool_result", tool_use_id: c.id, content: "Skipped: at most 6 tool calls per step.", is_error: true });
    if (submitted) return { data: submitted, usage };
    messages.push({ role: "user", content: results });
  }
  throw Object.assign(new Retryable(`The drafting agent didn't submit options that pass the checks within ${MAX_STEPS} steps.`), { usage });
}

// ---------------- the workflow ----------------
type RunState = {
  dryRun: boolean;
  model: string;
  started: number;
  usage: { model: string; input_tokens: number; output_tokens: number };
  checked: string[];
  version: number; // input version: 1 for what was typed, +1 for each round of answers
};

function addUsage(st: RunState, u: Usage | undefined) {
  if (!u) return;
  st.usage.input_tokens += u.input_tokens;
  st.usage.output_tokens += u.output_tokens;
}

async function setStatus(st: RunState, requestId: string | null, status: string, holdReason: string | null) {
  if (st.dryRun || !requestId) return;
  const { error } = await db.from("planning_requests").update({ status, hold_reason: holdReason }).eq("id", requestId);
  if (error) throw new Error(`Could not update the request: ${error.message}`);
}

async function saveRun(st: RunState, requestId: string | null, row: Record<string, unknown>) {
  if (st.dryRun || !requestId) return;
  const { error } = await db.from("task_runs").insert({ request_id: requestId, input_version: st.version, ...row });
  if (error) throw new Error(error.message);
}

async function priorRuns(st: RunState, requestId: string | null, task: string) {
  if (!requestId || st.dryRun) return { done: null, attempts: 0 };
  const { data } = await db.from("task_runs").select("attempt, status, output").eq("request_id", requestId).eq("task", task).eq("input_version", st.version).order("attempt");
  const rows = data ?? [];
  return { done: rows.find((r) => r.status === "completed") ?? null, attempts: rows.length };
}

// Runs one task attempt with the spec's retry rules. Returns the parsed AI data, or a reply to send.
async function attempt(st: RunState, requestId: string | null, task: "T1" | "T2" | "T3" | "T5", system: string, user: string, schema: unknown, image: Anthropic.ImageBlockParam | null,
  check?: (data: unknown) => string | null, runner?: () => Promise<{ data: unknown; usage: Usage }>)
  : Promise<{ data: unknown; ms: number; usage: Usage } | { stop: Response }> {
  const prior = await priorRuns(st, requestId, task);
  const n = prior.attempts + 1;
  if (n > MAX_ATTEMPTS) return { stop: await fail(st, requestId, task, `${task} already used all ${MAX_ATTEMPTS} attempts.`) };
  const t0 = Date.now();
  try {
    const out = runner ? await runner() : await callModel(st.model, system, user, schema, image);
    const problem = check ? check(out.data) : null;
    if (problem) throw Object.assign(new Retryable(problem), { usage: out.usage });
    addUsage(st, out.usage);
    return { data: out.data, ms: Date.now() - t0, usage: out.usage };
  } catch (err) {
    const ms = Date.now() - t0;
    const u = (err as { usage?: Usage }).usage;
    addUsage(st, u);
    const base = { task, attempt: n, error: (err as Error).message, model: st.model, input_tokens: u?.input_tokens ?? null, output_tokens: u?.output_tokens ?? null, ms };
    if (err instanceof Retryable && n < MAX_ATTEMPTS) {
      await saveRun(st, requestId, { ...base, status: "retry_scheduled" });
      const wait = RETRY_WAIT_S[task];
      st.checked.push(`${task} attempt ${n}: ${(err as Error).message} Retry in ${wait} s.`);
      return { stop: done(st, requestId, "retrying", [`${(err as Error).message} BudgetPilot will try again in ${wait} seconds (attempt ${n + 1} of ${MAX_ATTEMPTS}).`], { retry_in_seconds: wait }) };
    }
    await saveRun(st, requestId, { ...base, status: "failed" });
    return { stop: await fail(st, requestId, task, (err as Error).message) };
  }
}

const TASK_LABEL: Record<string, string> = { T1: "Registering the request", T2: "The completeness check", T3: "Drafting your questions", T5: "T5 failed: drafting budget options" };
async function fail(st: RunState, requestId: string | null, task: string, why: string): Promise<Response> {
  // T3: no partial or unchecked questions are shown; the request is held for the treasurer.
  // T5: never passed on to review; held for the treasurer (R12).
  const status = task === "T3" || task === "T5" ? "held" : "failed";
  const reason = `${TASK_LABEL[task] ?? task} didn't finish: ${why} What you typed is kept.`;
  await setStatus(st, requestId, status, reason);
  return done(st, requestId, status, [reason]);
}

function done(st: RunState, requestId: string | null, status: string, reasons: string[], extra: Record<string, unknown> = {}): Response {
  return reply({
    ok: true, status, request_id: requestId, reasons, ...extra, checked: st.checked, dry_run: st.dryRun,
    ms: Date.now() - st.started, usage: st.usage.input_tokens || st.usage.output_tokens ? st.usage : null,
  });
}

async function runWorkflow(st: RunState, requestId: string | null, form: PlanningForm, photoPath: string | null): Promise<Response> {
  const settings = await readSettings();
  const categories = categoriesFrom(settings);
  const cap = Number(settings.daily_ai_cap ?? 0);
  st.checked.push(`paused = ${settings.paused === true}`, `daily_ai_cap = ${cap}`, `categories = ${categories.length}`);
  if (settings.paused === true) return done(st, requestId, "paused", ["BudgetPilot is paused by the treasurer. No AI was called."]);
  if (!ai()) return done(st, requestId, "not_ready", ["The AI key isn't set up yet. Your team adds ANTHROPIC_API_KEY in Supabase → Edge Functions → Secrets. What you typed is kept."]);
  const used = await aiRunsToday();
  st.checked.push(`AI runs today = ${used}`);
  if (used >= cap) {
    await setStatus(st, requestId, "held", `The daily AI limit (${cap}) is reached. Continue tomorrow or raise the limit in Settings.`);
    return done(st, requestId, "held", [`The daily AI limit (${cap}) is reached. Nothing was sent to the AI.`]);
  }

  const { confirmation, latest } = await fundsContext();
  const funds = checkFunds(form.stated_funds_text, confirmation, latest);
  const image = await photoBlock(photoPath);

  // ---- T1 · Register supplied budget inputs ----
  let registration: Registration;
  const t1Prior = await priorRuns(st, requestId, "T1");
  if (t1Prior.done) {
    registration = t1Prior.done.output as Registration;
    st.checked.push("T1 already completed; reused.");
  } else {
    const p = t1Prompt(form, categories, Boolean(image));
    const r = await attempt(st, requestId, "T1", p.system, p.user, T1_SCHEMA, image);
    if ("stop" in r) return r.stop;
    registration = checkRegistration(r.data, form, Boolean(image), categories, funds, latest);
    await saveRun(st, requestId, { task: "T1", attempt: t1Prior.attempts + 1, status: "completed", output: registration, model: st.model, input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens, ms: r.ms });
    await setStatus(st, requestId, "registered", null);
    st.checked.push(`T1 registered ${registration.events.length} events; code removed or added ${registration.checks.length} entries.`);
  }

  // ---- Holds before planning (Ask first #1; A1, P5) ----
  if (funds.hold) {
    await setStatus(st, requestId, "held", funds.hold);
    return done(st, requestId, "held", [funds.hold], { registration });
  }

  // ---- T2 · Check input completeness ----
  const t2Prior = await priorRuns(st, requestId, "T2");
  let assessment: Assessment;
  if (t2Prior.done) {
    assessment = t2Prior.done.output as Assessment;
    st.checked.push("T2 already completed; reused.");
  } else {
    if (await aiRunsToday() >= cap) {
      await setStatus(st, requestId, "held", `The daily AI limit (${cap}) is reached before the completeness check. Continue tomorrow or raise the limit.`);
      return done(st, requestId, "held", [`The daily AI limit (${cap}) is reached before the completeness check.`], { registration });
    }
    const p = t2Prompt(registration);
    const r = await attempt(st, requestId, "T2", p.system, p.user, T2_SCHEMA, null);
    if ("stop" in r) return r.stop;
    assessment = assess(registration, null, r.data);
    await saveRun(st, requestId, { task: "T2", attempt: t2Prior.attempts + 1, status: "completed", output: assessment, model: st.model, input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens, ms: r.ms });
  }
  if (assessment.sufficient) {
    await setStatus(st, requestId, "ready_for_comparison", null);
    return await optionsStep(st, requestId, settings, cap, registration, assessment);
  }

  // ---- T3 · Request missing details (questions shown in the app; plan P2) ----
  const findings = findingsFrom(registration, assessment);
  if (!findings.length) {
    const why = "The check found gaps but nothing BudgetPilot can ask about. Please look at the request.";
    await setStatus(st, requestId, "held", why);
    return done(st, requestId, "held", [why], { registration, assessment });
  }
  const existing = await openQuestions(st, requestId);
  if (existing.length) {
    await setStatus(st, requestId, "needs_details", null);
    return done(st, requestId, "needs_details", [`${existing.length} question${existing.length === 1 ? "" : "s"} for you.`], { registration, assessment, questions: existing });
  }
  if (await aiRunsToday() >= cap) {
    const why = `The daily AI limit (${cap}) is reached before BudgetPilot could draft your questions. Continue tomorrow or raise the limit.`;
    await setStatus(st, requestId, "held", why);
    return done(st, requestId, "held", [why], { registration, assessment });
  }
  const t3Prior = await priorRuns(st, requestId, "T3");
  if (t3Prior.done) {
    const why = "BudgetPilot already asked its questions for this version and they were closed. Start a new request with the missing details.";
    await setStatus(st, requestId, "held", why);
    return done(st, requestId, "held", [why], { registration, assessment });
  }
  const p3 = t3Prompt(findings, registration);
  let checkedQs: ReturnType<typeof checkQuestions>["questions"] = [];
  const r3 = await attempt(st, requestId, "T3", p3.system, p3.user, T3_SCHEMA, null, (data) => {
    const c = checkQuestions(data, findings, form);
    checkedQs = c.questions;
    return c.problem;
  });
  if ("stop" in r3) return r3.stop;
  const firstNo = await nextQuestionNo(st, requestId);
  const rows = checkedQs.map((q, i) => ({ ...q, question_no: firstNo + i }));
  if (!st.dryRun && requestId) {
    // All questions in one insert: either every question is saved or none is.
    const { data: saved, error } = await db.from("clarification_questions").insert(rows.map((q) => ({
      request_id: requestId, input_version: st.version, question_no: q.question_no, finding_id: q.finding_id,
      finding: q.finding, related_input: q.related_input || null, question: q.question, why: q.why || null, required: q.required,
    }))).select("id, question_no");
    if (error) throw new Error(`Could not save the questions: ${error.message}`);
    for (const r of rows) (r as Record<string, unknown>).id = saved?.find((x) => x.question_no === r.question_no)?.id;
  }
  await saveRun(st, requestId, { task: "T3", attempt: t3Prior.attempts + 1, status: "completed", output: { findings, questions: rows }, model: st.model, input_tokens: r3.usage.input_tokens, output_tokens: r3.usage.output_tokens, ms: r3.ms });
  await setStatus(st, requestId, "needs_details", null);
  return done(st, requestId, "needs_details", [`${rows.length} question${rows.length === 1 ? "" : "s"} for you.`], { registration, assessment, questions: rows });
}

// ---- T4 · Compare planned and past spending (code), then T5 · Draft budget options ----
async function optionsStep(st: RunState, requestId: string | null, settings: Record<string, unknown>, cap: number, registration: Registration, assessment: Assessment): Promise<Response> {
  const extra = { registration, assessment } as Record<string, unknown>;
  let comparison: Comparison;
  const t4Prior = await priorRuns(st, requestId, "T4");
  if (t4Prior.done) comparison = t4Prior.done.output as Comparison;
  else {
    const confId = registration.funds?.confirmation_id;
    const { data: conf } = confId ? await db.from("funds_confirmations").select("sheet_read_id").eq("id", confId).maybeSingle() : { data: null };
    const { data: read } = conf ? await db.from("sheet_reads").select("id, events").eq("id", conf.sheet_read_id).maybeSingle() : { data: null };
    const past: PastEvent[] = (Array.isArray(read?.events) ? read.events : []).map((e: Record<string, unknown>) => ({ row: Number(e.row), event: String(e.event ?? ""), planned_cents: (e.planned_cents as number) ?? null, actual_cents: (e.actual_cents as number) ?? null }));
    comparison = comparePast(registration, past, read ? `Money Mastersheet read ${read.id}` : null);
    await saveRun(st, requestId, { task: "T4", attempt: t4Prior.attempts + 1, status: "completed", output: comparison, model: null, input_tokens: null, output_tokens: null, ms: 0 });
    st.checked.push(`T4 compared ${comparison.rows.length} events with ${past.length} past events (code, no AI).`);
  }
  extra.comparison = comparison;
  if (!registration.funds) {
    const why = "Starting funds aren't confirmed, so no options can be drafted.";
    await setStatus(st, requestId, "held", why);
    return done(st, requestId, "held", [why], extra);
  }
  const lim = limits(registration.funds.total_cents, Number(settings.reserve_percent ?? 10));
  let draft: Draft;
  const t5Prior = await priorRuns(st, requestId, "T5");
  if (t5Prior.done) draft = t5Prior.done.output as Draft;
  else {
    if (await aiRunsToday() >= cap) {
      const why = `The daily AI limit (${cap}) is reached before BudgetPilot could draft options. Continue tomorrow or raise the limit.`;
      await setStatus(st, requestId, "held", why);
      return done(st, requestId, "held", [why], extra);
    }
    const { data: lastReview } = requestId ? await db.from("reviews").select("notes").eq("request_id", requestId).eq("outcome", "corrections").order("id", { ascending: false }).limit(1).maybeSingle() : { data: null };
    const { data: allLessons } = await db.from("lessons").select("id, lesson, topic, created_at, expires_at, active").eq("active", true).order("id", { ascending: false }).limit(100);
    // Code still decides which lessons the agent may see (active, unexpired, relevant, at most 10).
    const useLessons = relevantLessons((allLessons ?? []) as Lesson[], registration);
    st.checked.push(`lessons available to the agent: ${useLessons.length} of ${(allLessons ?? []).length} active`);
    const p = t5AgentPrompt(registration, lim, String(settings.budget_rules ?? ""), lastReview?.notes ?? "");
    const steps: Step[] = [];
    const used = new Set<number>();
    let checked: Draft | null = null;
    const r = await attempt(st, requestId, "T5", p.system, p.user, T5_SCHEMA, null, (data) => {
      const c = checkOptions(data, registration, lim);
      checked = c.draft;
      return c.problems.length ? `The drafted options didn't pass the check: ${c.problems.slice(0, 6).join("; ")}.` : null;
    }, () => runT5Loop(st.model, p.system, p.user, { reg: registration, cmp: comparison, lim, lessons: useLessons, used }, steps));
    if ("stop" in r) return r.stop;
    draft = checked as unknown as Draft;
    draft.lessons_considered = useLessons.filter((l) => used.has(l.id)).map((l) => ({ id: l.id, lesson: l.lesson, topic: l.topic }));
    draft.agent_steps = steps;
    st.checked.push(`T5 agent took ${steps.length} steps: ${steps.map((x) => x.tool).join(" → ")}`);
    await saveRun(st, requestId, { task: "T5", attempt: t5Prior.attempts + 1, status: "completed", output: draft, model: st.model, input_tokens: r.usage.input_tokens, output_tokens: r.usage.output_tokens, ms: r.ms });
  }
  extra.draft = draft;
  if (draft.needs_signoff) {
    const o = draft.options.find((x) => x.over_limit)!;
    const why = `Option ${o.id} (${o.name}) is over the spending limit by ${fmtUsd(o.shortfall_cents)}. Only the treasurer's sign-off can release it.`;
    await setStatus(st, requestId, "needs_signoff", why);
    return done(st, requestId, "needs_signoff", [why], extra);
  }
  await setStatus(st, requestId, "options_ready", null);
  return done(st, requestId, "options_ready", [`${draft.options.length} budget options are ready for review.`], extra);
}
// ---- Learn one lesson from a saved post-event review (memory #4). The review is kept even if this fails. ----
// deno-lint-ignore no-explicit-any
async function lessonStep(st: RunState, res: any, per: any): Promise<Response> {
  const requestId = res.request_id as string;
  const { data: existing } = await db.from("lessons").select("*").eq("learned_from", per.id).maybeSingle();
  if (existing) return done(st, requestId, "lesson_saved", ["The post-event review is saved, and its lesson was already learned."], { lesson: existing, post_event_review_id: per.id });
  const settings = await readSettings();
  const cap = Number(settings.daily_ai_cap ?? 0);
  const keep = "The post-event review is saved.";
  if (settings.paused === true) return done(st, requestId, "lesson_pending", [`${keep} BudgetPilot is paused, so no lesson was learned yet.`], { post_event_review_id: per.id });
  if (!ai()) return done(st, requestId, "lesson_pending", [`${keep} The AI key isn't set up, so no lesson was learned yet.`], { post_event_review_id: per.id });
  if (await aiRunsToday() >= cap) return done(st, requestId, "lesson_pending", [`${keep} The daily AI limit (${cap}) is reached; try "Learn the lesson" again tomorrow.`], { post_event_review_id: per.id });
  const prior = await priorRuns(st, requestId, "lesson");
  const n = prior.attempts + 1;
  if (n > MAX_ATTEMPTS) return done(st, requestId, "lesson_pending", [`${keep} BudgetPilot couldn't word a lesson that passed its checks after ${MAX_ATTEMPTS} tries, so none was saved.`], { post_event_review_id: per.id });
  const categories = categoriesFrom(settings);
  const p = lessonPrompt(res.title, per.actuals, per.attendance, per.reasons, categories);
  const t0 = Date.now();
  try {
    const out = await callModel(st.model, p.system, p.user, LESSON_SCHEMA, null);
    const c = checkLesson(out.data, categories, per.actuals, per.reasons, per.attendance);
    if (!c.lesson) throw Object.assign(new Retryable(c.problem!), { usage: out.usage });
    addUsage(st, out.usage);
    const { data: saved, error } = await db.from("lessons").insert({ lesson: c.lesson.lesson, topic: c.lesson.topic, learned_from: per.id }).select("*").single();
    if (error) {
      if (/one_lesson_per_outcome|duplicate/.test(error.message)) return done(st, requestId, "lesson_saved", ["The lesson was already learned."], { post_event_review_id: per.id });
      throw new Error(`Could not save the lesson: ${error.message}`);
    }
    await saveRun(st, requestId, { task: "lesson", attempt: n, status: "completed", output: saved, model: st.model, input_tokens: out.usage.input_tokens, output_tokens: out.usage.output_tokens, ms: Date.now() - t0 });
    return done(st, requestId, "lesson_saved", [`${keep} Lesson learned: “${saved.lesson}”`], { lesson: saved, post_event_review_id: per.id });
  } catch (err) {
    const u = (err as { usage?: Usage }).usage;
    if (!(err instanceof Retryable) && !(err instanceof Final)) throw err;
    addUsage(st, u);
    await saveRun(st, requestId, { task: "lesson", attempt: n, status: "failed", error: (err as Error).message, model: st.model, input_tokens: u?.input_tokens ?? null, output_tokens: u?.output_tokens ?? null, ms: Date.now() - t0 });
    return done(st, requestId, "lesson_pending", [`${keep} No lesson yet: ${(err as Error).message} You can press “Learn the lesson” to try again (${MAX_ATTEMPTS - n} tr${MAX_ATTEMPTS - n === 1 ? "y" : "ies"} left).`], { post_event_review_id: per.id });
  }
}
const fmtUsd = (c: number) => `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

// Questions for the current input version that have no answer yet.
async function openQuestions(st: RunState, requestId: string | null) {
  if (!requestId || st.dryRun) return [];
  const { data: qs } = await db.from("clarification_questions").select("id, question_no, finding_id, finding, question, why, required").eq("request_id", requestId).eq("input_version", st.version).order("question_no");
  if (!qs?.length) return [];
  const { data: as } = await db.from("clarification_answers").select("question_id").in("question_id", qs.map((q) => q.id));
  const answered = new Set((as ?? []).map((a) => a.question_id));
  return qs.filter((q) => !answered.has(q.id));
}

async function nextQuestionNo(st: RunState, requestId: string | null): Promise<number> {
  if (!requestId || st.dryRun) return 1;
  const { data } = await db.from("clarification_questions").select("question_no").eq("request_id", requestId).order("question_no", { ascending: false }).limit(1).maybeSingle();
  return (data?.question_no ?? 0) + 1;
}

// Every answered question so far, as extra sources for T1.
async function answersSoFar(requestId: string): Promise<Answer[]> {
  const { data: as } = await db.from("clarification_answers").select("question_id, answer_text").eq("request_id", requestId).eq("outcome", "answered");
  if (!as?.length) return [];
  const { data: qs } = await db.from("clarification_questions").select("id, question_no, question").in("id", as.map((a) => a.question_id));
  const byId = new Map((qs ?? []).map((q) => [q.id, q]));
  return as.map((a) => ({ no: byId.get(a.question_id)?.question_no ?? 0, question: byId.get(a.question_id)?.question ?? "", text: a.answer_text as string }))
    .filter((a) => a.no > 0).sort((x, y) => x.no - y.no);
}

function formFromRow(row: Record<string, unknown>, answers: Answer[]): PlanningForm {
  return { title: row.title as string, request_text: row.request_text as string, events: row.events as PlanningForm["events"], priorities: (row.priorities as string) ?? "", stated_funds_text: (row.stated_funds_text as string) ?? "", answers };
}

Deno.serve(async (req) => {
  const started = Date.now();
  const ms = () => Date.now() - started;
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    if (req.method === "GET") {
      const s = await readSettings();
      const paused = s.paused === true;
      const used = await aiRunsToday();
      const cap = Number(s.daily_ai_cap ?? 0);
      const anthropic = ai();
      return reply({
        ok: true, ready: !paused && Boolean(anthropic), paused, ai_configured: Boolean(anthropic), model: MODEL,
        ...(anthropic ? {} : { similar_secret_names: aiKeyLookalikes() }),
        ai_runs_today: used, daily_ai_cap: cap,
        message: paused ? "BudgetPilot is paused by the treasurer."
          : !anthropic ? "Planning is built, but the AI key isn't set up yet (ANTHROPIC_API_KEY)."
          : `Ready for planning requests (${MODEL}). AI runs today: ${used} of ${cap}.`,
        statuses: STATUSES,
      });
    }
    if (req.method !== "POST") return reply({ ok: false, status: "refused", reasons: ["Use GET or POST."], ms: ms(), usage: null }, 405);

    let body: Record<string, unknown> = {};
    try { body = await req.json(); } catch {
      return reply({ ok: false, status: "refused", reasons: ["The request body must be JSON."], ms: ms(), usage: null }, 400);
    }
    const dryRun = body.dry_run === true;
    if ("model" in body && !dryRun) {
      return reply({ ok: false, status: "refused", reasons: ["A model can only be chosen in test mode (dry_run)."], dry_run: false, ms: ms(), usage: null }, 400);
    }
    const model = dryRun && typeof body.model === "string" ? body.model : MODEL;
    if (!TEST_MODELS.includes(model)) {
      return reply({ ok: false, status: "refused", reasons: [`Test mode can use only: ${TEST_MODELS.join(", ")}.`], dry_run: dryRun, ms: ms(), usage: null }, 400);
    }

    // Every run that can reach the AI needs the treasurer, test mode included (it spends money).
    const who = await caller(req);
    if (who?.role !== "treasurer") {
      return reply({ ok: false, status: "refused", reasons: ["Only the signed-in treasurer can send a planning request."], dry_run: dryRun, ms: ms(), usage: null }, 401);
    }
    const st: RunState = { dryRun, model, started, usage: { model, input_tokens: 0, output_tokens: 0 }, checked: [], version: 1 };
    const action = String(body.action ?? "start");

    if (action === "continue") {
      if (dryRun) return reply({ ok: false, status: "refused", reasons: ["Test mode runs a request in one go; there is nothing to continue."], dry_run: true, ms: ms(), usage: null }, 400);
      const id = String(body.request_id ?? "");
      const { data: row } = await db.from("planning_requests").select("*").eq("id", id).maybeSingle();
      if (!row) return reply({ ok: false, status: "refused", reasons: ["No such planning request."], ms: ms(), usage: null }, 404);
      st.version = row.input_version;
      if (row.status === "held" && String(row.hold_reason ?? "").startsWith("Details unavailable")) {
        return reply({ ok: false, status: "refused", request_id: id, reasons: ["You marked these details unavailable. Start a new request when you have them."], dry_run: false, ms: ms(), usage: null }, 400);
      }
      if (row.status === "options_ready" || row.status === "needs_signoff" || row.status === "reviewed" || (row.status === "needs_details" && (await openQuestions(st, id)).length)) {
        return reply({ ok: true, status: row.status, request_id: id, reasons: ["This request has already been checked."], checked: [], dry_run: false, ms: ms(), usage: null });
      }
      return await runWorkflow(st, id, formFromRow(row, await answersSoFar(id)), row.photo_path);
    }

    if (action === "answer") {
      const id = String(body.request_id ?? "");
      const { data: row } = await db.from("planning_requests").select("*").eq("id", id).maybeSingle();
      if (!row) return reply({ ok: false, status: "refused", reasons: ["No such planning request."], dry_run: dryRun, ms: ms(), usage: null }, 404);
      st.version = row.input_version;
      const open = row.status === "needs_details" ? await openQuestions({ ...st, dryRun: false }, id) : [];
      if (!open.length) return reply({ ok: false, status: "refused", reasons: ["This request has no open questions."], dry_run: dryRun, ms: ms(), usage: null }, 400);
      const settings = await readSettings();
      if (settings.paused === true) return reply({ ok: true, status: "paused", request_id: id, reasons: ["BudgetPilot is paused by the treasurer. Your answers weren't saved; they're still on the page."], dry_run: dryRun, ms: ms(), usage: null });
      const { answers, errors } = readAnswers(body, open.map((q) => q.id));
      if (errors.length) return reply({ ok: false, status: "refused", reasons: errors, dry_run: dryRun, ms: ms(), usage: null }, 400);
      const unavailable = body.unavailable === true;
      const given = answers.filter((a) => a.text);
      if (!unavailable && !given.length) return reply({ ok: false, status: "refused", reasons: ["Answer at least one question, or choose \"I don't have these details\"."], dry_run: dryRun, ms: ms(), usage: null }, 400);
      if (!dryRun) {
        const { error } = await db.from("clarification_answers").insert(answers.map((a) => ({
          question_id: a.question_id, request_id: id, answered_by: who.id,
          outcome: a.text ? "answered" : unavailable ? "unavailable" : "unanswered", answer_text: a.text,
        })));
        if (error) {
          if (/one_answer_per_question|duplicate/.test(error.message)) return reply({ ok: false, status: "refused", reasons: ["These questions were already answered."], ms: ms(), usage: null }, 409);
          throw new Error(`Could not save your answers: ${error.message}`);
        }
      }
      if (unavailable) {
        const missing = open.filter((q) => !answers.find((a) => a.question_id === q.id)?.text).map((q) => `Q${q.question_no}`);
        const why = `Details unavailable${missing.length ? ` (${missing.join(", ")})` : ""}. Held until you can add them in a new request.`;
        await setStatus(st, id, "held", why);
        return done(st, id, "held", [why]);
      }
      // A new input version: what was typed stays as it was; T1/T2 run on it plus every answer so far.
      const prior = dryRun ? [] : await answersSoFar(id);
      const inMemory: Answer[] = dryRun ? [...await answersSoFar(id), ...given.map((a) => { const q = open.find((x) => x.id === a.question_id)!; return { no: q.question_no, question: q.question, text: a.text as string }; })] : prior;
      if (!dryRun) {
        const { error } = await db.from("planning_requests").update({ input_version: row.input_version + 1, status: "received", hold_reason: null }).eq("id", id);
        if (error) throw new Error(`Could not start the re-check: ${error.message}`);
      }
      st.version = row.input_version + 1;
      st.checked.push(`answers: ${given.length} answered, ${answers.length - given.length} unanswered; input version ${st.version}`);
      return await runWorkflow(st, id, formFromRow(row, inMemory), row.photo_path);
    }

    if (action === "review") {
      // T6 review by the treasurer, then T7 applied in code. No AI; nothing is paid or transferred.
      if (dryRun) return reply({ ok: false, status: "refused", reasons: ["Reviews aren't part of test mode."], dry_run: true, ms: ms(), usage: null }, 400);
      const id = String(body.request_id ?? "");
      const { data: row } = await db.from("planning_requests").select("*").eq("id", id).maybeSingle();
      if (!row) return reply({ ok: false, status: "refused", reasons: ["No such planning request."], ms: ms(), usage: null }, 404);
      st.version = row.input_version;
      if (row.status !== "options_ready" && row.status !== "needs_signoff") {
        return reply({ ok: false, status: "refused", request_id: id, reasons: ["This request has no drafted options waiting for review."], ms: ms(), usage: null }, 400);
      }
      const { data: t5 } = await db.from("task_runs").select("id, output").eq("request_id", id).eq("task", "T5").eq("status", "completed").eq("input_version", row.input_version).order("id", { ascending: false }).limit(1).maybeSingle();
      if (!t5) {
        const why = "Review not possible: the drafted options for this version are missing.";
        await setStatus(st, id, "held", why);
        return done(st, id, "held", [why]);
      }
      const outcome = String(body.outcome ?? "");
      const notes = typeof body.notes === "string" ? body.notes.trim().slice(0, 4000) : "";
      if (!["approved", "corrections", "unresolved"].includes(outcome)) return reply({ ok: false, status: "refused", reasons: ["Choose one outcome: approve, send back for changes, or mark unresolved."], ms: ms(), usage: null }, 400);
      if (outcome !== "approved" && !notes) return reply({ ok: false, status: "refused", reasons: ["Say what needs to change or what is unresolved."], ms: ms(), usage: null }, 400);
      const draft = t5.output as Draft;
      let result = null;
      const optionId = outcome === "approved" ? String(body.option_id ?? "") : null;
      const edits: AmountEdit[] = (Array.isArray(body.amounts) ? body.amounts : []).map((a: Record<string, unknown>) => ({ index: Number(a?.index), amount_dollars: Number(a?.amount_dollars) }));
      const signoff = body.over_limit_signoff === true;
      if (outcome === "approved") {
        const r = applyReview(draft, optionId!, edits, signoff, notes);
        if (!r.result) return reply({ ok: false, status: "refused", request_id: id, reasons: r.problems, ms: ms(), usage: null }, 400);
        result = r.result;
      }
      const { data: rev, error: revErr } = await db.from("reviews").insert({
        request_id: id, input_version: row.input_version, t5_run_id: t5.id, outcome, chosen_option: optionId,
        corrections: result ? result.changes : [], notes: notes || null, over_limit_signoff: Boolean(result?.over_limit_signoff), reviewed_by: who.id,
      }).select("id").single();
      if (revErr) {
        if (/one_review_per_draft|duplicate/.test(revErr.message)) return reply({ ok: false, status: "refused", reasons: ["These options were already reviewed."], ms: ms(), usage: null }, 409);
        throw new Error(`Could not save the review: ${revErr.message}`);
      }
      if (outcome === "approved") {
        const { data: res, error } = await db.from("reviewed_results").insert({ request_id: id, review_id: rev.id, title: row.title, result, signed_off_by: who.id }).select("id").single();
        if (error) throw new Error(`Could not save the reviewed result: ${error.message}`);
        await setStatus(st, id, "reviewed", null);
        return done(st, id, "reviewed", [`Option ${result!.option_id} approved and saved${result!.changes.length ? ` with ${result!.changes.length} change${result!.changes.length === 1 ? "" : "s"}` : ""}. Board members can now see it.`], { result_id: res.id });
      }
      if (outcome === "unresolved") {
        const why = `Review unresolved: ${notes}`.slice(0, 1000);
        await setStatus(st, id, "held", why);
        return done(st, id, "held", [why]);
      }
      // Corrections: a new input version; BudgetPilot drafts new options with the reviewer's notes.
      const { error } = await db.from("planning_requests").update({ input_version: row.input_version + 1, status: "received", hold_reason: null }).eq("id", id);
      if (error) throw new Error(`Could not start the redraft: ${error.message}`);
      st.version = row.input_version + 1;
      st.checked.push(`review: corrections requested; redrafting at input version ${st.version}`);
      return await runWorkflow(st, id, formFromRow(row, await answersSoFar(id)), row.photo_path);
    }

    if (action === "post_event") {
      // Group 7: the treasurer's post-event review (a trusted outcome), then one lesson from it.
      if (dryRun) return reply({ ok: false, status: "refused", reasons: ["Post-event reviews aren't part of test mode."], dry_run: true, ms: ms(), usage: null }, 400);
      const resultId = Number(body.result_id);
      const { data: res } = await db.from("reviewed_results").select("id, request_id, title, result").eq("id", resultId).maybeSingle();
      if (!res) return reply({ ok: false, status: "refused", reasons: ["No such reviewed budget."], ms: ms(), usage: null }, 404);
      const { data: reqRow } = await db.from("planning_requests").select("input_version").eq("id", res.request_id).single();
      st.version = reqRow!.input_version;
      let { data: per } = await db.from("post_event_reviews").select("*").eq("result_id", resultId).maybeSingle();
      if (!per) {
        const r = readPostEvent(body, res.result);
        if (r.errors.length) return reply({ ok: false, status: "refused", reasons: r.errors, ms: ms(), usage: null }, 400);
        const { data, error } = await db.from("post_event_reviews").insert({ request_id: res.request_id, result_id: resultId, actuals: r.actuals, attendance: r.attendance, reasons: r.reasons, reviewed_by: who.id }).select("*").single();
        if (error) {
          if (/paused/.test(error.message)) return reply({ ok: true, status: "paused", reasons: ["BudgetPilot is paused by the treasurer. Nothing was saved."], ms: ms(), usage: null });
          throw new Error(`Could not save the post-event review: ${error.message}`);
        }
        per = data;
      }
      return await lessonStep(st, res, per);
    }

    if (action !== "start") return reply({ ok: false, status: "refused", reasons: ['Unknown action. Use "start", "continue", "answer", "review" or "post_event".'], ms: ms(), usage: null }, 400);

    const { form, errors } = readForm(body);
    if (errors.length) return reply({ ok: false, status: "refused", reasons: errors, dry_run: dryRun, ms: ms(), usage: null }, 400);
    const photoPath = typeof body.photo_path === "string" && body.photo_path ? body.photo_path : null;
    if (photoPath && !photoPath.startsWith(`${who.id}/`)) {
      return reply({ ok: false, status: "refused", reasons: ["That photo isn't yours."], dry_run: dryRun, ms: ms(), usage: null }, 400);
    }

    let requestId: string | null = null;
    if (!dryRun) {
      const { confirmation } = await fundsContext();
      const { data, error } = await db.from("planning_requests").insert({
        created_by: who.id, title: form.title, request_text: form.request_text, events: form.events,
        priorities: form.priorities || null, stated_funds_text: form.stated_funds_text || null, photo_path: photoPath,
        funds_confirmation_id: confirmation?.id ?? null,
      }).select("id").single();
      if (error) {
        if (/paused/.test(error.message)) return reply({ ok: true, status: "paused", reasons: ["BudgetPilot is paused by the treasurer. Nothing was saved."], dry_run: false, ms: ms(), usage: null });
        throw new Error(`Could not save the request: ${error.message}`);
      }
      requestId = data.id;
    }
    return await runWorkflow(st, requestId, form, photoPath);
  } catch (err) {
    const m = (err as Error).message;
    if (/daily_cap/.test(m)) return reply({ ok: true, status: "held", reasons: ["The daily AI limit is reached. Nothing more was sent to the AI."], ms: ms(), usage: null });
    if (/paused/.test(m)) return reply({ ok: true, status: "paused", reasons: ["BudgetPilot was paused while this ran. Nothing more was saved."], ms: ms(), usage: null });
    return reply({ ok: false, status: "refused", reasons: [`Something went wrong: ${m}`], ms: ms(), usage: null }, 500);
  }
});
