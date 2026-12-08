# Pending tasks

## Recorded at development closure, 07 December 2026

These blockers were already identified. They were not investigated again.

- Checkout browser testing is blocked. Email OTP is required. `EXPOSE_DEV_OTP` stays false. Do not send OTP.
- The app database user cannot create a database, so an isolated backup restore is blocked.
- Staff measurement of the 154-product workbook is still pending. Do not import it.
- `DELHIVERY_STAGING_API_TOKEN` has not been issued. Do not use the live token.
- Production volumetric divisors are 5000. Billing slabs and the price difference between the dashboard and the rate API are not confirmed.
- Isolated MariaDB regression passed on 08 December 2026. A separate MySQL 8 run on port 3308 is not required by the current tests. The port 3308 server is still absent.
- Inventory V2, BUSY-BTC, Warehouse Transfer, and RN-06 stay on hold.
- Production deployment is not approved. Local HEAD is not the live release.

Priorities below match the recorded status. Do not raise a held item above Delhivery.

## Next

1. Staff measure the 154 active products and 2 variant rows in `C:\Users\nainc\Desktop\Golden_Creation_154_Products_Measurements.xlsx`. Do not invent values and do not import the file.
2. Wait for a Delhivery Express staging API token, staging client name, registered staging pickup location name, booking and AWB procedure, production Surface divisor, production Express divisor, and sample COD remittance and shipping invoice files. Do not regenerate the live token.

## Delhivery, after a staging token and a separate approval

- Direct staging connectivity.
- Staging shipment booking and AWB allocation.
- Provider shipping labels.
- Pickup request.
- Shipment tracking.
- NDR submission.
- RTO and reverse shipment booking. The documented NDR API has no RTO action.
- COD reconciliation against a real provider file.
- Statewise expenses from real quotes.
- Store production Surface and Express volumetric divisors only after the owner confirms the values.

Production deployment of this integration is NO-GO.

## Holds

| Item | Status |
| --- | --- |
| RN-05 Inventory V2 | HOLD. Not approved for implementation. |
| BUSY-BTC | HOLD. No accounting integration. |
| Warehouse Transfer | HOLD. |
| RN-06 showroom full-cash extra 3 percent | OWNER APPROVED BUSINESS RULE — IMPLEMENTATION PENDING. Applies only to a 100 percent in-person cash sale. Calculation and accounting need another approval. |
| Delhivery One MCP | HOLD. Optional. Not a staging credential. |
| Excel import of the 154 measurements | Not approved. |
| Supplier, purchase-register, and sales-register spreadsheet imports | Not approved. See `docs/excel-import-pending.md`. |

## Other registered gaps

- Android application source is not in this repository. Play Integrity and mobile API settings exist on the backend. No app build or store release can be made from this folder.
- WhatsApp remains the existing staff link helper. No WhatsApp campaign sender was added. Do not send WhatsApp, email, or SMS as part of Delhivery work.
- Gallery header checks do not fully decode compressed image data. Duplicate image bytes are not rejected when the URL differs.
- A release candidate still needs the owner to ask for a fresh full regression, GitHub CI, and an explicit production approval.

Do not start Inventory V2, BUSY-BTC, Warehouse Transfer, RN-06 implementation, the Android app, or a WhatsApp sender while Delhivery staging and the measurement import are unfinished.
