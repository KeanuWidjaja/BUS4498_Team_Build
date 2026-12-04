# Test fixtures (ALL MADE-UP)

Everything here is **made-up test data** for building and testing BudgetPilot. None of it is the club's real money or real people. Every person's name ends in "Test".

## TEST-money-mastersheet.csv

A made-up copy of the Money Mastersheet with the same layout as the real one:

| Columns | What they hold |
|---|---|
| A–C (Table 1) | Event · Income · Budget Requests (planned amount, with the actual in brackets once known, for example `900 (Actual: $962.15)`) |
| E–H (Table 2) | Event · Reimbursements/Refunds (a negative amount is a refund) · Date · Person (role and name) |
| J–K | Wallet and Venmo balances (row 2) |

It deliberately includes the messy cases the agent must handle: a request with no actual yet (`660`), a request not decided (`TBD`), an actual written without a dollar sign (`75 (Actual: 75)`), blank income, a refund (negative amount), and an event with more than one reimbursement.

### Put it in Google Drive

1. In Google Drive, choose **New → Google Sheets → Blank spreadsheet** and name it **TEST – Money Mastersheet**.
2. **File → Import → Upload**, choose this CSV, and pick **Replace current sheet**.
3. Optional: turn A–C and E–H into tables (**Format → Convert to table**) so it looks like the real sheet.

BudgetPilot connects to this test copy while we build. The real sheet is connected only at the end, after the instructor's OK.
