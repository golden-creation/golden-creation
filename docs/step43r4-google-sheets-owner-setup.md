# STEP 43-R4 Google Sheets owner setup

This guide prepares a production-ready, gated Google Sheets connection. Do not create credentials in this release candidate, do not share a live spreadsheet with this candidate, and do not turn live synchronization or scheduling on.

The backend remains authoritative. Google Sheets is a controlled staff-input and reporting surface. Direct uncontrolled stock edits are not allowed.

## 1. Google Cloud project

1. Sign in to Google Cloud Console with the owner Google account.
2. Create a dedicated project, for example `golden-creation-inventory-sheets`.
3. Confirm billing is attached only if the owner wants later live use. This candidate does not call Google APIs.
4. Enable **Google Sheets API** for that project.
5. Do not enable unused APIs.

## 2. Service account

1. Open **IAM & Admin → Service Accounts**.
2. Create a service account named for inventory Sheets access, for example `gc-inventory-sheets`.
3. Do not grant broad project Owner or Editor roles.
4. Create a JSON key only when the owner is ready to configure the production server. Store the JSON outside the repository.
5. Record the service account email, which looks like `gc-inventory-sheets@PROJECT_ID.iam.gserviceaccount.com`.

Never commit the JSON key, never paste it into chat, and never place it in frontend code.

## 3. Spreadsheet

1. Create one Google Spreadsheet for inventory operations.
2. Create exactly these worksheets, in this order:
   1. Item Master
   2. BUSY Book Stock
   3. Shop Physical Stock
   4. Warehouse Physical Stock
   5. BTC Reconciliation
   6. Purchase Register
   7. Sales Register
   8. Stock Transfers
   9. Inventory Summary
   10. Sync History
3. Protect calculated and backend-owned columns. Staff may enter counted quantity, UOM, count date, remarks, and adjustment requests on the Shop Physical Stock and Warehouse Physical Stock worksheets only.
4. Share the spreadsheet with the service account email as **Editor** only after protected ranges are in place.
5. Do not share the spreadsheet publicly.

## 4. Secure server configuration

Set these values only on the backend server environment. Do not put them in `saas-panel`, git, or client-side storage.

| Variable | Purpose |
|---|---|
| `GOOGLE_SHEETS_CLIENT_EMAIL` | Service account email |
| `GOOGLE_SHEETS_PRIVATE_KEY` | Service account private key, with real newlines preserved |
| `GOOGLE_SHEETS_SPREADSHEET_ID` | Spreadsheet ID from the Sheets URL |
| `GOOGLE_SHEETS_LIVE` | Must remain unset or `false` until a later owner-approved activation |
| `GOOGLE_SHEETS_SCHEDULER` | Must remain unset or `false` |
| `GOOGLE_SHEETS_NETWORK` | Must remain unset or `false` until a later owner-approved connection verification |

The application validates that the three identity values are present. Missing values keep the adapter gated. Credential values are never returned by admin APIs.

## 5. Operating rules

- Backend stock, website sellable stock, BUSY book stock, and approved physical counts stay backend-owned.
- Staff counted quantity is required. Blank is not treated as zero.
- Row identity is the preserved item code.
- Each accepted row stores a hash. Unchanged rows are not synced twice. A changed hash or version is a conflict.
- Duplicate item codes in one batch are rejected.
- Protected fields such as `busy_stock`, `website_stock`, and `approved_physical` cannot overwrite backend stock.
- Green means verified matching stock. Orange means a verified discrepancy. Red means missing or unresolved information.
- Fake spreadsheet IDs and fake seed controls are isolated-test only.

## 6. Activation

Live synchronization and scheduling stay OFF. A later activation needs owner approval, verified credentials on the server, a shared protected spreadsheet, and a separate release. This candidate uses isolated fake-transport tests only and does not call Google.
