# Delhivery courier finance and COD settlement operational completion

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Base / production SHA: `4bd472702ea6605d79c462a30c214794f68d38a9`

No production deploy, migration, finance posting, wallet transaction, or settlement write was performed. Finance persist stays OFF. Provider format verification stays OFF. Accounts posting stays OFF. Automatic settlement import stays OFF. Pickup runtime stays OFF. NDR runtime stays OFF. Notifications stay OFF. Live checkout shipping stays OFF. Cancellation runtime, reverse pickup runtime, return stock-restoration runtime, return refund runtime, and all eight inventory gates stay as currently active on production. Orders 106 and 108 and return request 8 were not modified. PR #8 was not merged.

## Completed or verified

1. Actual courier expenses remain shipment-wise and AWB-wise. Verified actuals require an invoice reference. Estimated amounts are never recorded as actual expenses.
2. Forward, reverse, and RTO charges stay separate on expense rows, invoice preview, dashboard totals, and Excel export.
3. Official Delhivery WalletReport XLSX preview is wired for recharge and deduction reconciliation. Wallet movements are not treated as final courier expense. Persist stays gated.
4. Invoice import preview validates charge identity, GST, and optional CGST/SGST/IGST breakdown, including mismatch and mixed-GST rejection. Duplicate charge lines are rejected.
5. COD collected, receivable, settled, and outstanding amounts are reported separately. Delivery does not mark COD collected. Remittance alone does not mark COD settled.
6. Partial COD keeps the Razorpay advance separate from the courier COD receivable.
7. Settlement matching against bank credit references is preview-only. A settlement is matched only when the UTR, amount, and verified bank credit all agree.
8. Discrepancy sweep reports missing settlements, duplicate settlements, unmatched wallet rows, unmatched invoice charges, missing UTRs, and unmatched bank credits when bank evidence is supplied.
9. Excel/CSV import preview, validation, and duplicate protection remain in place for wallet, settlement, and invoice rows. Official WalletReport upload is `.xlsx` only and preview-only.
10. Admin finance dashboard, filters, reports, and Excel export are available to staff with the reports permission.
11. Finance routes stay behind `requireFinanceAccess`. Finance and expense mutations are audited as Reports and treated as critical.
12. Independent finance persist source, runtime, and kill-switch gates are reported on admin status. Effective persist requires source, runtime, a clear kill-switch, and verified provider formats.

## Genuine provider evidence

| Sample | Status |
|---|---|
| Official WalletReport `WalletReport-17_12_2026-16_40_20.xlsx` | Not present in Downloads or the workspace. Parser and synthetic layout tests remain. Live workbook verification skipped. |
| Official courier invoice workbook | Never obtained. |
| Official COD remittance / settlement file | Never obtained. |
| Bank credit statement with UTR references | Not supplied for this step. |

**Blocker:** `DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED` cannot honestly be set true. Persist, posting, wallet writes, and settlement writes stay closed until official invoice, COD remittance, and a current WalletReport sample are approved.

## Tests

- Focused finance operational completion: 9/9 PASS
- F78 finance reconciliation: PASS, including isolated MariaDB dual-apply when configured
- Logistics/finance completion, accounts, G2 wallet format, G3 wallet upload: PASS
- G2/G3 live official workbook checks: SKIP, workbook absent
- Controller-importing Delhivery, cancellation, reverse, pickup, NDR, returns, and audit tests: 119 PASS, 1 SKIP
- Admin helper tests: 135/135 PASS
- Storefront tests: 27/27 PASS
- Admin lint: 0 errors, 31 existing warnings
- Storefront lint: 0 errors, 1 existing warning
- Storefront and admin production builds: PASS
- Admin bundle contains no loopback API URL
- Full backend MySQL/MariaDB regression is GitHub CI after push

Authenticated admin click-through was not completed because no owner admin session was available locally.

## Remaining activation prerequisites

- Official invoice, COD remittance, and current WalletReport samples
- Separate owner approval to set provider format verification true
- Separate owner approval to enable finance persist runtime
- Separate owner approval to deploy a later CI-approved SHA
- No production finance posting, wallet write, or settlement write in this step
