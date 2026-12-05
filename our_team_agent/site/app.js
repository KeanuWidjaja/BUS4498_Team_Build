/* BudgetPilot website · Group 1: sign-in, dashboard, settings, off switch, board view.
 * Group 2: Money page (connect Google, read the Money Mastersheet, confirm starting funds).
 * Group 3: New plan page (T1 register inputs, T2 completeness check) and request details.
 * All user-visible text from the database or the sheet is shown with textContent, never
 * innerHTML (hosting-rules.md rule 10). Settings change only through the change_setting()
 * database function, which checks the treasurer and requires a reason. Money amounts arrive
 * as whole cents computed by code on the server; this page only formats them. */
(() => {
  "use strict";

  const cfg = window.BUDGETPILOT_CONFIG;
  const isLocal = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname) || location.protocol === "file:";
  const previewRole = isLocal ? new URLSearchParams(location.search).get("preview") : null;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const app = document.getElementById("app");

  const emptyMoney = () => ({ status: null, connection: null, read: null, confirmation: null });
  const emptyDraft = () => ({ title: "", request_text: "", priorities: "", stated_funds_text: "", events: [{ name: "", date: "", needs: "", amount: "" }], photo: null });
  const state = { session: null, role: null, settings: {}, history: [], people: {}, agent: null, money: emptyMoney(), plans: [], planDetail: null, draft: emptyDraft(), answerDrafts: {} };

  // ---------- tiny DOM helper (text only, never HTML strings) ----------
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style") el.style.cssText = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const c of children.flat(Infinity)) {
      if (c === null || c === undefined || c === false) continue;
      el.append(c instanceof Node ? c : document.createTextNode(String(c)));
    }
    return el;
  }
  const svgNS = "http://www.w3.org/2000/svg";
  function planeIcon(size = 20) {
    const s = document.createElementNS(svgNS, "svg");
    s.setAttribute("viewBox", "0 0 24 24"); s.setAttribute("width", size); s.setAttribute("height", size); s.setAttribute("aria-hidden", "true");
    const p = document.createElementNS(svgNS, "path");
    p.setAttribute("d", "M3 12.5 21 4l-5 16-4-6-6-1.5z"); p.setAttribute("fill", "currentColor");
    s.append(p);
    return s;
  }

  // ---------- data: live (Supabase) or design preview (sample data, localhost only) ----------
  const live = (() => {
    if (previewRole) return null;
    const sb = window.supabase.createClient(cfg.supabaseUrl, cfg.publishableKey);
    return {
      sb,
      async session() {
        const s = (await sb.auth.getSession()).data.session;
        if (!s) return null;
        // A sign-in ended elsewhere (or expired) still sits in this browser: check it, and show the sign-in page if it's gone.
        const { error } = await sb.auth.getUser();
        if (error) { await sb.auth.signOut({ scope: "local" }); return null; }
        return s;
      },
      async signIn(email, password) {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      },
      async signOut() { await sb.auth.signOut({ scope: "local" }); }, // this browser only; other devices stay signed in
      async role() {
        const { data, error } = await sb.rpc("my_role");
        if (error) throw error;
        return data;
      },
      async settings() {
        const { data, error } = await sb.from("settings").select("*");
        if (error) throw error;
        return Object.fromEntries(data.map((r) => [r.key, r]));
      },
      async history() {
        const { data, error } = await sb.from("settings_history").select("*").order("changed_at", { ascending: false }).limit(25);
        if (error) throw error;
        return data;
      },
      async people() {
        const { data, error } = await sb.from("people").select("user_id, display_name, role");
        if (error) throw error;
        return Object.fromEntries(data.map((p) => [p.user_id, p]));
      },
      async change(key, value, reason) {
        const { error } = await sb.rpc("change_setting", { p_key: key, p_value: value, p_reason: reason });
        if (error) throw error;
      },
      // ----- Group 2: Money Mastersheet -----
      async sheetStatus() {
        try {
          const res = await fetch(cfg.sheetUrl, { headers: { apikey: cfg.publishableKey } });
          return await res.json();
        } catch (e) {
          return { ok: false, message: "The sheet function could not be reached." };
        }
      },
      async sheetCall(body) {
        const s = (await sb.auth.getSession()).data.session;
        const res = await fetch(cfg.sheetUrl, {
          method: "POST",
          headers: { apikey: cfg.publishableKey, Authorization: `Bearer ${s?.access_token || ""}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        return await res.json().catch(() => ({ ok: false, reasons: ["The sheet function sent an unreadable answer."] }));
      },
      async connection() {
        const { data, error } = await sb.from("sheet_connection").select("*").eq("id", 1).maybeSingle();
        if (error) throw error;
        return data;
      },
      async latestRead() {
        const { data, error } = await sb.from("sheet_reads").select("*").order("id", { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        return data;
      },
      async latestConfirmation() {
        const { data, error } = await sb.from("funds_confirmations").select("*").order("id", { ascending: false }).limit(1).maybeSingle();
        if (error) throw error;
        return data;
      },
      async setSheet(id, tab) {
        const { error } = await sb.rpc("set_sheet", { p_spreadsheet_id: id, p_tab_name: tab });
        if (error) throw error;
      },
      async confirmFunds(readId) {
        const { error } = await sb.rpc("confirm_funds", { p_read_id: readId });
        if (error) throw error;
      },
      // ----- Group 3: planning requests -----
      async listRequests() {
        const { data, error } = await sb.from("planning_requests").select("id, title, status, created_at, updated_at").order("created_at", { ascending: false }).limit(50);
        if (error) throw error;
        return data;
      },
      async getRequest(id) {
        const [{ data: row, error }, { data: runs, error: e2 }, { data: questions, error: e3 }, { data: answers, error: e4 }] = await Promise.all([
          sb.from("planning_requests").select("*").eq("id", id).maybeSingle(),
          sb.from("task_runs").select("*").eq("request_id", id).order("id"),
          sb.from("clarification_questions").select("*").eq("request_id", id).order("question_no"),
          sb.from("clarification_answers").select("*").eq("request_id", id),
        ]);
        const [{ data: reviews }, { data: results }] = await Promise.all([
          sb.from("reviews").select("*").eq("request_id", id).order("id"),
          sb.from("reviewed_results").select("*").eq("request_id", id).order("id"),
        ]);
        if (error) throw error;
        if (e2) throw e2;
        if (e3) throw e3;
        if (e4) throw e4;
        const resultIds = (results || []).map((r) => r.id);
        const { data: postEvents } = resultIds.length ? await sb.from("post_event_reviews").select("*").in("result_id", resultIds) : { data: [] };
        const perIds = (postEvents || []).map((p) => p.id);
        const { data: lessons } = perIds.length ? await sb.from("lessons").select("*").in("learned_from", perIds) : { data: [] };
        return row ? { row, runs, questions, answers, reviews: reviews || [], results: results || [], postEvents: postEvents || [], lessons: lessons || [] } : null;
      },
      // ----- Group 6: reviewed results (board viewers see only these) and problem reports -----
      async listResults() {
        const { data, error } = await sb.from("reviewed_results").select("*").order("id", { ascending: false }).limit(50);
        if (error) throw error;
        return data;
      },
      async reportProblem(resultId, text) {
        const { error } = await sb.rpc("report_problem", { p_result_id: resultId, p_text: text });
        if (error) throw error;
      },
      async listReports() {
        const { data, error } = await sb.from("problem_reports").select("*").order("id", { ascending: false }).limit(20);
        if (error) throw error;
        return data;
      },
      // ----- Group 7: lessons -----
      async listLessons() {
        const { data, error } = await sb.from("lessons").select("*").order("id", { ascending: false }).limit(100);
        if (error) throw error;
        return data;
      },
      async setLessonActive(id, active, reason) {
        const { error } = await sb.rpc("set_lesson_active", { p_id: id, p_active: active, p_reason: reason });
        if (error) throw error;
      },
      async uploadPhoto(file) {
        const s = (await sb.auth.getSession()).data.session;
        const safe = file.name.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80) || "photo";
        const path = `${s.user.id}/${Date.now()}-${safe}`;
        const { error } = await sb.storage.from("calendar-photos").upload(path, file, { contentType: file.type, upsert: false });
        if (error) throw error;
        return path;
      },
      async agentCall(body) {
        const s = (await sb.auth.getSession()).data.session;
        try {
          const res = await fetch(cfg.agentUrl, {
            method: "POST",
            headers: { apikey: cfg.publishableKey, Authorization: `Bearer ${s?.access_token || ""}`, "Content-Type": "application/json" },
            body: JSON.stringify(body),
          });
          return await res.json().catch(() => ({ ok: false, reasons: ["The agent sent an unreadable answer."] }));
        } catch (e) {
          return { ok: false, reasons: ["The agent function could not be reached. What you typed is still here."] };
        }
      },
    };
  })();

  const preview = (() => {
    if (!previewRole) return null;
    const now = new Date().toISOString();
    const me = "preview-treasurer";
    const settings = {
      club_name: { key: "club_name", label: "Club name", kind: "text", value: "Sample Club", reason: "Sample value", changed_at: now, changed_by: null },
      reserve_percent: { key: "reserve_percent", label: "Emergency reserve (% of funds)", kind: "number", value: 10, reason: "Sample value", changed_at: now, changed_by: null },
      paused: { key: "paused", label: "Agent paused", kind: "boolean", value: false, reason: "Sample value", changed_at: now, changed_by: null },
      daily_ai_cap: { key: "daily_ai_cap", label: "AI runs allowed per day", kind: "number", value: 30, reason: "Sample value", changed_at: now, changed_by: null },
      categories: { key: "categories", label: "Spending categories (one per line)", kind: "text", value: "Food\nDecorations\nClothing & Merch\nVenue & Equipment\nSupplies\nMarketing\nOther", reason: "Sample value", changed_at: now, changed_by: null },
      budget_rules: { key: "budget_rules", label: "Budget rules", kind: "text", value: "SAMPLE RULES (design preview)\n1. Keep the reserve unspent.\n2. Food first.\n3. Decorations at most 15% of an event.", reason: "Sample value", changed_at: now, changed_by: null },
    };
    const history = [];
    return {
      async session() { return { user: { email: previewRole === "board" ? "board.sample@example.com" : "treasurer.sample@example.com" } }; },
      async signOut() { location.search = ""; },
      async role() { return previewRole === "board" ? "board_viewer" : "treasurer"; },
      async settings() { return settings; },
      async history() { return history; },
      async people() { return { [me]: { user_id: me, display_name: "Sample Treasurer", role: "treasurer" } }; },
      async change(key, value, reason) {
        history.unshift({ key, old_value: settings[key].value, new_value: value, reason, changed_by: me, changed_at: new Date().toISOString() });
        Object.assign(settings[key], { value, reason, changed_by: me, changed_at: new Date().toISOString() });
      },
      // ----- Group 2 sample data (mirrors fixtures/TEST-money-mastersheet.csv) -----
      async sheetStatus() { return { ok: true, google_configured: true, google_connected: money.connection.google_connected, sheet_chosen: Boolean(money.connection.spreadsheet_id), message: "Sample status (design preview)." }; },
      async sheetCall(body) {
        if (body.action === "connect_url") { money.connection.google_connected = true; return { ok: true, status: "connect", preview: true }; }
        if (body.action === "disconnect") { money.connection.google_connected = false; return { ok: true, status: "disconnected" }; }
        if (body.action === "read") {
          if (settings.paused.value === true) return { ok: true, status: "paused", reasons: ["BudgetPilot is paused, so it isn't reading the sheet or saving records."] };
          money.read = { ...sampleRead, id: (money.read?.id || 0) + 1, read_at: new Date().toISOString() };
          return { ok: true, status: "read", saved: true, read: money.read };
        }
        return { ok: false, reasons: ["Unknown action."] };
      },
      async connection() { return money.connection; },
      async latestRead() { return money.read; },
      async latestConfirmation() { return money.confirmation; },
      async setSheet(id, tab) { Object.assign(money.connection, { spreadsheet_id: id, tab_name: tab || null }); },
      async confirmFunds(readId) {
        if (readId !== money.read?.id) throw new Error("stale_read");
        money.confirmation = { id: 1, sheet_read_id: readId, wallet_cents: money.read.wallet_cents, venmo_cents: money.read.venmo_cents, total_cents: money.read.total_cents, confirmed_at: new Date().toISOString() };
      },
      // ----- Group 3 sample behaviour: no AI, a canned registration built from the form -----
      async listRequests() { return sampleRequests.map(({ row }) => row); },
      async listResults() { return []; },
      async reportProblem() { },
      async listReports() { return []; },
      async listLessons() { return []; },
      async setLessonActive() { },
      async getRequest(id) { return sampleRequests.find((r) => r.row.id === id) || null; },
      async uploadPhoto(file) { return `preview/${file.name}`; },
      async agentCall(body) {
        if (settings.paused.value === true) return { ok: true, status: "paused", reasons: ["BudgetPilot is paused by the treasurer. No AI was called."] };
        await new Promise((r) => setTimeout(r, 900));
        if (body.action === "answer") return sampleAnswer(body);
        if (body.action === "continue") return { ok: true, status: "held", reasons: ["Sample only: nothing to continue in the design preview."] };
        return sampleRun(body, money.confirmation);
      },
    };
  })();

  // Sample read for the design preview only: made-up names and amounts.
  const sampleRead = {
    spreadsheet_id: "SAMPLE-sheet-id-for-preview-only", tab_name: "Sheet1",
    first_seen_at: new Date(Date.now() - 3 * 86400000).toISOString(),
    wallet_cents: 74210, venmo_cents: 31500, total_cents: 105710,
    events: [
      { row: 2, event: "Night Market", income_cents: 124000, income_blank: false, planned_cents: 90000, actual_cents: 96215 },
      { row: 3, event: "Mid-Autumn Social", income_cents: 0, income_blank: false, planned_cents: 30000, actual_cents: 28460 },
      { row: 4, event: "Boba Social 1", income_cents: 8500, income_blank: false, planned_cents: 12000, actual_cents: 13100 },
      { row: 5, event: "Winter Formal", income_cents: 41000, income_blank: false, planned_cents: 60000, actual_cents: 65530 },
      { row: 6, event: "Dragon Boat Jerseys", income_cents: 0, income_blank: true, planned_cents: 66000, actual_cents: null },
      { row: 7, event: "Spring Picnic", income_cents: 0, income_blank: true, planned_cents: null, actual_cents: null, budget_text: "TBD" },
      { row: 8, event: "Movie Night", income_cents: 4000, income_blank: false, planned_cents: 7500, actual_cents: 7500 },
    ],
    reimbursements: [
      { row: 2, event: "Winter Formal", amount_cents: 4820, date: "2027-03-02", date_text: "3/2/2027", person: "Treasurer (Alex Test)" },
      { row: 3, event: "Night Market", amount_cents: 11275, date: "2027-02-15", date_text: "2/15/2027", person: "Events Chair (Jordan Test)" },
      { row: 4, event: "Boba Social 1", amount_cents: 3600, date: "2026-10-10", date_text: "10/10/2026", person: "Social Chair (Sam Test)" },
      { row: 5, event: "Night Market", amount_cents: -2000, date: "2027-02-18", date_text: "2/18/2027", person: "Events Chair (Jordan Test)" },
      { row: 6, event: "Mid-Autumn Social", amount_cents: 5410, date: "2026-09-20", date_text: "9/20/2026", person: "PCE (Riley Test)" },
    ],
    problems: [{ cell: "C7", value: "TBD", why: "Budget request isn't a dollar amount or \"planned (Actual: spent)\"." }],
  };
  const money = { connection: { id: 1, spreadsheet_id: null, tab_name: null, google_connected: false }, read: null, confirmation: null };

  // Design preview only: imitates the agent's answer so the page can be looked at without AI.
  const sampleRequests = [];
  function sampleRun(body, confirmation) {
    const id = `preview-${sampleRequests.length + 1}`;
    const events = (body.events || []).filter((e) => e.name);
    const parse = (t) => { const m = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec((t || "").replace(/[\s,]/g, "")); return m ? Number(m[1]) * 100 + Number((m[2] || "").padEnd(2, "0")) : null; };
    const registration = {
      funds: confirmation ? { total_cents: confirmation.total_cents, source: "Money Mastersheet, confirmed (sample)" } : null,
      events: events.map((e, i) => ({
        name: e.name, source: `request form: event ${i + 1} name`, date_text: e.date || null, date_source: e.date ? `request form: event ${i + 1} date` : null,
        needs: e.needs ? e.needs.split(",").map((item, j) => ({ item: item.trim(), amount_text: j === 0 && parse(e.amount) !== null ? e.amount : null, amount_cents: j === 0 ? parse(e.amount) : null, category: /food|boba|snack|pizza/i.test(item) ? "Food" : /lantern|decor/i.test(item) ? "Decorations" : null, source: `request form: event ${i + 1} needs` })) : [],
      })),
      priorities: body.priorities ? body.priorities.split(/\d\.\s*|,|\n/).map((t) => t.trim()).filter(Boolean).map((text, k) => ({ text, rank: k + 1, source: "request form: priorities" })) : [],
      restrictions: [], not_provided: [], conflicts: [],
      past_spending: money.read ? { events_count: money.read.events.length, source: "Money Mastersheet (sample)" } : null,
      checks: ["Sample only: no AI was called in the design preview."],
    };
    const hold = confirmation ? null : "Starting funds aren't confirmed yet. Open Money, read the sheet, and confirm the total.";
    const ev = registration.events;
    const criteria = [
      { id: "C1", label: "Available funds are confirmed", required: true, met: !hold, finding: hold || fmtMoney(confirmation.total_cents) },
      { id: "C2", label: "At least one event is named", required: true, met: ev.length > 0, finding: ev.map((e) => e.name).join(", ") || "No events were named." },
      { id: "C3", label: "Every event says what it needs", required: true, met: ev.length > 0 && ev.every((e) => e.needs.length), finding: "" },
      { id: "C4", label: "Every event has a date", required: true, met: ev.length > 0 && ev.every((e) => e.date_text), finding: "" },
      { id: "C5", label: "Priorities are stated", required: true, met: registration.priorities.length > 0, finding: "" },
      { id: "C6", label: "Nothing contradicts itself", required: true, met: true, finding: "No conflicts found." },
      { id: "C7", label: "Past spending is available (optional)", required: false, met: Boolean(registration.past_spending), finding: "" },
      { id: "C8", label: "Needs have amounts (optional; options can estimate)", required: false, met: ev.every((e) => e.needs.every((n) => n.amount_cents !== null)), finding: "" },
    ];
    const sufficient = criteria.every((c) => !c.required || c.met);
    const assessment = { criteria, unclear: [], sufficient, next: sufficient ? "T4" : "T3", next_label: sufficient ? "Ready for the spending comparison (Group 5)." : "Needs details from you (questions arrive in Group 4)." };
    const status = hold ? "held" : sufficient ? "ready_for_comparison" : "needs_details";
    const now = new Date().toISOString();
    const row = { id, title: body.title, request_text: body.request_text, events, priorities: body.priorities || null, stated_funds_text: body.stated_funds_text || null, photo_path: body.photo_path, status, hold_reason: hold, created_at: now };
    const runs = [{ id: 1, task: "T1", attempt: 1, status: "completed", output: registration, model: "sample (no AI)", input_tokens: 0, output_tokens: 0, ms: 900, created_at: now }];
    if (!hold) runs.push({ id: 2, task: "T2", attempt: 1, status: "completed", output: assessment, model: "sample (no AI)", input_tokens: 0, output_tokens: 0, ms: 0, created_at: now });
    row.input_version = 1;
    runs.forEach((r) => { r.input_version = 1; });
    const questions = [];
    if (status === "needs_details") {
      const add = (finding, question, why) => questions.push({ id: questions.length + 1, request_id: id, input_version: 1, question_no: questions.length + 1, finding_id: `F${questions.length + 1}`, finding, question, why, required: true, created_at: now });
      ev.filter((e) => !e.needs.length).forEach((e) => add(`No needs listed for ${e.name}.`, `What does ${e.name} need?`, "BudgetPilot can only plan for needs you name."));
      ev.filter((e) => !e.date_text).forEach((e) => add(`No date for ${e.name}.`, `When is ${e.name}?`, "Dates decide the order money is spent in."));
      if (!registration.priorities.length) add("No priorities were given.", "What matters most to you in this budget, in order?", "Options follow your priorities.");
      runs.push({ id: 3, task: "T3", attempt: 1, status: "completed", output: { questions }, model: "sample (no AI)", input_tokens: 0, output_tokens: 0, ms: 0, created_at: now, input_version: 1 });
    }
    sampleRequests.unshift({ row, runs, questions, answers: [] });
    return { ok: true, status, request_id: id, reasons: [hold || assessment.next_label] };
  }

  // Design preview: answering the sample questions. All answered → complete; blanks are asked again.
  function sampleAnswer(body) {
    const r = sampleRequests.find((x) => x.row.id === body.request_id);
    if (!r) return { ok: false, reasons: ["No such request."] };
    const now = new Date().toISOString();
    const open = r.questions.filter((q) => q.input_version === r.row.input_version && !r.answers.some((a) => a.question_id === q.id));
    if (!open.length) return { ok: false, reasons: ["This request has no open questions."] };
    const given = new Map((body.answers || []).map((a) => [a.question_id, String(a.text || "").trim()]));
    if (!body.unavailable && !open.some((q) => given.get(q.id))) return { ok: false, reasons: ["Answer at least one question, or choose \"I don't have these details\"."] };
    open.forEach((q) => { const t = given.get(q.id) || null; r.answers.push({ question_id: q.id, request_id: r.row.id, outcome: t ? "answered" : body.unavailable ? "unavailable" : "unanswered", answer_text: t, answered_at: now }); });
    if (body.unavailable) {
      r.row.status = "held";
      r.row.hold_reason = "Details unavailable for: " + open.filter((q) => !given.get(q.id)).map((q) => `Q${q.question_no} ${q.finding}`).join("; ") + ". Held until you can add them in a new request.";
      return { ok: true, status: "held", request_id: r.row.id, reasons: [r.row.hold_reason] };
    }
    const v = ++r.row.input_version;
    const blanks = open.filter((q) => !given.get(q.id));
    const last = (task) => [...r.runs].reverse().find((x) => x.task === task && x.status === "completed");
    const t2 = structuredClone(last("T2").output);
    t2.sufficient = !blanks.length;
    t2.criteria.forEach((c) => { if (c.required) c.met = t2.sufficient || c.met; });
    r.runs.push({ ...last("T1"), id: r.runs.length + 1, input_version: v, created_at: now }, { ...last("T2"), output: t2, id: r.runs.length + 2, input_version: v, created_at: now });
    if (!blanks.length) { r.row.status = "ready_for_comparison"; return { ok: true, status: "ready_for_comparison", request_id: r.row.id, reasons: ["Ready for the spending comparison (Group 5)."] }; }
    let no = Math.max(...r.questions.map((q) => q.question_no));
    blanks.forEach((q) => r.questions.push({ ...q, id: r.questions.length + 1, question_no: ++no, input_version: v, created_at: now }));
    r.row.status = "needs_details";
    return { ok: true, status: "needs_details", request_id: r.row.id, reasons: [`${blanks.length} question${blanks.length === 1 ? "" : "s"} for you.`] };
  }

  const api = live || preview;

  async function agentStatus() {
    if (preview) return { ok: true, ready: false, paused: state.settings.paused?.value === true, message: "Sample status (design preview)." };
    try {
      const res = await fetch(cfg.agentUrl, { headers: { apikey: cfg.publishableKey } });
      return await res.json();
    } catch (e) {
      return { ok: false, message: "The agent function could not be reached." };
    }
  }

  // ---------- small pleasures ----------
  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg;
    t.classList.add("show");
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => t.classList.remove("show"), 2800);
  }

  function countUp(el, target, suffix = "") {
    if (reduceMotion || typeof target !== "number") { el.textContent = target + suffix; return; }
    const start = performance.now(), dur = 750;
    const step = (now) => {
      const p = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * eased) + suffix;
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  // Formats whole cents for display. The math itself happens on the server in cents.
  function fmtMoney(cents) {
    if (cents === null || cents === undefined) return "—";
    const s = (Math.abs(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
    return cents < 0 ? "−" + s : s;
  }
  function countUpMoney(el, cents) {
    if (reduceMotion || typeof cents !== "number") { el.textContent = fmtMoney(cents); return; }
    const start = performance.now(), dur = 800;
    const step = (now) => {
      const p = Math.min(1, (now - start) / dur);
      el.textContent = fmtMoney(p < 1 ? Math.round(cents * (1 - Math.pow(1 - p, 3))) : cents);
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function fmtWhen(iso) {
    return iso ? new Date(iso).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "—";
  }

  function confetti() {
    if (reduceMotion) return;
    const c = document.getElementById("confetti");
    const ctx = c.getContext("2d");
    c.width = innerWidth; c.height = innerHeight;
    const colors = ["#5b4cf5", "#8a7dff", "#ff8a65", "#12a37f", "#ffc94d", "#ff6fae"];
    const bits = Array.from({ length: 140 }, () => ({
      x: innerWidth / 2 + (Math.random() - .5) * 120, y: innerHeight * .35,
      vx: (Math.random() - .5) * 14, vy: Math.random() * -12 - 4,
      r: Math.random() * 6 + 4, a: Math.random() * Math.PI, va: (Math.random() - .5) * .3,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));
    const start = performance.now();
    (function frame(now) {
      ctx.clearRect(0, 0, c.width, c.height);
      for (const b of bits) {
        b.vy += .35; b.x += b.vx; b.y += b.vy; b.a += b.va;
        ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.a);
        ctx.fillStyle = b.color; ctx.fillRect(-b.r / 2, -b.r / 4, b.r, b.r / 2); ctx.restore();
      }
      if (now - start < 2200) requestAnimationFrame(frame); else ctx.clearRect(0, 0, c.width, c.height);
    })(start);
  }

  function friendlyError(err) {
    const m = (err && err.message) || String(err);
    if (/reserve_range/.test(m)) return "The reserve must be between 0% and 90%.";
    if (/daily_cap_range/.test(m)) return "AI runs per day must be a whole number from 0 to 500.";
    if (/club_name_length/.test(m)) return "The club name must be 1 to 80 characters.";
    if (/value_matches_kind/.test(m)) return "That value is the wrong type for this setting.";
    if (/Invalid login credentials/i.test(m)) return "That email and password don't match an account.";
    if (/spreadsheet_id_format/.test(m)) return "That doesn't look like a Google Sheets link.";
    if (/tab_name_length/.test(m)) return "The tab name must be 1 to 100 characters.";
    if (/stale_read/.test(m)) return "The sheet was read again since. Confirm the newest figures.";
    if (/funds_unreadable/.test(m)) return "Wallet or Venmo couldn't be read, so the funds can't be confirmed.";
    if (/budget_rules_length/.test(m)) return "Budget rules must be 1 to 8,000 characters.";
    if (/categories_length/.test(m)) return "Categories must be 1 to 2,000 characters, one per line.";
    if (/mime type|invalid_mime/i.test(m)) return "The calendar photo must be a JPEG, PNG, WebP or GIF image.";
    if (/maximum allowed size|too large/i.test(m)) return "The calendar photo must be 5 MB or smaller.";
    return m;
  }

  // ---------- theme ----------
  function currentTheme() {
    const set = document.documentElement.dataset.theme;
    if (set) return set;
    return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  function themeButton() {
    const dark = currentTheme() === "dark";
    return h("button", {
      class: "icon-btn", type: "button", title: dark ? "Switch to light mode" : "Switch to dark mode",
      "aria-label": dark ? "Switch to light mode" : "Switch to dark mode",
      onclick: () => {
        const next = currentTheme() === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        try { localStorage.setItem("bp-theme", next); } catch (e) { /* storage unavailable */ }
        render();
      },
    }, dark ? "☀️" : "🌙");
  }

  // ---------- modal asking for a value and a reason ----------
  function askReason({ title, text, confirm = "Save", danger = false, field = null, placeholder = "Why are you making this change?" }) {
    return new Promise((resolve) => {
      const reason = h("textarea", { id: "reason", rows: "3", placeholder, required: true });
      const valueInput = !field ? null
        : field.type === "textarea" ? h("textarea", { id: "value", rows: field.rows || "10", maxlength: field.maxlength }, String(field.value ?? ""))
        : h("input", { id: "value", type: field.type, value: field.value, min: field.min, max: field.max, step: field.step });
      const err = h("div", { class: "error", role: "alert" });
      const close = (result) => { backdrop.remove(); resolve(result); };
      const submit = (e) => {
        e.preventDefault();
        if (!reason.value.trim()) { err.textContent = "Please give a reason. Every change is recorded with its reason."; reason.focus(); return; }
        if (field && valueInput.value.trim() === "") { err.textContent = "Please enter a value."; valueInput.focus(); return; }
        close({ reason: reason.value.trim(), value: field ? valueInput.value : null });
      };
      const backdrop = h("div", { class: "modal-backdrop", onclick: (e) => { if (e.target === backdrop) close(null); } },
        h("form", { class: "card modal" + (field && field.type === "textarea" ? " wide" : ""), role: "dialog", "aria-modal": "true", "aria-labelledby": "modal-title", onsubmit: submit },
          h("h2", { id: "modal-title" }, title),
          text ? h("p", { class: "sub" }, text) : null,
          field ? [h("label", { for: "value" }, field.label), valueInput, field.hint ? h("div", { class: "hint" }, field.hint) : null] : null,
          h("label", { for: "reason" }, "Reason"),
          reason,
          err,
          h("div", { class: "actions" },
            h("button", { class: "btn ghost", type: "button", onclick: () => close(null) }, "Cancel"),
            h("button", { class: danger ? "btn danger" : "btn", type: "submit" }, confirm))));
      document.addEventListener("keydown", function esc(e) { if (e.key === "Escape") { document.removeEventListener("keydown", esc); close(null); } });
      document.body.append(backdrop);
      (valueInput || reason).focus();
    });
  }

  // ---------- yes/no modal ----------
  function confirmDialog({ title, text, confirm = "Confirm" }) {
    return new Promise((resolve) => {
      const close = (result) => { document.removeEventListener("keydown", esc); backdrop.remove(); resolve(result); };
      const esc = (e) => { if (e.key === "Escape") close(false); };
      const ok = h("button", { class: "btn", type: "submit" }, confirm);
      const backdrop = h("div", { class: "modal-backdrop", onclick: (e) => { if (e.target === backdrop) close(false); } },
        h("form", { class: "card modal", role: "dialog", "aria-modal": "true", "aria-labelledby": "modal-title", onsubmit: (e) => { e.preventDefault(); close(true); } },
          h("h2", { id: "modal-title" }, title),
          text ? h("p", { class: "sub" }, text) : null,
          h("div", { class: "actions" },
            h("button", { class: "btn ghost", type: "button", onclick: () => close(false) }, "Cancel"), ok)));
      document.addEventListener("keydown", esc);
      document.body.append(backdrop);
      ok.focus();
    });
  }

  // ---------- data loading ----------
  async function loadMoney() {
    const [status, connection, read, confirmation] = await Promise.all([
      api.sheetStatus(), api.connection(), api.latestRead(), api.latestConfirmation(),
    ]);
    state.money = { status, connection, read, confirmation };
  }

  async function load() {
    state.session = await api.session();
    if (!state.session) return;
    state.role = await api.role();
    if (!state.role) return;
    state.settings = await api.settings();
    if (state.role === "treasurer") {
      [state.history, state.people, state.plans, , state.reports] = await Promise.all([api.history(), api.people(), api.listRequests(), loadMoney(), api.listReports()]);
      state.lessons = await api.listLessons();
    }
    state.results = await api.listResults();
    state.agent = await agentStatus();
  }

  async function change(key, value, reason, successMsg) {
    try {
      await api.change(key, value, reason);
      await load();
      render();
      toast(successMsg);
      return true;
    } catch (e) {
      toast(friendlyError(e));
      return false;
    }
  }

  async function togglePause() {
    const paused = state.settings.paused?.value === true;
    const ans = await askReason(paused
      ? { title: "Switch BudgetPilot back on?", text: "It will start making recommendations, writing records, and learning again.", confirm: "Switch on" }
      : { title: "Pause BudgetPilot?", text: "While paused it makes no recommendations, writes no records, learns nothing, and calls no AI.", confirm: "Pause", danger: true });
    if (!ans) return;
    const ok = await change("paused", !paused, ans.reason, paused ? "BudgetPilot is back on." : "BudgetPilot is paused.");
    if (ok && paused) confetti();
  }

  // ---------- views ----------
  function topbar() {
    const route = currentRoute();
    const clubName = state.settings.club_name?.value || "Your club";
    return h("header", { class: "topbar" },
      h("div", { class: "brand" },
        h("div", { class: "brand-mark" }, planeIcon(20)),
        h("div", {}, "BudgetPilot", h("small", {}, clubName))),
      h("div", { class: "spacer" }),
      state.role === "treasurer"
        ? h("nav", { class: "nav", "aria-label": "Main" },
            h("a", { href: "#/dashboard", "aria-current": route === "dashboard" ? "page" : null }, "Dashboard"),
            h("a", { href: "#/plan", "aria-current": route === "plan" || route === "plan-detail" ? "page" : null }, "New plan"),
            h("a", { href: "#/money", "aria-current": route === "money" ? "page" : null }, "Money"),
            h("a", { href: "#/settings", "aria-current": route === "settings" ? "page" : null }, "Settings"))
        : h("span", { class: "pill muted" }, "👀 View only"),
      themeButton(),
      h("button", { class: "btn ghost small", type: "button", onclick: async () => { await api.signOut(); boot(); } }, "Sign out"));
  }

  function previewBanner() {
    if (!preview) return null;
    return h("div", { class: "banner" }, h("strong", {}, "Design preview."), " Sample data only: not connected to Supabase, and nothing is saved. Remove ?preview from the address to use the real app.");
  }

  function statusHero(canToggle) {
    const paused = state.settings.paused?.value === true;
    const s = state.settings.paused;
    return h("section", { class: "card hero" + (paused ? " is-paused" : ""), style: "--i:0" },
      h("div", { class: "pulse", "aria-hidden": "true" }),
      h("div", { class: "grow" },
        h("h2", {}, paused ? "BudgetPilot is paused" : "BudgetPilot is switched on"),
        h("p", {}, paused
          ? "No recommendations, no new records, no learning, no AI calls."
          : "Ready for planning requests. Start one on the New plan page."),
        s && s.reason ? h("p", { style: "font-size:.85rem" }, "Last change: “", s.reason, "”") : null),
      canToggle
        ? h("button", { class: "btn light", type: "button", onclick: togglePause }, paused ? "▶ Switch on" : "⏸ Pause")
        : null);
  }

  function statCard(i, emoji, title, value, suffix, sub, locked, money = false) {
    const big = h("div", { class: "big" }, locked ? "—" : "0");
    const card = h("article", { class: "card lift" + (locked ? " locked" : ""), style: `--i:${i}` },
      h("span", { class: "emoji", "aria-hidden": "true" }, emoji),
      h("h3", {}, title), big, h("p", { class: "sub" }, sub));
    if (!locked) (money ? countUpMoney(big, value) : countUp(big, value, suffix));
    return card;
  }

  function fundsCard(i) {
    const { read, confirmation } = state.money;
    const current = confirmation && read && confirmation.sheet_read_id === read.id;
    if (current) return statCard(i, "💰", "Starting funds", confirmation.total_cents, "", `Wallet + Venmo, confirmed ${fmtWhen(confirmation.confirmed_at)}.`, false, true);
    if (read && read.total_cents !== null) return statCard(i, "💰", "Starting funds", read.total_cents, "", "Wallet + Venmo from your sheet. Not confirmed yet: open Money to confirm.", false, true);
    return statCard(i, "💰", "Starting funds", 0, "", "Wallet + Venmo from your Money Mastersheet. Connect it on the Money page.", true);
  }

  function dashboardView() {
    const s = state.settings;
    const agentOk = state.agent && state.agent.ok;
    return h("div", { class: "shell" },
      topbar(), previewBanner(),

      overdueReviews().length ? h("div", { class: "banner" }, h("strong", {}, "⏰ Waiting for your review: "), overdueReviews().map((p, i) => [i ? ", " : "", h("a", { href: `#/plan/${p.id}` }, p.title)]), " (more than one business day).") : null,
      (state.reports || []).length ? h("div", { class: "banner" }, h("strong", {}, `⚑ ${state.reports.length} problem report${state.reports.length === 1 ? "" : "s"}: `), state.reports.slice(0, 3).map((r, i) => [i ? " · " : "", `“${r.report_text.slice(0, 80)}” (${fmtWhen(r.reported_at)})`])) : null,
      statusHero(true),
      h("div", { class: "grid" },
        fundsCard(1),
        statCard(2, "🛟", "Emergency reserve", Number(s.reserve_percent?.value ?? 0), "%", "Kept unspent in every plan.", false),
        statCard(3, "⚡", "AI runs per day", Number(s.daily_ai_cap?.value ?? 0), "", "The most AI calls BudgetPilot may make in a day.", false),
        h("a", { href: "#/plan", class: "card-link" }, statCard(4, "🗂️", "Planning requests", state.plans.length, "", state.plans.length ? "Open New plan to see them or start another." : "None yet. Start one on the New plan page.", false))),
      h("div", { class: "section-title" }, h("h2", {}, "Behind the scenes")),
      h("div", { class: "grid" },
        h("article", { class: "card", style: "--i:5" },
          h("h3", {}, "Agent function"),
          h("p", {}, h("span", { class: agentOk ? "pill good" : "pill bad" }, agentOk ? "● Reachable" : "● Not reachable")),
          h("p", { class: "sub" }, state.agent?.message || "")),
        h("article", { class: "card", style: "--i:6" },
          h("h3", {}, "Signed in as"),
          h("p", { style: "margin:4px 0 0;font-weight:700" }, state.session?.user?.email || ""),
          h("p", { class: "sub" }, "Treasurer: the only person who can use the agent and change settings."))));
  }

  function settingRow({ key, emoji, title, display, why, field, successMsg, parse }) {
    const row = state.settings[key];
    return h("div", { class: "setting-row" },
      h("div", { class: "grow" },
        h("div", { style: "font-weight:700" }, emoji, " ", title),
        h("div", { class: "why" }, why)),
      h("div", { class: "value" }, display(row?.value)),
      h("button", { class: "btn small", type: "button", onclick: async () => {
        const ans = await askReason({ title: `Change ${title.toLowerCase()}`, confirm: "Save change", field: { ...field, value: row?.value ?? "" } });
        if (!ans) return;
        const parsed = parse(ans.value);
        if (parsed === null) { toast("That value doesn't look right."); return; }
        await change(key, parsed, ans.reason, successMsg);
      } }, "Change"));
  }

  function settingsView() {
    const names = state.people;
    const fmt = (v) => (typeof v === "boolean" ? (v ? "on" : "off") : v === null || v === undefined ? "—" : String(v));
    const labelFor = (k) => state.settings[k]?.label || k;
    return h("div", { class: "shell" },
      topbar(), previewBanner(),
      statusHero(true),
      h("section", { class: "card", style: "--i:1" },
        h("h2", {}, "Settings"),
        h("p", { class: "sub" }, "Every change needs a reason and is kept in the history below. BudgetPilot reads these on every run."),
        settingRow({
          key: "reserve_percent", emoji: "🛟", title: "Emergency reserve",
          display: (v) => `${v}%`, why: "Share of available funds every plan leaves unspent (0–90%).",
          field: { label: "Reserve (%)", type: "number", min: "0", max: "90", step: "1", hint: "Your permissions plan starts this at 10%." },
          parse: (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; },
          successMsg: "Reserve updated.",
        }),
        settingRow({
          key: "daily_ai_cap", emoji: "⚡", title: "AI runs per day",
          display: (v) => String(v), why: "A spending limit on AI calls (0–500).",
          field: { label: "Runs per day", type: "number", min: "0", max: "500", step: "1" },
          parse: (v) => { const n = Number(v); return Number.isInteger(n) ? n : null; },
          successMsg: "Daily AI limit updated.",
        }),
        settingRow({
          key: "club_name", emoji: "🏷️", title: "Club name",
          display: (v) => String(v), why: "Shown at the top of every page. Each club runs its own copy of BudgetPilot.",
          field: { label: "Club name", type: "text" },
          parse: (v) => (v.trim() ? v.trim() : null),
          successMsg: "Club name updated.",
        }),
        settingRow({
          key: "categories", emoji: "🗃️", title: "Spending categories",
          display: (v) => h("span", { class: "value-small" }, String(v || "").split("\n").filter(Boolean).join(" · ")),
          why: "BudgetPilot sorts every need into one of these. One per line.",
          field: { label: "Categories (one per line)", type: "textarea", rows: "8", maxlength: "2000" },
          parse: (v) => { const t = v.split("\n").map((x) => x.trim()).filter(Boolean).join("\n"); return t ? t : null; },
          successMsg: "Categories updated.",
        }),
        settingRow({
          key: "budget_rules", emoji: "📏", title: "Budget rules",
          display: (v) => h("span", { class: "value-small" }, `${String(v || "").split("\n").filter(Boolean).length} lines`),
          why: "The club's rules every plan must follow. The starting text is a made-up draft (rule 4 is real): replace it.",
          field: { label: "Budget rules", type: "textarea", rows: "14", maxlength: "8000" },
          parse: (v) => (v.trim() ? v.trim() : null),
          successMsg: "Budget rules updated.",
        })),
      lessonsCard(),
      h("div", { class: "section-title" }, h("h2", {}, "History"), h("span", { class: "muted" }, "Permanent: changes can't be edited or deleted.")),
      h("section", { class: "card", style: "--i:2" },
        state.history.length
          ? h("ul", { class: "history" }, state.history.map((r) => h("li", {},
              h("div", {}, h("strong", {}, labelFor(r.key)), ": ", fmt(r.old_value), " → ", fmt(r.new_value)),
              h("div", {}, "“", r.reason, "”"),
              h("div", { class: "when" }, new Date(r.changed_at).toLocaleString(), " · ", names[r.changed_by]?.display_name || "unknown"))))
          : h("div", { class: "empty" }, h("div", { class: "art floaty" }, "📜"), h("p", { class: "muted" }, "No changes yet. Your first one will show up here."))));
  }

  // ---------- Money page (Group 2) ----------
  function sheetIdFrom(text) {
    const t = text.trim();
    const m = /\/spreadsheets\/d\/([A-Za-z0-9_-]+)/.exec(t);
    return m ? m[1] : t;
  }

  async function moneyAction(btn, busyText, fn) {
    const label = btn.textContent;
    btn.disabled = true; btn.textContent = busyText;
    try { await fn(); }
    catch (e) { toast(friendlyError(e)); }
    finally { btn.disabled = false; btn.textContent = label; }
  }

  async function refreshMoney(msg) {
    await loadMoney();
    render();
    if (msg) toast(msg);
  }

  function sheetAnswerProblem(ans) {
    if (ans && ans.ok) return null;
    return (ans && ans.reasons && ans.reasons[0]) || "Something went wrong.";
  }

  function connectSteps() {
    const { status, connection } = state.money;
    const st = status || {};
    const c = connection || {};
    const configured = st.google_configured === true;
    const connected = c.google_connected === true;
    const chosen = Boolean(c.spreadsheet_id);

    const connectBtn = h("button", { class: "btn small", type: "button", disabled: !configured, onclick: () => moneyAction(connectBtn, "Opening Google…", async () => {
      const ans = await api.sheetCall({ action: "connect_url", return_to: location.origin + location.pathname });
      const problem = sheetAnswerProblem(ans);
      if (problem) { toast(problem); return; }
      if (ans.preview) { await refreshMoney("Google connected (sample)."); return; }
      location.assign(ans.url);
    }) }, "Connect Google");
    const disconnectBtn = h("button", { class: "btn ghost small", type: "button", onclick: async () => {
      const yes = await confirmDialog({ title: "Disconnect Google?", text: "BudgetPilot will stop reading the sheet and Google will forget its permission. Past reads stay in the history.", confirm: "Disconnect" });
      if (!yes) return;
      moneyAction(disconnectBtn, "Disconnecting…", async () => {
        const problem = sheetAnswerProblem(await api.sheetCall({ action: "disconnect" }));
        if (problem) { toast(problem); return; }
        await refreshMoney("Google disconnected.");
      });
    } }, "Disconnect");

    const link = h("input", { id: "sheet-link", type: "text", placeholder: "https://docs.google.com/spreadsheets/d/…", value: chosen ? `https://docs.google.com/spreadsheets/d/${c.spreadsheet_id}` : "" });
    const tab = h("input", { id: "sheet-tab", type: "text", placeholder: "Leave empty for the first tab", value: c.tab_name || "" });
    const saveBtn = h("button", { class: "btn small", type: "submit" }, chosen ? "Save changes" : "Save");
    const sheetForm = h("form", { class: "sheet-form", onsubmit: (e) => {
      e.preventDefault();
      const id = sheetIdFrom(link.value);
      if (!id) { toast("Paste the link to your sheet first."); link.focus(); return; }
      moneyAction(saveBtn, "Saving…", async () => { await api.setSheet(id, tab.value.trim()); await refreshMoney("Sheet saved."); });
    } },
      h("div", { class: "grow" }, h("label", { for: "sheet-link" }, "Sheet link"), link),
      h("div", { class: "tab-field" }, h("label", { for: "sheet-tab" }, "Tab name"), tab),
      saveBtn);

    const paused = state.settings.paused?.value === true;
    const readBtn = h("button", { class: "btn", type: "button", disabled: !(configured && connected && chosen), onclick: () => moneyAction(readBtn, "Reading…", async () => {
      const ans = await api.sheetCall({ action: "read" });
      if (ans && ans.status === "paused") { toast(ans.reasons[0]); return; }
      const problem = sheetAnswerProblem(ans);
      if (problem) { toast(problem); await refreshMoney(); return; }
      const n = ans.read.problems.length;
      await refreshMoney(n ? `Read the sheet. ${n} cell${n === 1 ? " needs" : "s need"} a look.` : "Read the sheet. Everything was readable. 🎉");
    }) }, "📥 Read the sheet");

    const step = (n, done, title, body) => h("div", { class: "step" + (done ? " done" : "") },
      h("div", { class: "step-num", "aria-hidden": "true" }, done ? "✓" : String(n)),
      h("div", { class: "grow" }, h("div", { class: "step-title" }, title), body));

    return h("section", { class: "card", style: "--i:1" },
      h("h2", {}, "Your Money Mastersheet"),
      h("p", { class: "sub" }, "Read-only: BudgetPilot can look at your sheet but can never change it."),
      step(1, connected, "Connect Google",
        !configured
          ? h("p", { class: "sub" }, h("span", { class: "pill warn" }, "Not set up yet"), " Your team adds the Google sign-in keys in Supabase first (see the G2 check list).")
          : connected
            ? h("div", { class: "row" }, h("span", { class: "pill good" }, "● Connected"), disconnectBtn)
            : h("div", { class: "row" }, connectBtn, h("span", { class: "sub" }, "You'll sign in on Google's own page."))),
      step(2, chosen, "Choose the sheet", sheetForm),
      step(3, Boolean(state.money.read), "Read it",
        h("div", { class: "row" }, readBtn,
          paused ? h("span", { class: "pill warn" }, "Paused: reading is off") : h("span", { class: "sub" }, "Do this whenever the sheet changes."))));
  }

  function fundsSection(read) {
    const cf = state.money.confirmation;
    const current = cf && cf.sheet_read_id === read.id;
    const confirmBtn = h("button", { class: "btn", type: "button", onclick: async () => {
      const yes = await confirmDialog({
        title: `Confirm ${fmtMoney(read.total_cents)}?`,
        text: `Wallet ${fmtMoney(read.wallet_cents)} + Venmo ${fmtMoney(read.venmo_cents)}. BudgetPilot plans with this figure until you confirm a new one. The confirmation is kept permanently.`,
        confirm: "Yes, confirm",
      });
      if (!yes) return;
      moneyAction(confirmBtn, "Confirming…", async () => { await api.confirmFunds(read.id); await refreshMoney("Starting funds confirmed."); confetti(); });
    } }, `✅ Confirm ${fmtMoney(read.total_cents)} as starting funds`);

    let confirmArea;
    if (current) confirmArea = h("div", { class: "banner good" }, h("strong", {}, "Confirmed."), ` ${fmtMoney(cf.total_cents)} is your starting funds figure (confirmed ${fmtWhen(cf.confirmed_at)}).`);
    else if (read.total_cents === null) confirmArea = h("div", { class: "banner bad" }, h("strong", {}, "Can't confirm yet."), " Wallet or Venmo couldn't be read. Fix the cell in the sheet, then read it again.");
    else confirmArea = h("div", { class: "confirm-row" }, confirmBtn,
      cf ? h("span", { class: "sub" }, `Last confirmed: ${fmtMoney(cf.total_cents)} on ${fmtWhen(cf.confirmed_at)}. The sheet has been read again since.`)
         : h("span", { class: "sub" }, "Check these against the money box and the Venmo app before confirming."));

    return [
      h("div", { class: "section-title" }, h("h2", {}, "Funds"),
        h("span", { class: "muted" }, "Last changed (as seen by BudgetPilot): ", fmtWhen(read.first_seen_at), " · Read ", fmtWhen(read.read_at))),
      h("div", { class: "grid three" },
        statCard(2, "👛", "Wallet", read.wallet_cents, "", "Cash in the money box.", read.wallet_cents === null, true),
        statCard(3, "📱", "Venmo", read.venmo_cents, "", "The Venmo account balance.", read.venmo_cents === null, true),
        statCard(4, "💰", "Total", read.total_cents, "", "Wallet + Venmo: your starting funds.", read.total_cents === null, true)),
      h("section", { class: "card", style: "--i:5" }, confirmArea),
    ];
  }

  function problemsSection(read) {
    if (!read.problems.length) return null;
    return h("section", { class: "card problems", style: "--i:6" },
      h("h2", {}, "⚠️ Cells BudgetPilot couldn't read"),
      h("p", { class: "sub" }, "These are left out, never guessed. Fix them in the sheet, then read it again."),
      h("ul", { class: "problem-list" }, read.problems.map((p) => h("li", {},
        h("span", { class: "cell-ref" }, p.cell),
        h("span", { class: "grow" }, p.value ? h("code", {}, p.value) : null, p.value ? " " : null, p.why)))));
  }

  function diffCell(e) {
    if (e.planned_cents === null || e.actual_cents === null) return h("td", { class: "muted" }, "—");
    const d = e.actual_cents - e.planned_cents;
    if (d === 0) return h("td", {}, h("span", { class: "pill muted" }, "On budget"));
    return h("td", {}, h("span", { class: d > 0 ? "pill bad" : "pill good" }, d > 0 ? `${fmtMoney(d)} over` : `${fmtMoney(-d)} under`));
  }

  function eventsSection(read) {
    return [
      h("div", { class: "section-title" }, h("h2", {}, "Past events"), h("span", { class: "muted" }, `${read.events.length} from the sheet`)),
      h("section", { class: "card table-card", style: "--i:7" },
        read.events.length
          ? h("div", { class: "table-wrap" }, h("table", {},
              h("thead", {}, h("tr", {}, h("th", {}, "Event"), h("th", { class: "num" }, "Income"), h("th", { class: "num" }, "Planned"), h("th", { class: "num" }, "Actual"), h("th", {}, "Difference"))),
              h("tbody", {}, read.events.map((e) => h("tr", {},
                h("td", { class: "strong" }, e.event),
                h("td", { class: "num" }, fmtMoney(e.income_cents), e.income_blank ? h("span", { class: "tag", title: "The Income cell is empty, which means the event brought in nothing." }, "empty") : null),
                h("td", { class: "num" + (e.planned_cents === null && e.budget_text ? " flag" : "") }, e.planned_cents === null ? (e.budget_text ? `“${e.budget_text}”` : "—") : fmtMoney(e.planned_cents)),
                h("td", { class: "num" }, e.actual_cents === null ? h("span", { class: "muted" }, e.planned_cents === null ? "—" : "not yet") : fmtMoney(e.actual_cents)),
                diffCell(e))))))
          : h("p", { class: "muted" }, "No events found in the sheet.")),
    ];
  }

  function reimbursementsSection(read) {
    return [
      h("div", { class: "section-title" }, h("h2", {}, "Reimbursements and refunds"), h("span", { class: "muted" }, `${read.reimbursements.length} from the sheet`)),
      h("section", { class: "card table-card", style: "--i:8" },
        read.reimbursements.length
          ? h("div", { class: "table-wrap" }, h("table", {},
              h("thead", {}, h("tr", {}, h("th", {}, "Event"), h("th", { class: "num" }, "Amount"), h("th", {}, "Date"), h("th", {}, "Person"))),
              h("tbody", {}, read.reimbursements.map((r) => h("tr", {},
                h("td", { class: "strong" }, r.event || "—"),
                h("td", { class: "num" }, fmtMoney(r.amount_cents), r.amount_cents !== null && r.amount_cents < 0 ? h("span", { class: "tag" }, "refund") : null),
                h("td", {}, r.date ? new Date(r.date + "T12:00:00").toLocaleDateString([], { dateStyle: "medium" }) : (r.date_text || "—")),
                h("td", {}, r.person || "—"))))))
          : h("p", { class: "muted" }, "No reimbursements found in the sheet.")),
    ];
  }

  function moneyView() {
    const read = state.money.read;
    return h("div", { class: "shell" },
      topbar(), previewBanner(),
      connectSteps(),
      read
        ? [fundsSection(read), problemsSection(read), eventsSection(read), reimbursementsSection(read)]
        : h("section", { class: "card empty", style: "--i:2" },
            h("div", { class: "art floaty" }, "📊"),
            h("h2", {}, "No read yet"),
            h("p", { class: "muted" }, "Connect Google, choose the sheet, then click Read the sheet. Your funds and past events show up here.")));
  }

  // ---------- New plan page and request details (Group 3) ----------
  const STATUS_LABEL = {
    received: ["Received", "muted"], registered: ["Registered", "muted"],
    needs_details: ["Needs details", "warn"], ready_for_comparison: ["Ready for comparison", "good"],
    held: ["Held", "warn"], failed: ["Didn't finish", "bad"],
    options_ready: ["Options ready", "good"], needs_signoff: ["Needs your sign-off", "warn"], reviewed: ["Reviewed", "good"],
  };
  function statusPill(s) { const [t, c] = STATUS_LABEL[s] || [s, "muted"]; return h("span", { class: `pill ${c}` }, t); }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function loadPlans() { state.plans = await api.listRequests(); }

  function draftInput(id, label, key, opts = {}) {
    const d = state.draft;
    const el = opts.textarea
      ? h("textarea", { id, rows: opts.rows || "3", maxlength: opts.max, placeholder: opts.placeholder, oninput: (e) => { d[key] = e.target.value; } }, d[key])
      : h("input", { id, type: "text", maxlength: opts.max, placeholder: opts.placeholder, value: d[key], oninput: (e) => { d[key] = e.target.value; } });
    return h("div", { class: opts.cls || "" }, h("label", { for: id }, label, opts.optional ? h("span", { class: "optional" }, " (optional)") : null), el, opts.hint ? h("div", { class: "hint" }, opts.hint) : null);
  }

  function eventRows() {
    const d = state.draft;
    const field = (ev, i, key, label, max, placeholder) => h("div", { class: "ev-" + key },
      h("label", { for: `ev-${key}-${i}` }, label),
      h("input", { id: `ev-${key}-${i}`, type: "text", maxlength: max, placeholder, value: ev[key], oninput: (e) => { ev[key] = e.target.value; } }));
    return h("div", { class: "event-rows" },
      d.events.map((ev, i) => h("div", { class: "event-row" },
        h("div", { class: "ev-num", "aria-hidden": "true" }, String(i + 1)),
        field(ev, i, "name", "Event", "120", "Lunar New Year Night"),
        field(ev, i, "date", "Date", "40", "2/14/2027"),
        field(ev, i, "needs", "What it needs", "1000", "food for 80, lanterns, red envelopes"),
        field(ev, i, "amount", "Amount (optional)", "40", "$600"),
        d.events.length > 1
          ? h("button", { class: "icon-btn", type: "button", title: `Remove event ${i + 1}`, "aria-label": `Remove event ${i + 1}`, onclick: () => { d.events.splice(i, 1); render(); } }, "✕")
          : h("span", { class: "ev-spacer" }))),
      d.events.length < 20
        ? h("button", { class: "btn ghost small", type: "button", onclick: () => { d.events.push({ name: "", date: "", needs: "", amount: "" }); render(); document.getElementById(`ev-name-${d.events.length - 1}`)?.focus(); } }, "+ Add an event")
        : h("p", { class: "hint" }, "20 events is the most one request can hold."));
  }

  function fundsBanner() {
    const { read, confirmation } = state.money;
    if (!confirmation) return h("div", { class: "banner bad" }, h("strong", {}, "Funds aren't confirmed yet."), h("span", {}, "You can still send the request, but it will be held until you confirm the total on the ", h("a", { href: "#/money" }, "Money page"), "."));
    if (read && read.id !== confirmation.sheet_read_id && read.total_cents !== confirmation.total_cents) {
      return h("div", { class: "banner bad" }, h("strong", {}, "The sheet changed."), h("span", {}, `It now shows ${fmtMoney(read.total_cents)}, but you confirmed ${fmtMoney(confirmation.total_cents)}. Confirm the new figure on the `, h("a", { href: "#/money" }, "Money page"), " first."));
    }
    return h("div", { class: "banner good" }, h("strong", {}, `Planning with ${fmtMoney(confirmation.total_cents)}.`), ` Wallet + Venmo, confirmed ${fmtWhen(confirmation.confirmed_at)}.`);
  }

  async function submitPlan(btn, out) {
    const d = state.draft;
    const events = d.events.map((e) => ({ name: e.name.trim(), date: e.date.trim(), needs: e.needs.trim(), amount: e.amount.trim() })).filter((e) => e.name || e.date || e.needs || e.amount);
    const problems = [];
    if (!d.title.trim()) problems.push("Give the request a short name.");
    if (!d.request_text.trim()) problems.push("Describe what you need help budgeting.");
    events.forEach((e, i) => { if (!e.name) problems.push(`Event ${i + 1} needs a name.`); });
    if (problems.length) { out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Almost. "), problems.join(" "))); return; }

    const label = btn.textContent;
    btn.disabled = true;
    const say = (text) => out.replaceChildren(h("div", { class: "working", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), text));
    try {
      let photo_path = null;
      if (d.photo) { btn.textContent = "Uploading…"; say("Uploading the calendar photo…"); photo_path = await api.uploadPhoto(d.photo); }
      btn.textContent = "Working…";
      say("Registering your request and checking it's complete. This can take up to a minute.");
      let ans = await api.agentCall({ action: "start", title: d.title, request_text: d.request_text, events, priorities: d.priorities, stated_funds_text: d.stated_funds_text, photo_path });
      while (ans && ans.status === "retrying" && ans.request_id) {
        for (let s = ans.retry_in_seconds || 10; s > 0; s--) { say(`${ans.reasons[0]} (${s} s)`); await sleep(1000); }
        say("Trying again…");
        ans = await api.agentCall({ action: "continue", request_id: ans.request_id });
      }
      if (!ans || !ans.ok) {
        out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Not sent. "), ((ans && ans.reasons) || ["Something went wrong."]).join(" ")));
        return;
      }
      if (!ans.request_id) { out.replaceChildren(h("div", { class: "banner" }, h("strong", {}, "Nothing was sent. "), ans.reasons.join(" "))); return; }
      state.draft = emptyDraft();
      await loadPlans();
      location.hash = `#/plan/${ans.request_id}`;
      toast(ans.status === "options_ready" ? "Budget options are ready. 🎉" : ans.status === "needs_signoff" ? "Options ready; one needs your sign-off." : ans.status === "ready_for_comparison" ? "Request registered and complete. 🎉" : ans.status === "needs_details" ? "Request registered. BudgetPilot has a few questions for you." : ans.reasons[0]);
      if (ans.status === "ready_for_comparison") confetti();
    } catch (e) {
      out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Not sent. "), friendlyError(e), " What you typed is still here."));
    } finally {
      btn.disabled = false; btn.textContent = label;
    }
  }

  function requestList() {
    return [
      h("div", { class: "section-title" }, h("h2", {}, "Your requests"), h("span", { class: "muted" }, "Permanent: what you typed can't be edited or deleted.")),
      h("section", { class: "card", style: "--i:3" },
        state.plans.length
          ? h("ul", { class: "request-list" }, state.plans.map((r) => h("li", {},
              h("a", { href: `#/plan/${r.id}` }, h("span", { class: "grow strong" }, r.title), statusPill(r.status), h("span", { class: "when" }, fmtWhen(r.created_at))))))
          : h("div", { class: "empty" }, h("div", { class: "art floaty" }, "🗂️"), h("p", { class: "muted" }, "No requests yet. Your first one will show up here."))),
    ];
  }

  function planView() {
    const paused = state.settings.paused?.value === true;
    const agent = state.agent || {};
    const out = h("div", { class: "plan-out", "aria-live": "polite" });
    const btn = h("button", { class: "btn", type: "submit", disabled: paused }, "✈️ Send to BudgetPilot");
    const photo = h("input", { id: "photo", type: "file", accept: "image/jpeg,image/png,image/webp,image/gif", onchange: (e) => {
      const f = e.target.files[0] || null;
      if (f && f.size > 5 * 1024 * 1024) { toast("The calendar photo must be 5 MB or smaller."); e.target.value = ""; state.draft.photo = null; return; }
      state.draft.photo = f;
    } });
    return h("div", { class: "shell" },
      topbar(), previewBanner(),
      paused ? h("div", { class: "banner" }, h("strong", {}, "Paused."), " BudgetPilot won't take new requests until you switch it back on.") : null,
      !paused && agent.ok && agent.ai_configured === false ? h("div", { class: "banner" }, h("strong", {}, "AI not set up yet."), " Your team still needs to add the AI key. A request sent now is saved and waits.") : null,
      h("form", { class: "card plan-form", style: "--i:1", onsubmit: (e) => { e.preventDefault(); submitPlan(btn, out); } },
        h("h2", {}, "New planning request"),
        h("p", { class: "sub" }, "Tell BudgetPilot what's coming up. It organizes what you typed and checks nothing is missing. It never invents amounts and never decides for you."),
        fundsBanner(),
        draftInput("p-title", "Name for this request", "title", { max: "120", placeholder: "Winter quarter events" }),
        draftInput("p-request", "What do you need help budgeting?", "request_text", { textarea: true, rows: "4", max: "6000", placeholder: "Help me split our money between Lunar New Year Night and a boba social." }),
        h("h3", { class: "form-sub" }, "Events"),
        eventRows(),
        draftInput("p-priorities", "Priorities", "priorities", { textarea: true, rows: "2", max: "2000", placeholder: "1. Food  2. Decorations", hint: "What matters most, in order. Needed before options can be drafted." }),
        h("div", { class: "two-col" },
          draftInput("p-funds", "Available funds", "stated_funds_text", { max: "60", placeholder: "Leave empty to use the confirmed total", optional: true, hint: "If you type an amount and it differs from the confirmed total, the request is held so you can check." }),
          h("div", {}, h("label", { for: "photo" }, "Event calendar photo", h("span", { class: "optional" }, " (optional)")), photo,
            h("div", { class: "hint" }, "Used only for event names and dates. JPEG, PNG, WebP or GIF, up to 5 MB."))),
        h("div", { class: "actions" }, btn),
        out),
      requestList());
  }

  // ----- request details -----
  async function openPlanDetail(id) {
    state.planDetail = { id, loading: true, data: null };
    try { state.planDetail = { id, loading: false, data: await api.getRequest(id) }; }
    catch (e) { state.planDetail = { id, loading: false, data: null, error: friendlyError(e) }; }
    if (currentRoute() === "plan-detail") render();
  }

  function sourceTag(src) {
    return src ? h("span", { class: "tag src", title: "Where this came from" }, src.replace(/^request form: /, "")) : null;
  }

  function registrationCard(reg) {
    return h("section", { class: "card", style: "--i:3" },
      h("h2", {}, "📋 How BudgetPilot registered it"),
      h("p", { class: "sub" }, "Every entry shows where it came from. Anything the code couldn't trace back to what you typed was left out."),
      reg.funds ? h("p", {}, h("strong", {}, "Funds: "), fmtMoney(reg.funds.total_cents), " ", h("span", { class: "tag src" }, reg.funds.source)) : h("p", {}, h("strong", {}, "Funds: "), h("span", { class: "muted" }, "not confirmed")),
      reg.events.map((e) => h("div", { class: "reg-event" },
        h("div", { class: "reg-head" }, h("strong", {}, e.name), sourceTag(e.source), e.date_text ? [h("span", { class: "reg-date" }, "📅 ", e.date_text), sourceTag(e.date_source)] : h("span", { class: "pill warn" }, "No date")),
        e.needs.length
          ? h("ul", { class: "needs" }, e.needs.map((n) => h("li", {},
              h("span", { class: "grow" }, n.item),
              n.category ? h("span", { class: "tag" }, n.category) : h("span", { class: "tag muted-tag" }, "no category"),
              h("span", { class: "num" }, n.amount_cents === null || n.amount_cents === undefined ? h("span", { class: "muted" }, "no amount") : fmtMoney(n.amount_cents)),
              sourceTag(n.source))))
          : h("p", { class: "muted" }, "No needs listed."))),
      reg.priorities.length ? h("div", {}, h("h3", { class: "form-sub" }, "Priorities"), h("ol", { class: "plain" }, reg.priorities.map((p) => h("li", {}, p.text, " ", sourceTag(p.source))))) : null,
      reg.restrictions.length ? h("div", {}, h("h3", { class: "form-sub" }, "Restrictions"), h("ul", { class: "plain" }, reg.restrictions.map((p) => h("li", {}, p.text, " ", sourceTag(p.source))))) : null,
      reg.conflicts.length ? h("div", { class: "banner bad" }, h("strong", {}, "Conflicts: "), reg.conflicts.map((c) => c.what).join("; ")) : null,
      reg.checks.length ? h("details", { class: "checks" }, h("summary", {}, `Checked by code: ${reg.checks.length} change${reg.checks.length === 1 ? "" : "s"} to the AI's answer`), h("ul", {}, reg.checks.map((c) => h("li", {}, c)))) : h("p", { class: "hint" }, "Checked by code: the AI's answer matched what you typed."));
  }

  function assessmentCard(a, withAnswers) {
    return h("section", { class: "card", style: "--i:4" },
      h("h2", {}, "✅ Is anything missing?"),
      withAnswers ? h("p", { class: "hint" }, "Checked again with your answers added.") : null,
      h("div", { class: a.sufficient ? "banner good" : "banner" }, h("strong", {}, a.sufficient ? "Complete. " : "Needs details. "), a.sufficient ? a.next_label : "See the questions above."),
      h("ul", { class: "checklist" }, a.criteria.map((c) => h("li", { class: c.met ? "met" : c.required ? "missing" : "optional" },
        h("span", { class: "tick", "aria-hidden": "true" }, c.met ? "✓" : c.required ? "✕" : "–"),
        h("span", { class: "grow" }, h("strong", {}, c.label), c.finding ? h("div", { class: "why" }, c.finding) : null),
        h("span", { class: "sr-only" }, c.met ? "met" : "not met")))),
      a.unclear.length ? h("div", {}, h("h3", { class: "form-sub" }, "Unclear details"), h("ul", { class: "plain" }, a.unclear.map((u) => h("li", {},
        h("strong", {}, u.detail), u.required ? h("span", { class: "pill warn" }, "needed") : h("span", { class: "pill muted" }, "nice to have"),
        u.clarification_needed ? h("div", { class: "why" }, u.clarification_needed) : null)))) : null);
  }

  function runsCard(runs) {
    if (!runs.length) return null;
    return h("details", { class: "card runs", style: "--i:5" },
      h("summary", {}, `Behind the scenes: ${runs.length} step${runs.length === 1 ? "" : "s"} recorded`),
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Step"), h("th", { title: "Input version: 1 is what you typed; each round of answers adds one" }, "Version"), h("th", {}, "Try"), h("th", {}, "Result"), h("th", {}, "Model"), h("th", { class: "num" }, "Tokens in / out"), h("th", { class: "num" }, "Seconds"))),
        h("tbody", {}, runs.map((r) => h("tr", {},
          h("td", { class: "strong" }, ({ T1: "T1 Register", T2: "T2 Completeness", T3: "T3 Questions", T4: "T4 Compare (code)", T5: "T5 Options" })[r.task] || r.task),
          h("td", {}, String(r.input_version ?? 1)),
          h("td", {}, String(r.attempt)),
          h("td", {}, r.status, r.error ? h("div", { class: "why" }, r.error) : null),
          h("td", {}, r.model || "—"),
          h("td", { class: "num" }, r.input_tokens === null ? "—" : `${r.input_tokens} / ${r.output_tokens}`),
          h("td", { class: "num" }, r.ms === null ? "—" : (r.ms / 1000).toFixed(1))))))));
  }

  // ----- Group 4: questions and answers -----
  // Runs the agent and follows its retry waits, showing progress in `out`.
  async function agentWithRetries(body, out) {
    let ans = await api.agentCall(body);
    while (ans && ans.status === "retrying") {
      for (let s = ans.retry_in_seconds || 10; s > 0; s--) { out.replaceChildren(h("div", { class: "working" }, `${ans.reasons[0]} (${s} s)`)); await sleep(1000); }
      out.replaceChildren(h("div", { class: "working", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), "Trying again…"));
      ans = await api.agentCall(body.action === "post_event" ? body : { action: "continue", request_id: body.request_id });
    }
    return ans;
  }

  function questionsCard(row, questions, answers) {
    if (!questions.length) return null;
    const answerOf = new Map(answers.map((a) => [a.question_id, a]));
    const open = row.status === "needs_details" ? questions.filter((q) => q.input_version === row.input_version && !answerOf.has(q.id)) : [];
    const past = questions.filter((q) => answerOf.has(q.id));
    const drafts = state.answerDrafts[row.id] || (state.answerDrafts[row.id] = {});
    const out = h("div", { "aria-live": "polite" });
    const boxes = new Map();
    const sendBtn = h("button", { class: "btn", type: "submit" }, "Send answers");
    const noneBtn = h("button", { class: "btn ghost", type: "button" }, "I don't have these details");
    const send = async (unavailable) => {
      const list = open.map((q) => ({ question_id: q.id, text: boxes.get(q.id).value }));
      if (!unavailable && !list.some((a) => a.text.trim())) { out.replaceChildren(h("div", { class: "banner" }, "Answer at least one question, or choose \u201cI don't have these details\u201d.")); return; }
      if (unavailable) {
        const yes = await confirmDialog({ title: "Hold this request?", text: "BudgetPilot will hold the request and record that these details aren't available. Anything you typed in the boxes is saved as an answer. To go on later, start a new request with the details.", confirm: "Hold the request" });
        if (!yes) return;
      }
      sendBtn.disabled = noneBtn.disabled = true;
      out.replaceChildren(h("div", { class: "working", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), unavailable ? "Saving…" : "Checking your request again… this can take up to a minute."));
      try {
        const ans = await agentWithRetries({ action: "answer", request_id: row.id, answers: list, ...(unavailable ? { unavailable: true } : {}) }, out);
        if (!ans || !ans.ok || ans.status === "paused") {
          out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Not saved. "), ((ans && ans.reasons) || ["Something went wrong."]).join(" ")));
          sendBtn.disabled = noneBtn.disabled = false;
          return;
        }
        delete state.answerDrafts[row.id];
        await loadPlans();
        await openPlanDetail(row.id);
        toast(ans.status === "ready_for_comparison" ? "All set: the request is complete. 🎉" : (ans.reasons && ans.reasons[0]) || "Saved.");
        if (ans.status === "ready_for_comparison") confetti();
      } catch (e) {
        out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Not saved. "), friendlyError(e), " Your answers are still in the boxes."));
        sendBtn.disabled = noneBtn.disabled = false;
      }
    };
    noneBtn.onclick = () => send(true);
    const outcomeText = { unanswered: "unanswered", unavailable: "not available" };
    const rounds = [...new Set(past.map((q) => q.input_version))];
    return h("section", { class: "card questions", style: "--i:2", id: "questions" },
      h("h2", {}, open.length ? "❓ Questions for you" : "💬 Your answers"),
      open.length ? [
        h("p", { class: "sub" }, "BudgetPilot needs these to plan. Answer what you can; you can leave a box empty. Your answers are added to what you first typed, which stays as it was."),
        h("form", { onsubmit: (e) => { e.preventDefault(); send(false); } },
          open.map((q) => {
            const box = h("textarea", { id: `q-${q.id}`, rows: "2", maxlength: "2000", oninput: (e) => { drafts[q.id] = e.target.value; } }, drafts[q.id] || "");
            boxes.set(q.id, box);
            return h("div", { class: "q" },
              h("label", { for: `q-${q.id}` }, h("span", { class: "q-no" }, `Q${q.question_no}`), q.question, q.required ? null : h("span", { class: "optional" }, " (nice to have)")),
              h("div", { class: "why" }, h("strong", {}, "About: "), q.finding, q.why ? [" ", h("strong", {}, "Why: "), q.why] : null),
              box);
          }),
          h("div", { class: "actions" }, noneBtn, sendBtn)),
        out,
      ] : row.status === "needs_details" ? h("p", { class: "muted" }, "Waiting for BudgetPilot's next questions. Click Continue above.") : null,
      rounds.length ? h("div", { class: "past" },
        h("h3", { class: "form-sub" }, "Earlier answers"),
        rounds.map((v) => h("div", { class: "round" },
          h("div", { class: "hint" }, `Round ${rounds.indexOf(v) + 1} · asked ${fmtWhen(past.find((q) => q.input_version === v).created_at)}`),
          h("ul", { class: "plain" }, past.filter((q) => q.input_version === v).map((q) => {
            const a = answerOf.get(q.id);
            return h("li", {},
              h("div", {}, h("span", { class: "q-no" }, `Q${q.question_no}`), q.question),
              a.outcome === "answered"
                ? h("div", { class: "answer" }, h("span", { class: "typed" }, a.answer_text), h("span", { class: "when" }, " · ", fmtWhen(a.answered_at)))
                : h("div", { class: "answer muted" }, h("span", { class: "pill muted" }, outcomeText[a.outcome] || a.outcome), h("span", { class: "when" }, " · ", fmtWhen(a.answered_at))));
          }))))) : null);
  }

  // ----- Group 5: past vs planned, and budget options -----
  function comparisonCard(c) {
    return h("section", { class: "card", style: "--i:5" },
      h("h2", {}, "📊 Past vs. planned"),
      h("p", { class: "sub" }, "Matched by event name against the Money Mastersheet", c.source ? ` (${c.source})` : "", ". Worked out by code; nothing here is estimated."),
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Event"), h("th", { class: "num" }, "You typed"), h("th", {}, "Similar past events"), h("th", {}, "Note"))),
        h("tbody", {}, c.rows.map((r) => h("tr", {},
          h("td", { class: "strong" }, r.event),
          h("td", { class: "num" }, r.planned_cents === null ? h("span", { class: "muted" }, "—") : fmtMoney(r.planned_cents)),
          h("td", {}, r.past.length ? r.past.map((p) => h("div", {}, p.event, " ", h("span", { class: "muted" }, `planned ${fmtMoney(p.planned_cents)} · spent ${fmtMoney(p.actual_cents)}`))) : h("span", { class: "muted" }, "none")),
          h("td", {}, r.note)))))));
  }

  const BASIS_LABEL = { supplied: "your amount", past_spending: "past spending", estimate: "estimate", rule: "rule", adjusted: "adjusted" };
  const STEP_LABEL = { look_up_past_spending: "Looked up past spending", look_up_lessons: "Looked up lessons", check_draft: "Checked its draft", submit_options: "Submitted", "(no tool)": "Paused" };
  function optionsCard(d) {
    const L = d.limits;
    return h("section", { class: "card", style: "--i:6" },
      h("h2", {}, "🧭 Budget options"),
      h("p", { class: "sub" }, `Funds ${fmtMoney(L.funds_cents)} · reserve ${L.reserve_percent}% · spending limit ${fmtMoney(L.limit_cents)}. Totals are worked out by code. BudgetPilot doesn't pick one; you decide.`),
      h("div", { class: "options" }, d.options.map((o) => h("article", { class: "option" + (o.over_limit ? " over" : "") },
        h("div", { class: "opt-head" }, h("span", { class: "q-no" }, o.id), h("strong", {}, o.name)),
        o.over_limit ? h("div", { class: "banner" }, h("strong", {}, "⚠ Over the limit by ", fmtMoney(o.shortfall_cents), ". "), o.over_funds ? "It's also more than your funds. " : "", "Needs your sign-off.") : null,
        o.summary ? h("p", { class: "why" }, o.summary) : null,
        h("table", { class: "alloc" }, h("tbody", {}, o.allocations.map((a) => h("tr", {},
          h("td", {}, h("div", { class: "strong" }, a.event), h("div", { class: "why" }, a.category, a.note ? ` · ${a.note}` : "")),
          h("td", { class: "num" }, fmtMoney(a.amount_cents), h("div", {}, h("span", { class: "tag" + (a.is_estimate ? " est" : "") }, BASIS_LABEL[a.basis] || a.basis))))))),
        h("div", { class: "opt-total" }, h("span", {}, "Total"), h("strong", {}, fmtMoney(o.total_cents))),
        o.over_limit ? null : h("div", { class: "opt-total muted" }, h("span", {}, "Left within the limit"), h("span", {}, fmtMoney(o.unallocated_cents))),
        h("h3", { class: "form-sub" }, "Gains"), h("ul", { class: "plain" }, o.gains.map((g) => h("li", {}, "✓ ", g))),
        h("h3", { class: "form-sub" }, "Left underfunded"), h("ul", { class: "plain" }, o.underfunded.map((u) => h("li", {}, h("strong", {}, u.item), u.note ? h("div", { class: "why" }, u.note) : null))),
        h("details", {}, h("summary", {}, "Assumptions"), h("ul", { class: "plain" }, o.assumptions.map((a) => h("li", {}, a.text, " ", h("span", { class: "tag" + (a.is_estimate ? " est" : "") }, BASIS_LABEL[a.basis] || a.basis)))))))),
      d.agent_steps && d.agent_steps.length ? h("details", { class: "agent-steps" }, h("summary", {}, `🤖 How BudgetPilot worked (${d.agent_steps.length} steps it chose)`),
        h("ol", {}, d.agent_steps.map((x) => h("li", { class: x.ok ? "" : "bad-text" }, h("strong", {}, STEP_LABEL[x.tool] || x.tool), x.input ? ` (${x.input})` : "", ": ", x.result)))) : null,
      d.lessons_considered && d.lessons_considered.length ? h("div", {}, h("h3", { class: "form-sub" }, "🧠 Lessons BudgetPilot looked at"), h("ul", { class: "plain" }, d.lessons_considered.map((l) => h("li", {}, h("span", { class: "q-no" }, `L-${l.id}`), " ", l.lesson, " ", h("span", { class: "tag" }, l.topic))))) : null,
      d.notes_for_reviewer && d.notes_for_reviewer.length ? h("div", {}, h("h3", { class: "form-sub" }, "Notes for the reviewer"), h("ul", { class: "plain" }, d.notes_for_reviewer.map((n) => h("li", {}, n)))) : null);
  }

  // ----- Group 7: learn from events -----
  function lessonsCard() {
    const list = state.lessons || [];
    const now = Date.now();
    return h("section", { class: "card", style: "--i:2" },
      h("h2", {}, "🧠 Lessons"),
      h("p", { class: "sub" }, "BudgetPilot learns one lesson from each post-event review you save, and names the relevant ones when it drafts options. A lesson can only add caution. Lessons expire 1 year after they're learned. Switch any lesson off if it's wrong."),
      list.length ? h("ul", { class: "history lessons" }, list.map((l) => {
        const expired = new Date(l.expires_at).getTime() <= now;
        const state_ = expired ? "Expired" : l.active ? "On" : "Off";
        return h("li", {},
          h("div", { class: "reg-head" }, h("span", { class: "q-no" }, `L-${l.id}`), h("strong", {}, l.lesson), h("span", { class: "spacer" }),
            h("span", { class: "pill " + (state_ === "On" ? "good" : "") }, state_),
            expired ? null : h("button", { class: "btn ghost small", type: "button", onclick: async () => {
              const ans = await askReason({ title: l.active ? "Switch this lesson off?" : "Switch this lesson back on?", text: l.lesson, confirm: l.active ? "Switch off" : "Switch on" });
              if (!ans) return;
              try { await api.setLessonActive(l.id, !l.active, ans.reason); state.lessons = await api.listLessons(); render(); toast(l.active ? "Lesson switched off." : "Lesson switched on."); }
              catch (e) { toast(friendlyError(e)); }
            } }, l.active ? "Switch off" : "Switch on")),
          h("div", { class: "when" }, `${l.topic} · learned ${fmtWhen(l.created_at)} · expires ${new Date(l.expires_at).toLocaleDateString()}`),
          l.switched_reason ? h("div", { class: "why" }, `Last switched ${fmtWhen(l.switched_at)}: “`, l.switched_reason, "”") : null);
      })) : h("div", { class: "empty" }, h("div", { class: "art floaty" }, "🧠"), h("p", { class: "muted" }, "No lessons yet. After an event, open its reviewed budget and fill in “After the event”.")));
  }

  function postEventCard(row, res, postEvents, lessons) {
    if (state.role !== "treasurer") return null;
    const per = postEvents.find((p) => p.result_id === res.id);
    const out = h("div", { "aria-live": "polite" });
    const send = async (body, btn) => {
      btn.disabled = true;
      out.replaceChildren(h("div", { class: "working", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), "Saving and learning a lesson…"));
      try {
        const ans = await agentWithRetries({ action: "post_event", request_id: row.id, result_id: res.id, ...body }, out);
        if (!ans || !ans.ok) { out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Not saved. "), ((ans && ans.reasons) || ["Something went wrong."]).join(" "))); btn.disabled = false; return; }
        if (state.role === "treasurer") state.lessons = await api.listLessons();
        await openPlanDetail(row.id);
        toast(ans.reasons[0]);
      } catch (e) { out.replaceChildren(h("div", { class: "banner bad" }, friendlyError(e))); btn.disabled = false; }
    };
    if (per) {
      const lesson = lessons.find((l) => l.learned_from === per.id);
      const retry = h("button", { class: "btn ghost small", type: "button" }, "Learn the lesson");
      retry.onclick = () => send({}, retry);
      return h("section", { class: "card", style: "--i:3" },
        h("h2", {}, "📝 After the event"),
        h("p", { class: "sub" }, `Saved ${fmtWhen(per.reviewed_at)}${per.attendance !== null ? ` · ${per.attendance} people came` : ""}. Permanent.`),
        h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, h("th", {}, "Category"), h("th", { class: "num" }, "Planned"), h("th", { class: "num" }, "Actual"), h("th", { class: "num" }, "Difference"))),
          h("tbody", {}, per.actuals.map((a) => h("tr", {}, h("td", { class: "strong" }, a.category), h("td", { class: "num" }, fmtMoney(a.planned_cents)), h("td", { class: "num" }, fmtMoney(a.actual_cents)),
            h("td", { class: "num" + (a.diff_cents > 0 ? " bad-text" : "") }, `${a.diff_cents > 0 ? "+" : a.diff_cents < 0 ? "−" : ""}${fmtMoney(Math.abs(a.diff_cents))}`)))))),
        h("p", {}, h("strong", {}, "Why it differed: "), per.reasons),
        lesson ? h("div", { class: "banner good-banner" }, h("strong", {}, `🧠 Lesson L-${lesson.id} (${lesson.topic}): `), lesson.lesson, lesson.active ? "" : " (switched off)")
          : h("div", {}, h("p", { class: "muted" }, "No lesson learned yet."), retry),
        out);
    }
    const cats = [...new Set(res.result.allocations.map((a) => a.category))];
    const planned = (c) => res.result.allocations.filter((a) => a.category === c).reduce((s, a) => s + a.amount_cents, 0);
    const boxes = cats.map((c) => h("input", { type: "text", inputmode: "decimal", placeholder: "$0.00", "aria-label": `Actual spent on ${c}`, maxlength: "20" }));
    const attendance = h("input", { type: "number", min: "0", step: "1", id: "pe-att", placeholder: "optional" });
    const reasons = h("textarea", { id: "pe-reasons", rows: "3", maxlength: "4000", placeholder: "Why did spending differ from the plan? (or say it didn't)" });
    const btn = h("button", { class: "btn", type: "submit" }, "Save and learn a lesson");
    return h("section", { class: "card", style: "--i:3" },
      h("h2", {}, "📝 After the event"),
      h("p", { class: "sub" }, "When the event is over, enter what was actually spent. BudgetPilot compares it with this budget and learns one short lesson for future plans. This uses one AI run."),
      h("form", { onsubmit: (e) => {
        e.preventDefault();
        const actuals = cats.map((c, i) => ({ category: c, amount: boxes[i].value.trim() })).filter((a) => a.amount);
        if (!actuals.length) { out.replaceChildren(h("div", { class: "banner" }, "Enter what was actually spent for at least one category.")); return; }
        if (!reasons.value.trim()) { out.replaceChildren(h("div", { class: "banner" }, "Say briefly why spending differed (or that it didn't).")); reasons.focus(); return; }
        send({ actuals, attendance: attendance.value, reasons: reasons.value }, btn);
      } },
        h("table", { class: "alloc" }, h("tbody", {}, cats.map((c, i) => h("tr", {}, h("td", {}, h("div", { class: "strong" }, c), h("div", { class: "why" }, `Planned ${fmtMoney(planned(c))}`)), h("td", { class: "num" }, boxes[i]))))),
        h("label", { for: "pe-att" }, "How many people came"), attendance,
        h("label", { for: "pe-reasons" }, "Reasons for big differences"), reasons,
        h("div", { class: "actions" }, btn)),
      out);
  }

  // ----- Group 6: review and release -----
  function resultCard(res, opts = {}) {
    const r = res.result;
    return h("section", { class: "card result", style: "--i:2" },
      h("div", { class: "reg-head" }, h("h2", { style: "margin:0" }, opts.heading || "✅ Reviewed budget"), h("span", { class: "pill good" }, "Reviewed"), h("span", { class: "spacer" }), reportButton(res)),
      h("p", { class: "sub" }, opts.showTitle ? [h("strong", {}, res.title), " · "] : null, `Option ${r.option_id}: ${r.option_name} · signed off ${fmtWhen(res.signed_off_at)}`),
      r.over_limit ? h("div", { class: "banner" }, h("strong", {}, "Over the limit by ", fmtMoney(r.shortfall_cents), ", signed off by the treasurer.")) : null,
      h("div", { class: "table-wrap" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", {}, "Event"), h("th", {}, "Category"), h("th", { class: "num" }, "Amount"))),
        h("tbody", {}, r.allocations.map((a) => h("tr", {}, h("td", { class: "strong" }, a.event), h("td", {}, a.category, a.note ? h("div", { class: "why" }, a.note) : null), h("td", { class: "num" }, fmtMoney(a.amount_cents))))))),
      h("div", { class: "opt-total" }, h("span", {}, "Total"), h("strong", {}, fmtMoney(r.total_cents))),
      h("div", { class: "opt-total muted" }, h("span", {}, `Kept in reserve (${r.limits.reserve_percent}%) and unspent`), h("span", {}, fmtMoney(r.limits.funds_cents - r.total_cents))),
      r.changes.length ? h("div", {}, h("h3", { class: "form-sub" }, "Changes made at review"), h("ul", { class: "plain" }, r.changes.map((c) => h("li", {}, `${c.event} / ${c.category}: ${fmtMoney(c.from_cents)} → ${fmtMoney(c.to_cents)}`)))) : null,
      r.left_underfunded.length ? h("div", {}, h("h3", { class: "form-sub" }, "Still underfunded"), h("ul", { class: "plain" }, r.left_underfunded.map((u) => h("li", {}, h("strong", {}, u.item), u.note ? h("div", { class: "why" }, u.note) : null)))) : null,
      r.notes ? h("p", {}, h("strong", {}, "Treasurer's notes: "), r.notes) : null);
  }

  function reportButton(res) {
    return h("button", { class: "btn ghost small", type: "button", onclick: async () => {
      const ans = await askReason({ title: "Report a problem", text: "Say what looks wrong. The treasurer sees your report together with a copy of this result.", confirm: "Send report", placeholder: "What looks wrong?" });
      if (!ans) return;
      try { await api.reportProblem(res.id, ans.reason); toast("Report sent to the treasurer."); }
      catch (e) { toast(friendlyError(e)); }
    } }, "⚑ Report a problem");
  }

  function reviewCard(row, draft) {
    const out = h("div", { "aria-live": "polite" });
    const picked = { id: null };
    const amountBoxes = {};
    const notes = h("textarea", { id: "rv-notes", rows: "3", maxlength: "4000", placeholder: "Notes (needed to send back, mark unresolved, or go over the limit)" });
    const signoff = h("input", { id: "rv-signoff", type: "checkbox" });
    const signoffRow = h("label", { class: "check", for: "rv-signoff", hidden: true }, signoff, " I sign off on going over the spending limit (reason in the notes).");
    const totalLine = h("div", { class: "opt-total" });
    const editor = h("div", {});
    const recalc = () => {
      if (!picked.id) { totalLine.replaceChildren(); return; }
      const o = draft.options.find((x) => x.id === picked.id);
      const total = o.allocations.reduce((sum, a, i) => sum + Math.max(0, Math.round(Number(amountBoxes[i].value) || 0)) * 100, 0);
      const over = total > draft.limits.limit_cents;
      signoffRow.hidden = !over;
      totalLine.replaceChildren(h("span", {}, "Total after your changes"), h("strong", { class: over ? "bad-text" : "" }, fmtMoney(total), over ? ` (over by ${fmtMoney(total - draft.limits.limit_cents)})` : ""));
    };
    const pick = (id) => {
      picked.id = id;
      const o = draft.options.find((x) => x.id === id);
      Object.keys(amountBoxes).forEach((k) => delete amountBoxes[k]);
      editor.replaceChildren(h("p", { class: "hint" }, "You can change any amount (whole dollars) before approving. Only the changes you make here are applied."),
        h("table", { class: "alloc" }, h("tbody", {}, o.allocations.map((a, i) => {
          const box = h("input", { type: "number", min: "0", step: "1", value: String(a.amount_cents / 100), "aria-label": `${a.event} ${a.category} amount`, oninput: recalc });
          amountBoxes[i] = box;
          return h("tr", {}, h("td", {}, h("div", { class: "strong" }, a.event), h("div", { class: "why" }, a.category)), h("td", { class: "num" }, "$", box));
        }))), totalLine);
      radios.forEach((r) => { r.checked = r.value === id; });
      recalc();
    };
    const radios = draft.options.map((o) => h("input", { type: "radio", name: "rv-option", value: o.id, id: `rv-${o.id}`, onchange: () => pick(o.id) }));
    const send = async (outcome) => {
      const body = { action: "review", request_id: row.id, outcome, notes: notes.value };
      if (outcome === "approved") {
        if (!picked.id) { out.replaceChildren(h("div", { class: "banner" }, "Choose the option you're approving.")); return; }
        const o = draft.options.find((x) => x.id === picked.id);
        body.option_id = picked.id;
        body.amounts = o.allocations.map((a, i) => ({ index: i, amount_dollars: Math.round(Number(amountBoxes[i].value) || 0) })).filter((e, i) => e.amount_dollars * 100 !== o.allocations[i].amount_cents);
        body.over_limit_signoff = signoff.checked;
      } else if (!notes.value.trim()) { out.replaceChildren(h("div", { class: "banner" }, "Write in the notes what needs to change or what is unresolved.")); notes.focus(); return; }
      const label = outcome === "approved" ? `Approve option ${picked.id}?` : outcome === "corrections" ? "Send back for new options?" : "Mark as unresolved?";
      const text = outcome === "approved" ? "This saves the reviewed budget with your name and the time. Board members will be able to see it. It doesn't spend or move any money." : outcome === "corrections" ? "BudgetPilot drafts new options using your notes. This uses a few AI runs." : "The request is held with your notes.";
      if (!(await confirmDialog({ title: label, text, confirm: "Yes" }))) return;
      buttons.forEach((b) => { b.disabled = true; });
      out.replaceChildren(h("div", { class: "working", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), outcome === "corrections" ? "Drafting new options… this can take up to a minute." : "Saving…"));
      try {
        const ans = await agentWithRetries(body, out);
        if (!ans || !ans.ok) { out.replaceChildren(h("div", { class: "banner bad" }, h("strong", {}, "Not saved. "), ((ans && ans.reasons) || ["Something went wrong."]).join(" "))); buttons.forEach((b) => { b.disabled = false; }); return; }
        await loadPlans();
        state.results = await api.listResults();
        await openPlanDetail(row.id);
        toast(ans.reasons[0]);
        if (ans.status === "reviewed") confetti();
      } catch (e) { out.replaceChildren(h("div", { class: "banner bad" }, friendlyError(e))); buttons.forEach((b) => { b.disabled = false; }); }
    };
    const buttons = [
      h("button", { class: "btn", type: "button", onclick: () => send("approved") }, "✅ Approve"),
      h("button", { class: "btn ghost", type: "button", onclick: () => send("corrections") }, "↩ Send back for changes"),
      h("button", { class: "btn ghost", type: "button", onclick: () => send("unresolved") }, "⏸ Unresolved"),
    ];
    return h("section", { class: "card review", style: "--i:2" },
      h("h2", {}, "🖊️ Your review"),
      h("p", { class: "sub" }, "Pick one outcome. Approving saves the budget with your name and the time; nothing is bought or paid."),
      h("div", { class: "rv-options" }, draft.options.map((o, i) => h("label", { class: "rv-pick", for: `rv-${o.id}` }, radios[i], h("span", { class: "q-no" }, o.id), " ", o.name, " · ", fmtMoney(o.total_cents), o.over_limit ? h("span", { class: "pill warn" }, "over limit") : null))),
      editor, signoffRow,
      h("label", { for: "rv-notes" }, "Notes"), notes,
      h("div", { class: "actions" }, ...buttons), out);
  }

  // Draft options waiting more than one business day (P14: reminder to the treasurer).
  function overdueReviews() {
    const businessDaysSince = (iso) => { let d = new Date(iso), n = 0; const now = new Date(); while (d < now) { d = new Date(d.getTime() + 86400000); if (d <= now && d.getDay() !== 0 && d.getDay() !== 6) n++; } return n; };
    return state.plans.filter((p) => (p.status === "options_ready" || p.status === "needs_signoff") && businessDaysSince(p.updated_at || p.created_at) >= 1);
  }

  function planDetailView() {
    const id = decodeURIComponent(location.hash.replace(/^#\/plan\//, ""));
    const pd = state.planDetail;
    if (!pd || pd.id !== id) { openPlanDetail(id); }
    const shell = (...kids) => h("div", { class: "shell" }, topbar(), previewBanner(), h("p", {}, h("a", { href: "#/plan", class: "back" }, "← All requests")), ...kids);
    if (!pd || pd.id !== id || pd.loading) return shell(h("section", { class: "card empty" }, h("div", { class: "floaty", style: "font-size:2rem" }, "✈️"), h("p", { class: "muted" }, "Loading…")));
    if (!pd.data) return shell(h("section", { class: "card empty" }, h("div", { class: "art" }, "🔍"), h("h2", {}, "Request not found"), h("p", { class: "muted" }, pd.error || "It may belong to another copy of BudgetPilot.")));
    const { row, runs } = pd.data;
    const questions = pd.data.questions || [], answers = pd.data.answers || [];
    // The newest check: completed runs of the highest input version.
    const latest = (task) => runs.filter((r) => r.task === task && r.status === "completed").sort((a, b) => (a.input_version ?? 1) - (b.input_version ?? 1) || a.id - b.id).pop();
    const t1 = latest("T1");
    const t2 = latest("T2");
    const t4 = latest("T4");
    const t5 = latest("T5");
    const unavailableHold = row.status === "held" && String(row.hold_reason || "").startsWith("Details unavailable");
    const hasOpen = questions.some((q) => q.input_version === row.input_version && !answers.some((a) => a.question_id === q.id));
    const canContinue = (["received", "registered", "held", "failed", "ready_for_comparison"].includes(row.status) && !unavailableHold) || (row.status === "needs_details" && !hasOpen);
    const out = h("div", { "aria-live": "polite" });
    const contBtn = canContinue ? h("button", { class: "btn small", type: "button", onclick: async () => {
      contBtn.disabled = true;
      out.replaceChildren(h("div", { class: "working", role: "status" }, h("span", { class: "spinner", "aria-hidden": "true" }), "Working… this can take up to a minute."));
      try {
        let ans = await api.agentCall({ action: "continue", request_id: row.id });
        while (ans && ans.status === "retrying") {
          for (let s = ans.retry_in_seconds || 10; s > 0; s--) { out.replaceChildren(h("div", { class: "working" }, `${ans.reasons[0]} (${s} s)`)); await sleep(1000); }
          ans = await api.agentCall({ action: "continue", request_id: row.id });
        }
        await loadPlans();
        await openPlanDetail(row.id);
        toast((ans && ans.reasons && ans.reasons[0]) || "Done.");
      } catch (e) { toast(friendlyError(e)); contBtn.disabled = false; }
    } }, row.status === "failed" ? "Try again" : row.status === "ready_for_comparison" ? "Get budget options" : "Continue") : null;
    const ev = Array.isArray(row.events) ? row.events : [];
    return shell(
      h("section", { class: "card", style: "--i:1" },
        h("div", { class: "reg-head" }, h("h2", { style: "margin:0" }, row.title), statusPill(row.status), h("span", { class: "spacer" }), contBtn),
        h("p", { class: "sub" }, "Sent ", fmtWhen(row.created_at)),
        row.hold_reason ? h("div", { class: row.status === "failed" ? "banner bad" : "banner" }, h("strong", {}, row.status === "failed" ? "Didn't finish. " : row.status === "needs_signoff" ? "Needs your sign-off. " : "Held. "), row.hold_reason) : null,
        row.status === "received" && !row.hold_reason ? h("div", { class: "banner" }, h("strong", {}, "Waiting. "), "Saved but not checked yet (BudgetPilot was paused or the AI wasn't set up). Click Continue when it's ready.") : null,
        out),
      h("section", { class: "card", style: "--i:2" },
        h("h2", {}, "✍️ What you typed"),
        h("p", { class: "typed" }, row.request_text),
        ev.length ? h("div", { class: "table-wrap" }, h("table", {},
          h("thead", {}, h("tr", {}, h("th", {}, "Event"), h("th", {}, "Date"), h("th", {}, "Needs"), h("th", { class: "num" }, "Amount"))),
          h("tbody", {}, ev.map((e) => h("tr", {}, h("td", { class: "strong" }, e.name), h("td", {}, e.date || "—"), h("td", {}, e.needs || "—"), h("td", { class: "num" }, e.amount || "—")))))) : h("p", { class: "muted" }, "No event rows."),
        row.priorities ? h("p", {}, h("strong", {}, "Priorities: "), row.priorities) : null,
        row.stated_funds_text ? h("p", {}, h("strong", {}, "Available funds you typed: "), row.stated_funds_text) : null,
        row.photo_path ? h("p", { class: "hint" }, "📷 A calendar photo was attached.") : null),
      (pd.data.results || []).length ? resultCard(pd.data.results[pd.data.results.length - 1]) : null,
      (pd.data.results || []).length ? postEventCard(row, pd.data.results[pd.data.results.length - 1], pd.data.postEvents || [], pd.data.lessons || []) : null,
      (row.status === "options_ready" || row.status === "needs_signoff") && t5 ? reviewCard(row, t5.output) : null,
      questionsCard(row, questions, answers),
      t1 ? registrationCard(t1.output) : null,
      t2 ? assessmentCard(t2.output, (row.input_version ?? 1) > 1) : null,
      t5 ? optionsCard(t5.output) : null,
      t4 ? comparisonCard(t4.output) : null,
      runsCard(runs));
  }

  function boardView() {
    return h("div", { class: "shell" },
      topbar(), previewBanner(),
      h("div", { class: "banner info" }, h("strong", {}, "View only."), " You can see BudgetPilot's reviewed budget plans. Only the treasurer can use the agent."),
      statusHero(false),
      (state.results || []).length
        ? (state.results || []).map((r) => resultCard(r, { heading: "📘 Reviewed budget", showTitle: true }))
        : h("section", { class: "card empty", style: "--i:1" },
            h("div", { class: "art floaty" }, "🗳️"),
            h("h2", {}, "No reviewed plans yet"),
            h("p", { class: "muted" }, "When the treasurer reviews and approves a budget plan, it shows up here.")));
  }

  function notListedView() {
    return h("div", { class: "signin" },
      h("section", { class: "card" },
        h("div", { class: "brand" }, h("div", { class: "brand-mark" }, planeIcon(20)), "BudgetPilot"),
        h("h1", {}, "Almost there"),
        h("p", { class: "muted" }, "You're signed in as ", h("strong", {}, state.session?.user?.email || ""), ", but this account isn't on BudgetPilot's list yet. Ask the treasurer to add you."),
        h("button", { class: "btn ghost", type: "button", onclick: async () => { await api.signOut(); boot(); } }, "Sign out")));
  }

  function signInView(message) {
    const email = h("input", { id: "email", type: "email", autocomplete: "username", required: true });
    const password = h("input", { id: "password", type: "password", autocomplete: "current-password", required: true });
    const err = h("div", { class: "error", role: "alert" }, message || "");
    const btn = h("button", { class: "btn", type: "submit" }, "Sign in");
    return h("div", { class: "signin" },
      h("form", { class: "card", onsubmit: async (e) => {
          e.preventDefault();
          btn.disabled = true; btn.textContent = "Signing in…"; err.textContent = "";
          try { await api.signIn(email.value.trim(), password.value); await boot(); }
          catch (ex) { err.textContent = friendlyError(ex); btn.disabled = false; btn.textContent = "Sign in"; }
        } },
        h("div", { style: "display:flex;justify-content:space-between;align-items:center" },
          h("div", { class: "brand" }, h("div", { class: "brand-mark floaty" }, planeIcon(20)), "BudgetPilot"),
          themeButton()),
        h("h1", {}, "Welcome back 👋"),
        h("p", { class: "muted", style: "margin:0" }, "Budget options for your club, drafted in seconds. You stay in charge of every decision."),
        h("label", { for: "email" }, "Email"), email,
        h("label", { for: "password" }, "Password"), password,
        err, btn,
        h("p", { class: "hint", style: "text-align:center" }, "Accounts are created by the treasurer. There's no public sign-up.")));
  }

  function currentRoute() {
    const r = location.hash.replace(/^#\/?/, "");
    if (r === "settings") return "settings";
    if (r === "money" || r.startsWith("money/")) return "money";
    if (r === "plan") return "plan";
    if (r.startsWith("plan/")) return "plan-detail";
    return "dashboard";
  }

  // After "Connect Google", the sheet function sends the browser back to #/money/<outcome>.
  const OUTCOMES = {
    "google-connected": "Google connected. Now choose the sheet and read it. 🎉",
    "google-cancelled": "Google sign-in was cancelled. Nothing changed.",
    "google-refused": "Only the treasurer can connect Google.",
    "google-no-sheets": "Google didn't give permission to read spreadsheets. Try again and tick the Sheets box.",
    "google-failed": "Google sign-in didn't finish. Please try again.",
  };
  function takeOutcome() {
    const m = /^#\/money\/([a-z-]+)$/.exec(location.hash);
    if (!m) return null;
    history.replaceState(null, "", location.pathname + location.search + "#/money");
    return OUTCOMES[m[1]] || null;
  }

  function render() {
    app.replaceChildren();
    if (!state.session) { app.append(signInView()); return; }
    if (!state.role) { app.append(notListedView()); return; }
    if (state.role === "board_viewer") { app.append(boardView()); return; }
    const route = currentRoute();
    app.append(route === "settings" ? settingsView() : route === "money" ? moneyView()
      : route === "plan" ? planView() : route === "plan-detail" ? planDetailView() : dashboardView());
  }

  async function boot() {
    app.replaceChildren(h("div", { class: "signin" }, h("div", { class: "floaty", style: "font-size:2.5rem", "aria-label": "Loading" }, "✈️")));
    Object.assign(state, { session: null, role: null, settings: {}, history: [], people: {}, agent: null, money: emptyMoney(), plans: [], planDetail: null });
    const outcome = takeOutcome();
    try {
      await load();
      render();
      if (outcome) { toast(outcome); if (outcome.startsWith("Google connected")) confetti(); }
    } catch (e) {
      app.replaceChildren(signInView(friendlyError(e)));
    }
  }

  window.addEventListener("hashchange", () => { state.planDetail = null; render(); });
  if (live) live.sb.auth.onAuthStateChange((event) => { if (event === "SIGNED_OUT") boot(); });
  boot();
})();
