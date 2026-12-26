# STEP 43-R5-E Secure Google Sheets inventory integration

This candidate implements the server-side Google Sheets adapter, owner-only connection verification, idempotent worksheet initialization, and preview synchronization. Live execution and scheduling stay OFF. This local phase uses mocked Google API responses and does not call Google.

The backend remains authoritative. Staff counted quantities enter controlled staging and verification. They do not directly change operational stock.

## Required server environment

Set these values only on the backend. Never place them in `saas-panel`, git, chat, or API responses.

| Variable | Purpose |
|---|---|
| `GOOGLE_SHEETS_CLIENT_EMAIL` | Service account email |
| `GOOGLE_SHEETS_PRIVATE_KEY` | Service account private key, with real newlines preserved |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | Spreadsheet ID from the Sheets URL |
| `GOOGLE_SHEETS_LIVE` | Must remain unset or `false` |
| `GOOGLE_SHEETS_SCHEDULER` | Must remain unset or `false` |
| `GOOGLE_SHEETS_NETWORK` | Must remain unset or `false` until a later owner-approved connection verification |

## Owner VPS configuration

1. Keep the downloaded JSON key outside the repository.
2. On the VPS, edit only the backend environment file used by the Node process.
3. Set `GOOGLE_SHEETS_CLIENT_EMAIL` to the service account email.
4. Set `GOOGLE_SHEETS_PRIVATE_KEY` from the JSON `private_key` field. Preserve newline characters. Do not wrap the value in source control.
5. Set `GOOGLE_SHEETS_SPREADSHEET_ID` from the spreadsheet URL.
6. Leave `GOOGLE_SHEETS_LIVE`, `GOOGLE_SHEETS_SCHEDULER`, and `GOOGLE_SHEETS_NETWORK` unset or `false`.
7. Restart the backend only after a later approved deployment. Do not print the key, do not copy it into chat, and do not commit the JSON file.

## Controlled real connection verification

After a later approved deployment and credential configuration:

1. Sign in as Super Admin.
2. Open Inventory → Google Sheets.
3. Confirm connection status shows configuration present and credentials exposed: no.
4. Enable `GOOGLE_SHEETS_NETWORK=true` only for the verification window, with live execution and scheduling still false.
5. Click **Test Connection**.
6. Confirm the spreadsheet title and worksheet count return, with no credential values.
7. Set `GOOGLE_SHEETS_NETWORK` back to `false` unless a later release authorizes continued reads.
8. Keep BUSY confirmation, register posting, BTC posting, website stock synchronization, live Sheets writes, and scheduling OFF.

## Schema

This candidate reuses historical production tables and the existing isolated `inventory_sheet_*` tables. It does not create a second inventory ledger. Historical production schemas do not currently include `inventory_sheet_configs`, `inventory_sheet_sync_history`, `inventory_sheet_row_versions`, or `inventory_sheet_count_staging`. Preview persistence and staff-count staging stay disabled on that historical schema until a separately approved migration. No production DDL is included here.
