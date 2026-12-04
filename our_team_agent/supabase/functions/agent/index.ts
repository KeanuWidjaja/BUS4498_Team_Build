// BudgetPilot · `agent` Edge Function: the workflow controller.
//
// Group 1: readiness, off switch, test mode skeleton.
// Group 3: a new planning request runs T1 (register inputs) then T2 (completeness check).
//
// GET     → readiness, without calling any AI (hosting-rules.md rule 14).
// POST    → {action: "start", ...form}  a new planning request (treasurer only)
//           {action: "continue", request_id}  run the next step (after a retry wait)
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
  type PlanningForm, type Confirmation, type LatestRead, type Registration, type Assessment,
} from "./planning.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const STATUSES = ["paused", "not_ready", "refused", "held", "retrying", "failed", "needs_details", "ready_for_comparison"];
const MODEL = "claude-haiku-5-5"; // chosen 2026-12-04 (Stage 5): cheapest, for every AI task
const TEST_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5", "claude-opus-5-5"];
const ATTEMPT_MS = 60_000;
const MAX_ATTEMPTS = 3; // first try + 2 retries
const RETRY_WAIT_S = 10;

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

// ---------------- the workflow ----------------
type RunState = {
  dryRun: boolean;
  model: string;
  started: number;
  usage: { model: string; input_tokens: number; output_tokens: number };
  checked: string[];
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
  const { error } = await db.from("task_runs").insert({ request_id: requestId, input_version: 1, ...row });
  if (error) throw new Error(error.message);
}

async function priorRuns(requestId: string | null, task: string) {
  if (!requestId) return { done: null, attempts: 0 };
  const { data } = await db.from("task_runs").select("attempt, status, output").eq("request_id", requestId).eq("task", task).eq("input_version", 1).order("attempt");
  const rows = data ?? [];
  return { done: rows.find((r) => r.status === "completed") ?? null, attempts: rows.length };
}

// Runs one task attempt with the spec's retry rules. Returns the parsed AI data, or a reply to send.
async function attempt(st: RunState, requestId: string | null, task: "T1" | "T2", system: string, user: string, schema: unknown, image: Anthropic.ImageBlockParam | null)
  : Promise<{ data: unknown; ms: number; usage: Usage } | { stop: Response }> {
  const prior = await priorRuns(requestId, task);
  const n = prior.attempts + 1;
  if (n > MAX_ATTEMPTS) return { stop: await fail(st, requestId, task, `${task} already used all ${MAX_ATTEMPTS} attempts.`) };
  const t0 = Date.now();
  try {
    const out = await callModel(st.model, system, user, schema, image);
    addUsage(st, out.usage);
    return { data: out.data, ms: Date.now() - t0, usage: out.usage };
  } catch (err) {
    const ms = Date.now() - t0;
    const u = (err as { usage?: Usage }).usage;
    addUsage(st, u);
    const base = { task, attempt: n, error: (err as Error).message, model: st.model, input_tokens: u?.input_tokens ?? null, output_tokens: u?.output_tokens ?? null, ms };
    if (err instanceof Retryable && n < MAX_ATTEMPTS) {
      await saveRun(st, requestId, { ...base, status: "retry_scheduled" });
      st.checked.push(`${task} attempt ${n}: ${(err as Error).message} Retry in ${RETRY_WAIT_S} s.`);
      return { stop: done(st, requestId, "retrying", [`${(err as Error).message} BudgetPilot will try again in ${RETRY_WAIT_S} seconds (attempt ${n + 1} of ${MAX_ATTEMPTS}).`], { retry_in_seconds: RETRY_WAIT_S }) };
    }
    await saveRun(st, requestId, { ...base, status: "failed" });
    return { stop: await fail(st, requestId, task, (err as Error).message) };
  }
}

async function fail(st: RunState, requestId: string | null, task: string, why: string): Promise<Response> {
  const reason = `${task === "T1" ? "Registering the request" : "The completeness check"} didn't finish: ${why} What you typed is kept.`;
  await setStatus(st, requestId, "failed", reason);
  return done(st, requestId, "failed", [reason]);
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
  const t1Prior = await priorRuns(requestId, "T1");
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
  const t2Prior = await priorRuns(requestId, "T2");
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
  const status = assessment.sufficient ? "ready_for_comparison" : "needs_details";
  await setStatus(st, requestId, status, null);
  return done(st, requestId, status, [assessment.next_label], { registration, assessment });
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
    const st: RunState = { dryRun, model, started, usage: { model, input_tokens: 0, output_tokens: 0 }, checked: [] };
    const action = String(body.action ?? "start");

    if (action === "continue") {
      if (dryRun) return reply({ ok: false, status: "refused", reasons: ["Test mode runs a request in one go; there is nothing to continue."], dry_run: true, ms: ms(), usage: null }, 400);
      const id = String(body.request_id ?? "");
      const { data: row } = await db.from("planning_requests").select("*").eq("id", id).maybeSingle();
      if (!row) return reply({ ok: false, status: "refused", reasons: ["No such planning request."], ms: ms(), usage: null }, 404);
      if (["needs_details", "ready_for_comparison"].includes(row.status)) {
        return reply({ ok: true, status: row.status, request_id: id, reasons: ["This request has already been checked."], checked: [], dry_run: false, ms: ms(), usage: null });
      }
      const form: PlanningForm = { title: row.title, request_text: row.request_text, events: row.events, priorities: row.priorities ?? "", stated_funds_text: row.stated_funds_text ?? "" };
      return await runWorkflow(st, id, form, row.photo_path);
    }

    if (action !== "start") return reply({ ok: false, status: "refused", reasons: ['Unknown action. Use "start" or "continue".'], ms: ms(), usage: null }, 400);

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
