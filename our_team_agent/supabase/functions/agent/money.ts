// BudgetPilot · money parsing for the agent function. Same rules as sheet/mastersheet.ts
// (kept as a copy because each Edge Function is deployed on its own). Whole cents only.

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

export function fmtCents(cents: number | null): string {
  if (cents === null) return "not provided";
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${sign}$${dollars}.${String(abs % 100).padStart(2, "0")}`;
}
