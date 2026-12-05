// BudgetPilot · `sheet` Edge Function (Group 2: connect Google, read the Money Mastersheet)
//
// GET  /sheet             → readiness (booleans only, no sheet data, no AI).
// GET  /sheet/callback    → Google sends the treasurer back here after "Connect Google".
// POST /sheet {action}    → "connect_url" | "read" | "disconnect" (treasurer only).
//      {action:"read", dry_run:true, values:[[...]]} parses made-up cells without Google or
//      sign-in and saves nothing (test mode, permission-rules.md rule 10).
//
// Google access is read-only (scope spreadsheets.readonly). The refresh token lives in
// Supabase Vault and never leaves the server. Sheet text is data: it is parsed by code in
// mastersheet.ts, never sent to an AI model in this group, and never followed as instructions.
// Deployed with JWT verification off (Google's redirect carries no Supabase token); every
// other route checks the treasurer's sign-in itself.
import { createClient } from "npm:@supabase/supabase-js@2.117.2";
import { parseMastersheet } from "./mastersheet.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const STATUSES = ["read", "paused", "not_ready", "refused"];
const SCOPE = "https://www.googleapis.com/auth/spreadsheets.readonly";
const STATE_MINUTES = 10;
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const REDIRECT_URI = `${SUPABASE_URL}/functions/v1/sheet/callback`;
const CLIENT_ID = Deno.env.get("GOOGLE_CLIENT_ID") ?? "";
const CLIENT_SECRET = Deno.env.get("GOOGLE_CLIENT_SECRET") ?? "";
// Where the website may live: local preview and the GitHub Pages address (Group 8). More can be
// added with the SITE_ORIGINS setting (comma-separated origins).
const ALLOWED_ORIGINS = new Set([
  "http://localhost:5500",
  "http://127.0.0.1:5500",
  "https://keanuwidjaja.github.io",
  ...(Deno.env.get("SITE_ORIGINS") ?? "").split(",").map((s) => s.trim()).filter(Boolean),
]);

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

const db = createClient(SUPABASE_URL, secretKey(), { auth: { persistSession: false } });

async function caller(req: Request): Promise<{ id: string; role: string | null } | null> {
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await db.auth.getUser(token);
  if (error || !data?.user) return null;
  const { data: person } = await db.from("people").select("role").eq("user_id", data.user.id).maybeSingle();
  return { id: data.user.id, role: person?.role ?? null };
}

async function connection() {
  const { data, error } = await db.from("sheet_connection").select("*").eq("id", 1).single();
  if (error) throw new Error(`Could not read the sheet connection: ${error.message}`);
  return data;
}

async function isPaused(): Promise<boolean> {
  const { data } = await db.from("settings").select("value").eq("key", "paused").maybeSingle();
  return data?.value === true;
}

function randomState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// The grid as Google returns it, with trailing empty cells and rows removed, so the
// fingerprint changes only when what the sheet shows changes.
function normalize(values: unknown[][]): string[][] {
  const rows = values.map((row) => {
    const r = (Array.isArray(row) ? row : []).map((v) => (v === null || v === undefined ? "" : String(v).trim()));
    while (r.length && r[r.length - 1] === "") r.pop();
    return r;
  });
  while (rows.length && rows[rows.length - 1].length === 0) rows.pop();
  return rows;
}

async function googleAccessToken(): Promise<string> {
  const { data: refresh, error } = await db.rpc("google_token_get");
  if (error) throw new Error(`Could not read the Google token: ${error.message}`);
  if (!refresh) throw new UserError("Google isn't connected yet. Click “Connect Google” first.");
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: CLIENT_ID, client_secret: CLIENT_SECRET, refresh_token: refresh, grant_type: "refresh_token" }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    if (body.error === "invalid_grant") {
      await db.from("sheet_connection").update({ google_connected: false }).eq("id", 1);
      throw new UserError("Google signed BudgetPilot out (the permission expired or was removed). Click “Connect Google” again.");
    }
    throw new Error(`Google refused the token request (${res.status}).`);
  }
  return body.access_token;
}

class UserError extends Error {}

async function readFromGoogle(spreadsheetId: string, tab: string | null): Promise<unknown[][]> {
  const access = await googleAccessToken();
  const range = tab ? `'${tab.replace(/'/g, "''")}'!A1:Z500` : "A1:Z500";
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(spreadsheetId)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`;
  const res = await fetch(url, { headers: { Authorization: `Bearer ${access}` } });
  if (res.status === 404 || res.status === 403) {
    throw new UserError("BudgetPilot can't open that sheet. Check the link, and that the Google account you connected can view it.");
  }
  if (res.status === 400) throw new UserError(tab ? `There's no tab called “${tab}” in that sheet.` : "Google couldn't read that sheet.");
  if (!res.ok) throw new Error(`Google Sheets answered ${res.status}.`);
  const body = await res.json();
  return Array.isArray(body.values) ? body.values : [];
}

// ---------------- routes ----------------

async function readiness() {
  const c = await connection();
  const googleConfigured = Boolean(CLIENT_ID && CLIENT_SECRET);
  const paused = await isPaused();
  const ready = googleConfigured && c.google_connected && Boolean(c.spreadsheet_id);
  return reply({
    ok: true, ready, paused,
    google_configured: googleConfigured, google_connected: c.google_connected, sheet_chosen: Boolean(c.spreadsheet_id),
    message: !googleConfigured
      ? "Google sign-in isn't set up yet: add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Supabase Edge Function secrets."
      : !c.google_connected ? "Ready to connect Google."
      : !c.spreadsheet_id ? "Google is connected. Choose the sheet to read."
      : "Ready to read the Money Mastersheet.",
    statuses: STATUSES,
  });
}

async function callback(url: URL): Promise<Response> {
  const text = (msg: string, status = 400) => new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  const state = url.searchParams.get("state") ?? "";
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(state)) return text("This sign-in link isn't valid. Go back to BudgetPilot and click Connect Google again.");
  const { data: row } = await db.from("oauth_states").select("*").eq("state", state).maybeSingle();
  if (!row || row.used_at || Date.now() - new Date(row.created_at).getTime() > STATE_MINUTES * 60_000) {
    return text("This sign-in link has expired or was already used. Go back to BudgetPilot and click Connect Google again.");
  }
  await db.from("oauth_states").update({ used_at: new Date().toISOString() }).eq("state", state);
  const back = (outcome: string) => Response.redirect(`${row.return_to}#/money/${outcome}`, 302);

  const { data: person } = await db.from("people").select("role").eq("user_id", row.user_id).maybeSingle();
  if (person?.role !== "treasurer") return back("google-refused");
  if (url.searchParams.get("error")) return back("google-cancelled");
  const code = url.searchParams.get("code");
  if (!code) return back("google-failed");

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uri: REDIRECT_URI, grant_type: "authorization_code" }),
  });
  const body = await res.json().catch(() => ({}));
  const granted = String(body.scope ?? "").split(" ");
  if (!res.ok || !body.refresh_token) return back("google-failed");
  if (!granted.includes(SCOPE)) return back("google-no-sheets");

  const { error } = await db.rpc("google_token_save", { p_token: body.refresh_token });
  if (error) return back("google-failed");
  await db.from("sheet_connection").update({
    google_connected: true, connected_by: row.user_id, connected_at: new Date().toISOString(),
  }).eq("id", 1);
  return back("google-connected");
}

async function connectUrl(userId: string, returnTo: unknown) {
  if (!CLIENT_ID || !CLIENT_SECRET) {
    return reply({ ok: false, status: "not_ready", reasons: ["Google sign-in isn't set up yet (GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET)."] }, 503);
  }
  let target: URL;
  try { target = new URL(String(returnTo)); } catch { return reply({ ok: false, status: "refused", reasons: ["return_to must be the website address."] }, 400); }
  if (!ALLOWED_ORIGINS.has(target.origin)) {
    return reply({ ok: false, status: "refused", reasons: [`${target.origin} isn't an allowed BudgetPilot address.`] }, 400);
  }
  const state = randomState();
  const { error } = await db.from("oauth_states").insert({ state, user_id: userId, return_to: target.origin + target.pathname });
  if (error) throw new Error(`Could not start the Google sign-in: ${error.message}`);
  const auth = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  auth.search = new URLSearchParams({
    client_id: CLIENT_ID, redirect_uri: REDIRECT_URI, response_type: "code", scope: SCOPE,
    access_type: "offline", prompt: "consent", include_granted_scopes: "false", state,
  }).toString();
  return reply({ ok: true, status: "connect", url: auth.toString() });
}

async function disconnect() {
  const { data: refresh } = await db.rpc("google_token_get");
  if (refresh) {
    await fetch("https://oauth2.googleapis.com/revoke", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: refresh }),
    }).catch(() => null);
  }
  const { error } = await db.rpc("google_token_save", { p_token: "" });
  if (error) throw new Error(`Could not remove the Google token: ${error.message}`);
  await db.from("sheet_connection").update({ google_connected: false }).eq("id", 1);
  return reply({ ok: true, status: "disconnected" });
}

async function read(userId: string, dryRun: boolean, started: number) {
  const checked: string[] = [];
  if (!dryRun && await isPaused()) {
    return reply({ ok: true, status: "paused", reasons: ["BudgetPilot is paused, so it isn't reading the sheet or saving records."], dry_run: false, ms: Date.now() - started, usage: null });
  }
  const c = await connection();
  if (!c.spreadsheet_id) throw new UserError("Choose the sheet first: paste its link and tab name.");
  if (!c.google_connected) throw new UserError("Google isn't connected yet. Click “Connect Google” first.");
  checked.push(`sheet = ${c.spreadsheet_id}`, `tab = ${c.tab_name ?? "(first tab)"}`);

  const values = normalize(await readFromGoogle(c.spreadsheet_id, c.tab_name));
  const sheet = parseMastersheet(values);
  const fingerprint = await sha256(JSON.stringify(values));

  const { data: last } = await db.from("sheet_reads").select("fingerprint, first_seen_at, spreadsheet_id")
    .order("id", { ascending: false }).limit(1).maybeSingle();
  const sameAsLast = last && last.fingerprint === fingerprint && last.spreadsheet_id === c.spreadsheet_id;
  const firstSeen = sameAsLast ? last.first_seen_at : new Date().toISOString();
  checked.push(`values ${sameAsLast ? "unchanged since" : "changed; first seen"} ${firstSeen}`);

  const row = {
    read_by: userId, spreadsheet_id: c.spreadsheet_id, tab_name: c.tab_name, fingerprint, first_seen_at: firstSeen,
    ...sheet.funds, events: sheet.events, reimbursements: sheet.reimbursements, problems: sheet.problems,
  };
  if (dryRun) {
    return reply({ ok: true, status: "read", saved: false, read: { ...row, id: null, read_at: new Date().toISOString() }, columns_found: sheet.columns_found, checked, dry_run: true, ms: Date.now() - started, usage: null });
  }
  const { data: saved, error } = await db.from("sheet_reads").insert(row).select().single();
  if (error) throw new Error(`Could not save the read: ${error.message}`);
  return reply({ ok: true, status: "read", saved: true, read: saved, columns_found: sheet.columns_found, checked, dry_run: false, ms: Date.now() - started, usage: null });
}

Deno.serve(async (req) => {
  const started = Date.now();
  const ms = () => Date.now() - started;
  const url = new URL(req.url);
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });

  try {
    if (req.method === "GET" && url.pathname.endsWith("/callback")) return await callback(url);
    if (req.method === "GET") return await readiness();
    if (req.method !== "POST") return reply({ ok: false, status: "refused", reasons: ["Use GET or POST."], ms: ms(), usage: null }, 405);

    let body: Record<string, unknown> = {};
    try { body = await req.json(); } catch {
      return reply({ ok: false, status: "refused", reasons: ["The request body must be JSON."], ms: ms(), usage: null }, 400);
    }
    const dryRun = body.dry_run === true;
    const action = String(body.action ?? "");

    // Test mode with made-up cells: no Google, no sign-in, nothing saved.
    if (action === "read" && dryRun && Array.isArray(body.values)) {
      const values = normalize((body.values as unknown[]).slice(0, 500) as unknown[][]);
      const sheet = parseMastersheet(values);
      return reply({ ok: true, status: "read", saved: false, sheet, fingerprint: await sha256(JSON.stringify(values)), dry_run: true, ms: ms(), usage: null });
    }
    if ("values" in body) {
      return reply({ ok: false, status: "refused", reasons: ["Cell values can only be sent in test mode (dry_run)."], ms: ms(), usage: null }, 400);
    }

    const who = await caller(req);
    if (who?.role !== "treasurer") {
      return reply({ ok: false, status: "refused", reasons: ["Only the signed-in treasurer can use the Money Mastersheet."], dry_run: dryRun, ms: ms(), usage: null }, 401);
    }
    if (action === "connect_url") return await connectUrl(who.id, body.return_to);
    if (action === "disconnect") return await disconnect();
    if (action === "read") return await read(who.id, dryRun, started);
    return reply({ ok: false, status: "refused", reasons: ['Unknown action. Use "connect_url", "read" or "disconnect".'], ms: ms(), usage: null }, 400);
  } catch (err) {
    if (err instanceof UserError) {
      return reply({ ok: false, status: "not_ready", reasons: [err.message], ms: ms(), usage: null }, 409);
    }
    return reply({ ok: false, status: "refused", reasons: [`Something went wrong: ${(err as Error).message}`], ms: ms(), usage: null }, 500);
  }
});
