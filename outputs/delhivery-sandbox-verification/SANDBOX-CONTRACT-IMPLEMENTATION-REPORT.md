# Delhivery sandbox contract implementation

Date: 30 December 2026  
Production SHA unchanged: `104cec4759fb737bccb5b114bdd2aca7d9878cde`  
Staging IDs were used only as sanitized test evidence. They were not copied into production configuration.

No production gate activation, provider mutation, migration, or deployment. Order 108 remains on HOLD. Order 106 remains blocked. Notifications, measurements, checkout shipping, and Android remain on HOLD. The reviewed source, tests, and changelog are committed and pushed for GitHub CI.

## Genuine mismatches corrected

| Module | Previous behavior | Staging evidence | Correction |
| --- | --- | --- | --- |
| Pickup duplicate | Any `pickup_id` was classified as a newly created pickup | Duplicate body includes `pickup_id`, `pr_exist: true`, `success: false`, error 669 | Duplicate is `PICKUP_DUPLICATE`, not a new pickup |
| Pickup later date | Later-date while unresolved stayed unverified | Same facility/date different time rejected; next-date pickup succeeded | Later-date rule marked verified; automatic pickup stays OFF |
| Cancellation | Success body ignored; always unconfirmed | `{status:true, remark:"Shipment has been cancelled.", waybill}` | Acknowledgement recorded; `cancelled` stays false |
| Cancellation tracking | Risk of treating cancel text as terminal | Tracking remained Manifested / UD / DTUP-210 | Manifested is not classified as cancelled |
| NDR | `request_id` treated as acknowledged with no final-status classifier | Submission returns UPL; final result `Failure` / `Zero waybills affected` | Submission is not final success; UPL status reconciliation added |
| Reverse booking | No reverse create classifier | `success:true`, payment Pickup, AWB present, `pickups_count:1`, `serviceable:false` | Creation/AWB acknowledged; physical receipt, refund, and stock stay false |
| Reverse tracking | PP + raw status other than pending/manifested mapped to picked up | PP Open / Yet to Pickup / Scheduled | Those statuses stay booked / awaiting pickup |
| Forward booking | Booked on success + AWB, but serviceability was not separated | Package Success with `serviceable:false`, `sort_code:null` | Creation acknowledgement is separate from serviceability; no retry of an existing AWB |

PIN/checkout serviceability guards were not bypassed.

## Tests

Focused Delhivery suites: 141 tests, 135 pass, 0 fail, 6 skipped before isolated databases were started. After isolated MariaDB 10.11.14 on 127.0.0.1:3312 and MySQL 8.0.46 on 127.0.0.1:3308 were started, pickup claim-scope tests 11/11 PASS, including all 6 previously skipped isolated tests.  
Booking adapter and operational closure: 48/48 PASS. Storefront tests 54/54 PASS. Admin helper tests 132/132 PASS. Storefront and admin production builds PASS.

New fixtures: `backend/test/delhivery-sandbox-contract.test.js`.

## Activation readiness

| Module | Activate production execution? | Status |
| --- | --- | --- |
| Pickup | No | Duplicate contract fixed. Later-date verified. Execution OFF. Automatic pickup OFF. Claim-scope migration unapplied. Order 108 HOLD. |
| Cancellation | No | Acknowledgement contract implemented. Terminal tracking after cancel remains Manifested/UD. Execution OFF. No refund/stock restore. |
| NDR reattempt / reschedule | No | Submission and final-failure reconciliation implemented. Eligible NDR success unverified. Execution OFF. |
| Reverse shipment | No | Booking, AWB, and automatic pickup scheduling verified. Physical receipt unverified. Execution OFF. No refund/inventory restore. |
| Tracking | Already live for read/sync | Reverse pre-pickup statuses no longer map to picked up. Production tracking scheduler unchanged. |
| Forward booking | Existing live booking path unchanged | `serviceable:false` does not erase a created AWB. Checkout PIN guards remain. |
| Finance / notifications / checkout shipping / Android | No | Remain OFF / HOLD |

## Holds

- Order 108 / pickup request 1 remain on HOLD
- Order 106 remains blocked
- Eight inventory gates unchanged
- Pickup uniqueness migration remains unapplied
