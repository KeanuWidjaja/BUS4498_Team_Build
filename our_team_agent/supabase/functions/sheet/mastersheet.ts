// BudgetPilot · read_mastersheet parser (Group 2)
//
// Turns the Money Mastersheet grid (rows of cell text, as Google Sheets returns them) into
// funds, past events and reimbursements. All money is whole cents (integers) and all math
// happens here in code, never in an AI model (hosting-rules.md). Cell text is data only:
// it is copied, trimmed and length-limited, never followed as an instruction.
//
// Layout (Q9, 2026-12-04): Table1 = Event · Income · Budget Requests, where a budget cell
// looks like "900 (Actual: $962.15)"; Table2 = Event · Reimbursements/Refunds · Date · Person;
// Wallet and Venmo balances sit under their headers. Columns are found by header text, so
// moving a table sideways still works. Anything the parser cannot read is listed in
// `problems` and left empty: it is never guessed.
//
// No imports: this file runs in the Supabase Edge Function (Deno) and in the Node test.

export type Problem = { cell: string; value: string; why: string };

export type EventRow = {
  row: number;
  event: string;
  income_cents: number | null;
  income_blank: boolean;
  planned_cents: number | null;
  actual_cents: number | null;
  budget_text: string;
};

export type ReimbursementRow = {
  row: number;
  event: string;
  amount_cents: number | null;
  date: string | null;
  date_text: string;
  person: string;
};

export type Mastersheet = {
  funds: { wallet_cents: number | null; venmo_cents: number | null; total_cents: number | null };
  events: EventRow[];
  reimbursements: ReimbursementRow[];
  problems: Problem[];
  columns_found: Record<string, string | null>;
};

const MAX_ROWS = 500;
const MAX_TEXT = 120;

export function colLetter(i: number): string {
  let s = "";
  let n = i + 1;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function clean(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  // Drop control characters and squeeze spaces; keep the text otherwise as written.
  return s.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, MAX_TEXT);
}

// "$1,240" → 124000 · "-$20.00" → -2000 · "($20.00)" → -2000 · "742.10" → 74210.
// Returns null for anything else ("TBD", "12.345", "1,2,3", "about 50").
export function parseMoney(text: string): number | null {
  let s = text.replace(/\s+/g, "");
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); }
  if (s.startsWith("$")) s = s.slice(1);
  if (s.startsWith("-")) { negative = !negative; s = s.slice(1); }
  const m = /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?$/.exec(s);
  if (!m) return null;
  const whole = Number(m[1].replace(/,/g, ""));
  const frac = Number((m[2] ?? "").padEnd(2, "0"));
  if (!Number.isSafeInteger(whole) || whole > 100_000_000) return null;
  const cents = whole * 100 + frac;
  return negative ? -cents : cents;
}

// "900 (Actual: $962.15)" → planned 90000, actual 96215 · "660" → planned 66000, no actual yet.
export function parseBudget(text: string): { planned: number | null; actual: number | null; ok: boolean } {
  const t = text.trim();
  if (!t) return { planned: null, actual: null, ok: true };
  const m = /^(.*?)\s*\(\s*actual\s*:?\s*(.*?)\s*\)\s*$/i.exec(t);
  if (m) {
    const planned = parseMoney(m[1]);
    const actual = parseMoney(m[2]);
    return { planned, actual, ok: planned !== null && actual !== null };
  }
  const planned = parseMoney(t);
  return { planned, actual: null, ok: planned !== null };
}

// "3/2/2027" → "2027-03-02". Returns null if it is not a real M/D/YYYY date.
export function parseDate(text: string): string | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const [mo, d, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function parseMastersheet(grid: unknown[][]): Mastersheet {
  const rows = (Array.isArray(grid) ? grid : []).slice(0, MAX_ROWS);
  const cell = (r: number, c: number) => clean(Array.isArray(rows[r]) ? rows[r][c] : "");
  const ref = (r: number, c: number) => `${colLetter(c)}${r + 1}`;
  const problems: Problem[] = [];

  // Find columns by their header text in row 1.
  const header = (Array.isArray(rows[0]) ? rows[0] : []).map((v) => clean(v).toLowerCase());
  const find = (test: (h: string) => boolean, from = 0) => {
    for (let c = from; c < header.length; c++) if (test(header[c])) return c;
    return -1;
  };
  const income = find((x) => x === "income");
  const budget = find((x) => x.startsWith("budget request"));
  const reimb = find((x) => x.includes("reimburse"));
  const date = reimb >= 0 ? find((x) => x === "date", reimb) : -1;
  const person = reimb >= 0 ? find((x) => x === "person", reimb) : -1;
  const wallet = find((x) => x === "wallet");
  const venmo = find((x) => x === "venmo");
  const ev1 = income > 0 && header[income - 1] === "event" ? income - 1 : -1;
  const ev2 = reimb > 0 && header[reimb - 1] === "event" ? reimb - 1 : -1;

  const cols: Record<string, number> = {
    "Event (events table)": ev1, Income: income, "Budget Requests": budget,
    "Event (reimbursements table)": ev2, "Reimbursements/Refunds": reimb, Date: date, Person: person,
    Wallet: wallet, Venmo: venmo,
  };
  const columns_found: Record<string, string | null> = {};
  for (const [name, c] of Object.entries(cols)) {
    columns_found[name] = c >= 0 ? colLetter(c) : null;
    if (c < 0) problems.push({ cell: "row 1", value: "", why: `Couldn't find the "${name}" column header.` });
  }

  // Funds: the first filled cell under each header.
  const balance = (c: number, label: string): number | null => {
    if (c < 0) return null;
    for (let r = 1; r < rows.length; r++) {
      const t = cell(r, c);
      if (!t) continue;
      const v = parseMoney(t);
      if (v === null) problems.push({ cell: ref(r, c), value: t, why: `The ${label} balance isn't a dollar amount.` });
      return v;
    }
    problems.push({ cell: ref(1, c), value: "", why: `The ${label} balance is empty.` });
    return null;
  };
  const wallet_cents = balance(wallet, "Wallet");
  const venmo_cents = balance(venmo, "Venmo");
  const total_cents = wallet_cents !== null && venmo_cents !== null ? wallet_cents + venmo_cents : null;

  // Events table.
  const events: EventRow[] = [];
  if (ev1 >= 0 && income >= 0) {
    for (let r = 1; r < rows.length; r++) {
      const name = cell(r, ev1), inc = cell(r, income), bud = budget >= 0 ? cell(r, budget) : "";
      if (!name && !inc && !bud) continue;
      if (!name) {
        problems.push({ cell: ref(r, ev1), value: "", why: "This row has amounts but no event name." });
        continue;
      }
      let income_cents: number | null = 0;
      const income_blank = inc === "";
      if (!income_blank) {
        income_cents = parseMoney(inc);
        if (income_cents === null) problems.push({ cell: ref(r, income), value: inc, why: "Income isn't a dollar amount." });
      }
      const b = parseBudget(bud);
      if (!b.ok) problems.push({ cell: ref(r, budget), value: bud, why: 'Budget request isn\'t a dollar amount or "planned (Actual: spent)".' });
      events.push({ row: r + 1, event: name, income_cents, income_blank, planned_cents: b.planned, actual_cents: b.actual, budget_text: bud });
    }
  }

  // Reimbursements table.
  const reimbursements: ReimbursementRow[] = [];
  if (ev2 >= 0 && reimb >= 0) {
    for (let r = 1; r < rows.length; r++) {
      const name = cell(r, ev2), amt = cell(r, reimb);
      const dt = date >= 0 ? cell(r, date) : "", who = person >= 0 ? cell(r, person) : "";
      if (!name && !amt && !dt && !who) continue;
      const amount_cents = parseMoney(amt);
      if (amount_cents === null) problems.push({ cell: ref(r, reimb), value: amt, why: "Reimbursement isn't a dollar amount." });
      if (!name) problems.push({ cell: ref(r, ev2), value: "", why: "This reimbursement has no event name." });
      const iso = dt ? parseDate(dt) : null;
      if (dt && iso === null) problems.push({ cell: ref(r, date), value: dt, why: "Date isn't a real date in month/day/year form." });
      reimbursements.push({ row: r + 1, event: name, amount_cents, date: iso, date_text: dt, person: who });
    }
  }

  return { funds: { wallet_cents, venmo_cents, total_cents }, events, reimbursements, problems, columns_found };
}
