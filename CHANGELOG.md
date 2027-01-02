# Changelog

2 January 2027. Updated Homepage Management for Our Bestsellers, Writing Essentials, Desk Supplies, and Art & Craft. The fixed five-product selection limit was removed. Admin can add, remove, search, and reorder any number of assigned products. Existing product assignments stay in place and load in the same order. A visible section now needs at least one unique active product. Hidden sections can still be saved with no products.

The four storefront sections remain reusable carousels: 5 cards on desktop, 3 on tablet, and 2 on mobile. Assigned products beyond five are returned by the public homepage API and shown in those carousels. Browse All links, section visibility, and the existing card design were preserved. Production still does not auto-assign products to empty homepage sections. No production assignment, migration, or deploy was performed. Android remains HOLD.

Files: `frontend/src/pages/ConnectedHome.jsx`, `frontend/src/components/HomepageProductCarousel.jsx`, `frontend/src/lib/homepageProductCarousel.js`, `frontend/test/homepage-product-carousel.test.js`, `backend/services/homepage-sections.service.js`, `backend/services/homepage-browse-mapping.service.js`, `backend/test/homepage-sections.test.js`, `backend/test/homepage-bestsellers.test.js`, `backend/test/homepage-sections-isolated.test.js`, `backend/test/step41b8e-admin-integration.test.js`, `saas-panel/src/pages/HomepageManagement.jsx`, `saas-panel/src/lib/homepageBestsellersUi.js`, `saas-panel/src/lib/homepageBestsellersUi.test.js`, `CHANGELOG.md`.

Tests: homepage carousel unit tests 3/3 PASS, homepage backend tests 8/8 PASS, Homepage Management helper tests 4/4 PASS, isolated MariaDB PASS, isolated MySQL PASS, frontend unit tests 42/42 PASS, admin helper tests 148/148 PASS, frontend lint 0 errors with 1 pre-existing Profile warning, admin lint 0 errors with 31 pre-existing warnings, frontend production build PASS, admin production build PASS. Isolated browser checks at 1280px, 834px, and 390px confirmed every one of 12 assigned products per section appeared in the carousels, with 5/3/2 visible cards and unchanged Browse All destinations. Isolated Homepage Management loaded 12 products per section and completed search, add, reorder, and remove. Full local backend suites were not rerun; GitHub CI is required after push.

Prior behavior verified: existing assigned products remained in order, visible sections stayed visible, card pricing and product links stayed in place, and Browse All destinations stayed `/collections/our-bestsellers`, `/writing-essentials?categories=440,71,3`, `/writing-essentials?category=16`, and `/writing-essentials?category=429`.

Remaining risks: live production collections still have the current assigned products until an admin saves a longer list. Production auto-seed remains off. Android remains HOLD.

Deployment status: no production deploy or migration. Android remains HOLD. Verdict: local homepage management and 12-product carousel checks passed; not deployed.

## [Prepare] Authorized pickup reconciliation write path for PU-1798875745887-1

2 January 2027. Prepared the authorized pickup reconciliation write path for failed claim `PU-1798875745887-1` only. Preview now loads the stored pickup request instead of trusting client status or AWB. Production persistence, when later approved, is scoped to request id 2, order 134, AWB `48351010003231`, manifest `GC-MF-20270102T07203` and date 2027-01-04. Absence evidence no longer defaults to historical AWB `48351010003194`. Historical pickup `PU-1797419946890-1` and order 108 remain on HOLD. `DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED` stays false until verified provider evidence and owner approval are available. The claim was not released. Pickup was not submitted. Pickup runtime stayed OFF. Checkout shipping stayed ON. PR #8 remains draft. Android remains HOLD.

Files: `backend/services/delhivery-pickup-reconciliation.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/test/delhivery-pickup-reconciliation-f79.test.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`.

Tests: focused F79 reconciliation tests, pickup safety-closure hold checks, F80/F81 write-gate assertions, and admin UI reconciliation tests. GitHub CI is required after the source commit. Full production deploy suites were not run.

Prior behavior verified: reconciliation write gate remains closed. Request 1 stays on HOLD. Duplicate pickup protection is unchanged. Live checkout shipping remains the standing ON constraint. Android remains HOLD.

Remaining risks: confirmed Delhivery One absence for 2027-01-04 is still unverified. The owner wallet screenshot is not pickup-absence evidence. Do not release the claim, open the write gate, re-enable pickup runtime, or submit another pickup until verified provider evidence and owner approval are available.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. No production deploy, claim release, pickup retry, date change, or migration was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: write path prepared in source; persistence disabled.

## [Blocked] Order 134 pickup retry not prepared

2 January 2027. Rechecked the failed pickup for order 134 before any retry. The original HTTP 400 remains `Client wallet balance is 289.52 which is less than 500.0`. Current wallet balance could not be verified. Claim `PU-1798875745887-1` remains `reconciliation_required` with no provider pickup id. Confirmed absence was not established. Reconciliation write remains disabled in source. Duplicate protection still returns `PICKUP_SHIPMENT_ALREADY_CLAIMED` and `PICKUP_DUPLICATE`. The claim was not released. Pickup runtime stayed OFF. Pickup was not submitted. AWB `48351010003231`, shipment 13 and manifest `GC-MF-20270102T07203` were unchanged. Historical pickup `PU-1797419946890-1` and held order 108 were preserved. Checkout shipping stayed ON. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-pickup/ORDER-134-PICKUP-RETRY-BLOCKED-REPORT.md`.

Tests: production health, live checkout policy, pickup claim and attempt inspection, sanitized HTTP 400 log recheck, duplicate-claim refusal, held-order refusal, and live Manifested tracking read. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON with `verified_courier` billing. Pickup runtime remained OFF. Order 134 remains booked with AWB `48351010003231`. Order 108 remains on HOLD.

Remaining risks: current wallet balance and Delhivery One pickup absence remain unverified. Do not retry, force-release the claim, or re-enable pickup until confirmed absence is recorded through the authorized workflow and a wallet balance of at least ₹500 is verified.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Pickup runtime is OFF. Global checkout shipping is ON. No claim release, pickup retry, date change, migration, or deploy was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: blocked.

## [Hold] Order 134 pickup claim remains unresolved

2 January 2027. Reviewed the request to reconcile failed pickup `PU-1798875745887-1` after a reported wallet recharge and support confirmation. Production still shows the claim as `reconciliation_required` for order 134, AWB `48351010003231`, manifest `GC-MF-20270102T07203`, date 2027-01-04 and time 17:00:00 IST. No request-specific Delhivery support ticket, portal pickup list, or current wallet balance was available in this session. Generic support confirmation is not accepted as confirmed absence. The claim was not released. Pickup runtime stayed OFF. Pickup was not submitted. Historical pickup `PU-1797419946890-1` and held order 108 were preserved. Checkout shipping stayed ON. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-pickup/ORDER-134-PICKUP-RECONCILE-HOLD-REPORT.md`.

Tests: production health, live checkout policy, pickup claim and attempt inspection, reconciliation evidence preview, duplicate-claim refusal, held-order refusal, and live Manifested tracking read. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON with `verified_courier` billing. Pickup runtime remained OFF. Order 134 remains booked with AWB `48351010003231`. Order 108 remains on HOLD.

Remaining risks: wallet recharge and Delhivery One pickup absence are unverified. Reconciliation write remains disabled in source. Do not retry, release the claim, or re-enable pickup until request-specific absence evidence and a verified wallet balance of at least ₹500 are available, and the owner approves the write.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Pickup runtime is OFF. Global checkout shipping is ON. No claim release, pickup retry, date change, migration, or deploy was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: NO-GO for claim release and pickup re-enable.

## [Close] Order 134 pickup runtime after HTTP 400

2 January 2027. Closed `DELHIVERY_PICKUP_RUNTIME_ENABLED` and restarted the API after a live pickup attempt for order 134 returned HTTP 400. Pickup runtime is OFF. Automatic pickup remains OFF. Checkout shipping stayed ON. The submitted payload was facility `G-38, BAANI THE ADDRESS SHOPING ARCADE,`, date `2027-01-04`, time `17:00:00`, package count 1. Delhivery returned `Client wallet balance is 289.52 which is less than 500.0`. No provider pickup id was stored. Claim `PU-1798875745887-1` is held as `reconciliation_required` and was not retried or released. Historical pickup `PU-1797419946890-1` and held order 108 were preserved. Shipment 13, AWB `48351010003231` and manifest `GC-MF-20270102T07203` were unchanged. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-pickup/ORDER-134-PICKUP-HTTP400-INVESTIGATION-REPORT.md`.

Tests: production env backup and runtime close, post-restart health, live checkout policy, pickup claim and attempt inspection, sanitized PM2 reconciliation log, reconstructed pickup payload, live Manifested tracking read, held-claim duplicate refusal, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON with `verified_courier` billing. Order 134 remains Processing with booked AWB `48351010003231`. Order 108 remains on HOLD. Pickup runtime is OFF.

Remaining risks: Delhivery One pickup list was not visible from this session. The HTTP 400 wallet error and empty provider reference indicate that a pickup id was not confirmed. The 2027-01-04 claim stays held. Do not retry, release the claim, or change the date until wallet balance is restored and the owner approves the next step.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Pickup runtime is OFF. Global checkout shipping is ON. No pickup retry, claim release, date change, migration, or deploy was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: gate closed; pickup not confirmed.

## [Enable] Order 134 controlled manual pickup runtime

2 January 2027. Enabled controlled manual pickup runtime for order 134 only on live SHA `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Stored Manifested / UD tracking for AWB `48351010003231` was verified. Manifest `GC-MF-20270102T07203`, package count 1, registered facility, pickup date 2027-01-04 and time 17:00:00 IST were checked. Production env backups were taken, then pickup runtime was set ON only with pilot order `134` and date `2027-01-04`. Automatic pickup stayed OFF. Pickup was not submitted. Checkout shipping stayed ON. Historical pickup `PU-1797419946890-1` and held order 108 were preserved. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-pickup/ORDER-134-PICKUP-RUNTIME-ENABLE-REPORT.md`.

Tests: production health, live policy API, stored and live Manifested tracking, facility match, pickup date window, claim uniqueness, pickup preview for the authorized scope, held-order refusal, focused pickup runtime/pilot/safety tests 53 pass / 0 fail / 0 skip, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON with `verified_courier` billing. Order 108 remains on HOLD. Pickup `PU-1797419946890-1` remains `reconciliation_required` for 2026-12-17. Pickup requests remain 1.

Remaining risks: pickup has not been submitted. Manual admin submission must use order 134, manifest `GC-MF-20270102T07203`, date 2027-01-04, time 17:00:00 IST and package count 1. Immediate rollback is to restore the pre-enable env backups and restart the API.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Pickup runtime is ON for the authorized scope only. Automatic pickup remains OFF. Global checkout shipping is ON. No pickup request, migration, deploy, or paid order was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: runtime enabled, pickup not submitted.

## [Prepare] Order 134 controlled Delhivery pickup

2 January 2027. Prepared controlled pickup for order 134 only on SHA `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. AWB `48351010003231`, manifest `GC-MF-20270102T07203`, package count 1, and the registered pickup facility were verified. Live tracking shows Manifested / UD. Stored tracking events for this AWB are still empty, so pickup eligibility remains unconfirmed until tracking is saved. Production already has the facility + IST date claim-scope schema, so no production migration was applied. The existing claim-scope migration was retested only on isolated MariaDB and MySQL. Historical pickup `PU-1797419946890-1` and held order 108 were preserved. Pickup was not requested. Checkout shipping stayed ON. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-pickup/ORDER-134-PICKUP-PREPARATION-REPORT.md`.

Tests: production facility, manifest, AWB, claim-scope schema, live tracking read, and fingerprint comparison; isolated claim-scope tests 11 pass / 0 fail / 0 skip on MariaDB `127.0.0.1:3312` and MySQL `127.0.0.1:3308`; pickup safety and F61 tests 27 pass / 0 fail / 0 skip. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON. Order 108 remains on HOLD. Pickup `PU-1797419946890-1` remains `reconciliation_required` for 2026-12-17. Manifest `GC-MF-20261216T09250` remains held. Pickup runtime stayed OFF.

Remaining risks: stored Manifested tracking is still required. Pickup pilot order and date are unset. Pickup runtime remains OFF. A later pickup date must not reuse 2026-12-17.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Global checkout shipping is ON. No production migration, pickup request, deploy, or paid order was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: prepared, not submitted.

## [Book] Order 134 live Delhivery Surface prepaid shipment

2 January 2027. Owner-authorized live Surface prepaid booking for order 134 only on SHA `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Saved packing was verified as 265 g and 20 × 6 × 4 cm. A fresh courier quote of ₹59.14 matched the expected charge. Booking created shipment 13, reference `134-1`, AWB `48351010003231`. A second booking request was refused as `DUPLICATE_BOOKING` and did not call Delhivery. Other orders, payments, historical AWBs, checkout shipping, and pickup runtime were unchanged. Pickup was not requested. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/ORDER-134-LIVE-BOOKING-REPORT.md`.

Tests: production health, live policy API, saved packing inspection, fresh Surface prepaid quote, live booking, duplicate booking refusal, packing freeze, label eligibility, live product 4260 quote, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON with `verified_courier` billing. Product 4260 still quotes ₹42.01 / payable ₹49.01. Order 138 remains sequential 35 with shipping ₹42.01. Historical AWBs for orders 108, 118, 119 and 121 were unchanged. Pickup request `PU-1797419946890-1` remains `reconciliation_required`.

Remaining risks: pickup is not requested. Label generation, a new internal manifest, Manifested tracking, and pickup still need later owner approval. The held historical manifest and pickup remain on HOLD. Live source booking still allows other eligible orders; this action booked only order 134.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9` at `/opt/goldencreation/releases/20270102T063914Z`. Global checkout shipping is ON. No deploy, migration, catalog change, paid order, or pickup was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: GO for order 134 booking.

## [Verify] Delhivery dispatch and pickup readiness

2 January 2027. Read-only final Delhivery dispatch and pickup readiness on live SHA `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Order 138 remains the restricted paid checkout pilot and was not used for real dispatch. Order 134 was checked as the previously reviewed genuine paid Processing order. Order 134 has no saved packing, no shipment and no AWB. Destination PIN 711106 is prepaid serviceable. Booking stays blocked by `PACKED_MEASUREMENTS_MISSING`. Catalog 215 g and 14 × 1.5 × 1.5 cm were not treated as packed measurements. No packing was saved, no shipping cost was invented, and no booking, label, manifest or pickup was requested. Live checkout shipping remains operational. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/FINAL-DISPATCH-PICKUP-READINESS-REPORT.md`.

Tests: production health, live policy API, live product 4260 quote, overweight weight preview, paid Processing order scan, saved packing inspection, fresh Delhivery serviceability, booking eligibility, packed quotes only where packing already existed, label/manifest/pickup gate inspection, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: live checkout shipping stayed ON with `verified_courier` billing. Restricted pilot runtime stayed OFF. Order 138 remains sequential 35 with shipping ₹42.01. Historical orders, payments, stock and shipments were unchanged. Pickup runtime stayed OFF. Held order 108, manifest `GC-MF-20261216T09250` and pickup `PU-1797419946890-1` were unchanged.

Remaining risks: order 134 cannot be booked until staff save actual packed weight and dimensions. Dispatch and pickup still need separate owner approval. Order 135 has saved packing at 25000 g, which exceeds 20 kg, and was not selected. Order 106 remains independently blocked. The only active manifest remains the held historical manifest.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9` at `/opt/goldencreation/releases/20270102T063914Z`. Global checkout shipping is ON. Restricted pilot runtime remains OFF. No deployment, migration, catalog change, paid order, booking or pickup was performed. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: NO-GO for booking and pickup.

## [Activate] Global checkout shipping on live SHA a2d3191

2 January 2027. Owner-approved global checkout shipping activation on live SHA `a2d3191416165c2721ee0b6781e6e1ffe3312ac9`. Production environment files were backed up. Runtime flags were set to `DELHIVERY_CHECKOUT_ENABLED=true`, `DELHIVERY_CHECKOUT_ACTIVATE=true`, and `DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED=false`. Restricted pilot runtime stayed false. The API was restarted with `pm2 restart goldencreation-api --update-env`. Live quotes and payment previews confirmed normal and mixed-product carts, Prepaid, Full COD, Partial COD, the ₹99 combined contribution, the 20 kg payment block, missing and known-incorrect measurement blocks, PIN eligibility, Porter, and the activated shipping policy. No paid test order was created. No migration, catalog change, or shipment booking was performed. Pickup, NDR, and official finance runtime were unchanged. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/GLOBAL-CHECKOUT-SHIPPING-ACTIVATION-A2D3191-REPORT.md`.

Tests: production env backup checksums, post-restart health, live policy API, read-only checkout quotes, payment previews, weight preview, payment guards for missing measurements and overweight carts, storefront activated copy, and operational fingerprint comparison. Full local backend suites were not rerun. GitHub CI run `53258611806` SUCCESS was reused.

Prior behavior verified: PIN 201103 remains on the NCR list and Porter, with Full COD and Partial COD disabled. PIN 122001 remains COD eligible. Partial COD 20/80 allocation remains in place. Historical orders, payments, stock, and shipments were unchanged. Order 138 remains sequential 35 with shipping ₹42.01.

Remaining risks: carts with missing, invalid, known-incorrect, or overweight measurements stay fail-closed until staff correct catalog data. An overweight quote can still show a courier amount, while weight preview, storefront checkout, and payment creation refuse the cart. Immediate rollback remains available by closing the kill switch and setting both checkout runtime flags to false.

Deployment status: live SHA remains `a2d3191416165c2721ee0b6781e6e1ffe3312ac9` at `/opt/goldencreation/releases/20270102T063914Z`. Global checkout shipping is ON. Restricted pilot runtime remains OFF. Android remains HOLD. PR #8 remains draft and unmerged. Verdict: GO.

## [Deploy] Activation-ready source gates SHA a2d3191

2 January 2027. Owner-approved code-only production deployment of `a2d3191416165c2721ee0b6781e6e1ffe3312ac9` using verified backup, dry-run, and rollback workflow. Source activation and execution constants are true on the live SHA. Production checkout runtime flags stayed `DELHIVERY_CHECKOUT_ENABLED=false`, `DELHIVERY_CHECKOUT_ACTIVATE=false`, and restricted pilot runtime false. Closed-gate checkout, COD, Porter, PIN 201103 COD exclusion, the ₹99 contribution cap, and the 20 kg limit remained in place. Historical orders, payments, and stock were unchanged. Production configuration is ready for a later global activation, and live startup stayed withheld because the runtime flags are still off. Diagnostic quotes were used for prepaid, Full COD, Partial COD, and fail-closed measurement checks. No payment, refund, shipment booking, migration, or catalog change was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/ACTIVATION-READY-CODE-DEPLOY-A2D3191-REPORT.md`.

Tests: production preflight, verified DB backup, `deploy.sh --dry-run`, isolated deploy tests 1754 total / 1673 pass / 0 fail / 81 skip, storefront deploy tests 39/39, GitHub CI run `53258611806` SUCCESS reused, post-deploy health, policy API closed-gate, PIN 201103 COD exclusion, Porter, ₹99 inclusive cap, 20 kg limit, known-incorrect and missing live-path blocks, configuration readiness, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Order 138 sequential number 35 and snapshot presentation are unchanged. Serviceable NCR PIN 122001 still enables Full COD. Closed-gate known-incorrect product 425 remains on legacy billing.

Remaining risks: global shipping is not activated. Live checkout shipping would open if `DELHIVERY_CHECKOUT_ENABLED` and `DELHIVERY_CHECKOUT_ACTIVATE` were later set true while the kill switch stays unset. Catalog measurement errors remain on SKUs 40457, 30004, 8646, 8568 and 21143. Missing, invalid, known-incorrect and overweight carts stay fail-closed on the prepared live path.

Deployment status: live SHA is `a2d3191416165c2721ee0b6781e6e1ffe3312ac9` at `/opt/goldencreation/releases/20270102T063914Z`. Rollback release is `/opt/goldencreation/releases/20270102T054126Z` SHA `fdf13f47dbc4a3da059aab028f2770d7ecf52d05`. Global checkout shipping remains OFF. Restricted pilot runtime remains OFF. Android remains HOLD. PR #8 remains draft and unmerged.

## [Prepare] Activation-ready source gates SHA after 3042d23

2 January 2027. Prepared the final global shipping activation-ready commit from `3042d236ebf066cbadf6ea33a9a3be78f491dcae`. Source `DELHIVERY_CHECKOUT_SHIPPING_ACTIVATION_ENABLED` and `DELHIVERY_CHECKOUT_SHIPPING_EXECUTION_ENABLED` are now true. Production checkout runtime flags stay off. Closed-gate checkout remains operational: ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Emergency rollback combines `DELHIVERY_CHECKOUT_SHIPPING_GATE_CLOSED=true` with `DELHIVERY_CHECKOUT_ENABLED=false` and `DELHIVERY_CHECKOUT_ACTIVATE=false`. Catalog measurements were not changed. No production deploy, activation, migration, or paid order was performed. PR #8 remains draft. Android remains HOLD.

Files: `backend/services/delhivery-shipping-policy.js`, `backend/server.js`, `backend/test/shipping-activation-blocker-review.test.js`, `backend/test/checkout-shipping-pilot-runtime.test.js`, `backend/test/checkout-shipping-pilot-quote.test.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `backend/test/checkout-production-startup.test.js`, `backend/test/checkout-delhivery-fetch.test.js`, `backend/test/store-checkout-shipping-policy.test.js`, `backend/test/shipping-policy-confirmed.test.js`, `backend/test/pilot-close-shipping-readiness.test.js`, `backend/test/checkout-weight-limit.test.js`, `backend/test/checkout-packaging-allowance.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-checkout-pricing-f81a.test.js`, `backend/test/delhivery-release-candidate-b108-b112.test.js`, `backend/test/delhivery-operational-closure-b108-b112.test.js`, `backend/test/delhivery-code-blocker-closure.test.js`, `backend/test/delhivery-all-eligible-orders-activation-f69.test.js`, `backend/test/delhivery-tracking-automation-f72.test.js`, `backend/test/delhivery-schema-compatibility-step20.test.js`, `backend/test/delhivery-pickup-tracking-f55.test.js`, `backend/test/delhivery-notification-integration-f76.test.js`, `backend/test/delhivery-controlled-reverse-activation.test.js`, `backend/test/delhivery-controlled-pickup-activation-f61.test.js`, `backend/test/delhivery-cancellation-operational.test.js`, `CHANGELOG.md`.

Tests: focused and gate-affected backend run 279 pass / 0 fail; storefront shipping policy 3 pass / 0 fail. Full local backend suites were not rerun.

Prior behavior verified: closed-gate billing, PIN 201103 COD exclusion, Porter, ₹99 cap, 20 kg, missing/invalid/known-incorrect live-path blocks, and historical order snapshot presentation remain in place. Restricted pilot runtime cannot open while source gates are on.

Remaining risks: production is not activated. Live runtime flags must stay off until a later owner activation. After a later deploy of this SHA, closed-gate checkout continues only while those runtime flags remain false.

Deployment status: live SHA remains `fdf13f47dbc4a3da059aab028f2770d7ecf52d05`. This activation-ready commit is not deployed. Global checkout shipping remains OFF on production. Android remains HOLD. PR #8 remains draft and unmerged.

## [Prepare] Final global checkout shipping activation release

2 January 2027. Prepared the final global checkout shipping activation release. Catalog measurement corrections remain with staff. The live parcel path now allows products with valid reliable stored measurements and fail-closes missing, invalid, known-incorrect and overweight carts until they are corrected. Known-incorrect stored snapshots for SKUs 40457, 30004, 8646, 8568 and 21143 stay blocked while the identified incorrect fields remain. Staff corrections lift that block. Catalog measurements were not invented or rewritten. The ₹99 combined contribution cap, COD, Partial COD, Full Online, Porter and PIN 201103 rules are unchanged. Exact activation flags and emergency rollback are documented. Source activation and execution constants remain false. Production was not activated. No production deploy, migration, paid order or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `backend/services/checkout-parcel.js`, `backend/test/shipping-activation-blocker-review.test.js`, `CHANGELOG.md`. Local checklist: `outputs/delhivery-shipping/FINAL-GLOBAL-ACTIVATION-CHECKLIST.md`. Local report: `outputs/delhivery-shipping/FINAL-GLOBAL-ACTIVATION-RELEASE-REPORT.md`.

Tests: focused blocker review tests 6 pass / 0 fail; payment policy 23 pass / 0 fail; catalog measurement audit 5 pass / 0 fail; checkout weight limit 9 pass / 0 fail; checkout parcel 15 pass / 0 fail; Delhivery serviceability 15 pass / 0 fail; Delhivery checkout quote 9 pass / 0 fail; zero-shipping guard 8 pass / 0 fail; ₹99 total cap 5 pass / 0 fail; confirmed shipping policy 5 pass / 0 fail; storefront shipping policy 3 pass / 0 fail; shipment booking 8 pass / 0 fail; pickup safety 16 pass / 0 fail; checkout packaging allowance 8 pass / 0 fail; pilot scope, restricted runtime, global-rollout readiness and F81 gate tests also passed in the combined focused run. Combined focused backend run 154 pass / 0 fail, plus shipment booking 8 pass / 0 fail and storefront 3 pass / 0 fail. Full local backend suites were not rerun.

Prior behavior verified: closed-gate billing stays ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Closed-gate unmeasured and known-incorrect carts remain on existing OFF billing. Payment bands, Partial COD 20/80 allocation, 20 kg limit, Porter, PIN 201103 COD exclusion, ₹99 total contribution cap, and historical order snapshot presentation are unchanged. Global source gates remain OFF. Restricted runtime remains OFF.

Remaining risks: global activation remains unapproved. Live production SHA `fdf13f4` does not yet include the known-incorrect fail-closed check. 340 in-stock scopes fail closed on the prepared live path: 339 missing or invalid, plus in-stock SKU 30004 while its known-incorrect stored values remain. SKUs 8646 and 8568 remain catalog-error products if restocked. Seven quantity-1 carts already exceed 20 kg. Staff must correct stored catalog measurements before those products can quote.

Deployment status: live SHA remains `fdf13f47dbc4a3da059aab028f2770d7ecf52d05` at `/opt/goldencreation/releases/20270102T054126Z`. Global checkout shipping remains OFF. Restricted pilot runtime remains OFF. Android remains HOLD. PR #8 remains draft and unmerged.

## [Deploy] PIN 201103 COD eligibility SHA fdf13f4

2 January 2027. Owner-approved code-only production deployment of `fdf13f47dbc4a3da059aab028f2770d7ecf52d05` using verified backup, dry-run, and rollback workflow. No migration was applied. Global checkout shipping and restricted pilot runtime stayed OFF. PIN 201103 remains on the NCR list for Porter and is now excluded from Full COD and Partial COD. Full Online remains available. Closed-gate checkout stayed ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Diagnostic live quotes confirmed the ₹99 total contribution cap, 20 kg limit, and serviceability. Historical orders 138, 134, and 108, payments, and stock were unchanged. No payment, refund, or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/PIN-201103-COD-CODE-DEPLOY-FDF13F4-REPORT.md`.

Tests: production preflight, verified DB backup, `deploy.sh --dry-run`, isolated deploy tests 1753 total / 1672 pass / 0 fail / 81 skip, storefront deploy tests 39/39, GitHub CI run `53254758396` SUCCESS, post-deploy health, policy API closed-gate, PIN 201103 COD exclusion, Porter, ₹99 inclusive cap, 20 kg limit, closed-gate checkout, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Order 138 sequential number 35 and snapshot presentation are unchanged. Serviceable NCR PIN 122001 still enables Full COD.

Remaining risks: global activation remains NO-GO. Catalog measurement errors remain on SKUs 40457, 30004, 8646, 8568 and 21143. 339 in-stock scopes still fail closed. Seven quantity-1 carts already exceed 20 kg.

Deployment status: live SHA is `fdf13f47dbc4a3da059aab028f2770d7ecf52d05` at `/opt/goldencreation/releases/20270102T054126Z`. Rollback release is `/opt/goldencreation/releases/20270101T163031Z` SHA `d43c066e3fb3129b3e62af8287b7e11af56567f4`. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20270102T054101Z-pre-fdf13f4.sql`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Fix] PIN 201103 COD eligibility and unavailable quote order blocks

2 January 2027. Finalized the PIN 201103 COD eligibility correction. PIN 201103 remains on the NCR list for geography and Porter and is excluded from Full COD and Partial COD even when stored `eligible_pins` still contains it. Full Online remains available. Unavailable live delivery quotes cannot create orders: unserviceable, missing-measurement and invalid-measurement quotes disable Full Online, Full COD and Partial COD, and payment plus order insert still refuse those quotes. Missing, invalid and overweight carts remain blocked on the prepared live shipping path. Catalog measurements were not invented or rewritten. Historical orders were not modified. No production deployment, global activation, paid order or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `backend/services/ncr-pins.js`, `backend/services/payment-policy.js`, `backend/services/checkout-pin-serviceability.js`, `backend/services/shipment-eligibility.js`, `backend/controllers/order.controller.js`, `backend/test/shipping-activation-blocker-review.test.js`, `CHANGELOG.md`. Local checklist: `outputs/delhivery-shipping/FINAL-GLOBAL-ACTIVATION-CHECKLIST.md`.

Tests: focused blocker review tests 5 pass / 0 fail; payment policy 23 pass / 0 fail; catalog measurement audit 5 pass / 0 fail; checkout weight limit 9 pass / 0 fail; checkout parcel 15 pass / 0 fail; Delhivery serviceability 15 pass / 0 fail; Delhivery checkout quote 9 pass / 0 fail; zero-shipping guard 8 pass / 0 fail; ₹99 total cap 5 pass / 0 fail; confirmed shipping policy 5 pass / 0 fail; storefront shipping policy 1 pass / 0 fail; shipment booking 8 pass / 0 fail; pickup safety 16 pass / 0 fail. Combined focused run 124 pass / 0 fail. Full local backend suites were not rerun.

Prior behavior verified: payment bands, Partial COD allocation, 20 kg limit, closed-gate missing-measurement allowance, NCR COD for serviceable PINs, Porter for approved NCR PINs, ₹99 total contribution cap, and closed-gate billing while shipping stays OFF are unchanged. Global source gates remain OFF.

Remaining risks: global activation remains NO-GO. Live production SHA `d43c066` still enables closed-gate Full COD for PIN 201103 until a separately approved deploy. Catalog measurement errors remain on SKUs 40457, 30004, 8646, 8568 and 21143. 339 in-stock scopes still fail closed. Seven quantity-1 carts already exceed 20 kg.

Deployment status: live SHA remains `d43c066e3fb3129b3e62af8287b7e11af56567f4` at `/opt/goldencreation/releases/20270101T163031Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Review] Final shipping activation blocker review

2 January 2027. Investigated packed-sample discrepancies for SKUs 40457, 30004, 8646, 8568 and 21143. The gaps come from missing or incorrect stored catalog measurements. Parcel estimation followed those stored values and the existing fail-closed rules. A staff Excel list was prepared for missing and suspicious measurements, with blank staff cells. PIN 201103 remains on the NCR list for geography and Porter and is excluded from Full COD and Partial COD in local source. Overweight and unmeasured carts remain blocked on the prepared live shipping path. Catalog measurements were not invented or rewritten. Historical orders were not modified. No deployment, paid order or shipment booking was performed. Global shipping remains OFF. Android remains HOLD. PR #8 remains draft.

Files: `backend/services/ncr-pins.js`, `backend/services/payment-policy.js`, `backend/services/checkout-pin-serviceability.js`, `backend/services/shipment-eligibility.js`, `backend/controllers/order.controller.js`, `backend/test/shipping-activation-blocker-review.test.js`, `CHANGELOG.md`. Local workbook: `outputs/delhivery-shipping/staff-activation-blocker-measurements.xlsx`. Local report: `outputs/delhivery-shipping/FINAL-SHIPPING-ACTIVATION-BLOCKER-REVIEW.md`.

Tests: focused blocker review tests 3 pass / 0 fail; payment policy 23 pass / 0 fail; catalog measurement audit 5 pass / 0 fail; checkout weight limit 9 pass / 0 fail; checkout parcel 15 pass / 0 fail; Delhivery serviceability 15 pass / 0 fail; ₹99 total cap 5 pass / 0 fail; shipment booking 8 pass / 0 fail; confirmed shipping policy 5 pass / 0 fail. Combined focused run 75 pass / 0 fail plus 13 pass / 0 fail. Full local backend suites were not rerun.

Prior behavior verified: payment bands, Partial COD allocation, 20 kg limit, closed-gate missing-measurement allowance, NCR COD for serviceable PINs, Porter for approved NCR PINs, and historical order 138 snapshot presentation are unchanged. Global source gates remain OFF.

Remaining risks: live catalog still has the named measurement errors, 339 fail-closed in-stock scopes, and seven quantity-1 carts over 20 kg. The PIN 201103 COD correction is not deployed. Production closed-gate checkout on SHA `d43c066` still enables Full COD for PIN 201103.

Deployment status: live SHA remains `d43c066e3fb3129b3e62af8287b7e11af56567f4` at `/opt/goldencreation/releases/20270101T163031Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Deploy] ₹99 total contribution cap SHA d43c066

1 January 2027. Owner-approved code-only production deployment of `d43c066e3fb3129b3e62af8287b7e11af56567f4` using verified backup, dry-run, and rollback workflow. No migration was applied. Global checkout shipping and restricted pilot runtime stayed OFF. Diagnostic live quotes used actual Delhivery prepaid, Full COD and Partial COD commercial totals. Merchandise of ₹1,000 or less pays the full applicable charge. Merchandise above ₹1,000 receives Golden Creation contribution of `min(₹99, applicable charge)`, including COD handling and GST once. Payable amounts recalculated when payment mode changed. The 20 kg limit and PIN serviceability checks remained. Closed-gate checkout stayed ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Historical orders 138, 134, and 108, variant 186 stock, and product 4260 stock were unchanged. No payment, refund, or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/RS99-TOTAL-CAP-CODE-DEPLOY-D43C066-REPORT.md`.

Tests: production preflight, verified DB backup, `deploy.sh --dry-run`, isolated deploy tests 1748 total / 1667 pass / 0 fail / 81 skip, storefront deploy tests 39/39, GitHub CI run `53165203541` SUCCESS, post-deploy health, policy API closed-gate, prepaid/COD/Partial COD quotes, ₹99 inclusive cap, payment-mode payable recalculation, ₹1000 threshold, 20 kg and serviceability checks, live announcement and Shipping Policy, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Order 138 sequential number 35 and snapshot presentation are unchanged.

Remaining risks: global activation remains NO-GO. Order 118 estimate quotes ₹192.78 against packed ₹42.01. Order 121 estimate chargeable 501 g is 279 g below packed chargeable 780 g. Catalog errors remain on SKUs 40457, 30004, 8646, 8568 and 21143. 339 in-stock scopes still fail closed. Seven quantity-1 carts already exceed 20 kg. Closed-gate COD still enables PIN 201103 even though Delhivery does not find that PIN.

Deployment status: live SHA is `d43c066e3fb3129b3e62af8287b7e11af56567f4` at `/opt/goldencreation/releases/20270101T163031Z`. Rollback release is `/opt/goldencreation/releases/20270101T154647Z` SHA `41476060b2f40bd37ce64ae31b6f28587f4d1dd8`. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20270101T162943Z-pre-d43c066.sql`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Policy] Strict ₹99 total contribution cap

1 January 2027. Owner-confirmed checkout shipping policy: merchandise of ₹1,000 or less pays the full applicable Delhivery commercial charge; merchandise above ₹1,000 receives Golden Creation contribution of `min(₹99, applicable charge)`. The applicable charge is the prepaid total for Full Online and the COD commercial total for Full COD and Partial COD. COD handling and GST are included once in that total and are not absorbed separately beyond the ₹99 cap. Full COD and Partial COD also require verified provider COD serviceability in addition to the Delhi-NCR allowlist. Payment bands, Partial COD 20/80 allocation, the 20 kg limit and Porter policy are unchanged. Displayed charges, stored snapshots, finance reconciliation and activated shipping-policy copy now follow this rule. Historical orders were not rewritten. Production checkout remains on closed-gate billing while shipping stays OFF. No activation, paid order or new module was performed. PR #8 remains draft. Android remains HOLD.

Files: `backend/services/delhivery-checkout-quote.js`, `backend/services/delhivery-surface-checkout-provider.js`, `backend/services/checkout-pin-serviceability.js`, `backend/services/delhivery-shipping-policy.js`, `backend/services/commerce.service.js`, `backend/services/courier-expenses.js`, `frontend/src/lib/shippingPolicyCopy.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `backend/test/checkout-rs99-total-cap.test.js`, related focused tests, `CHANGELOG.md`.

Tests: focused backend unit tests 121 pass / 0 fail, storefront policy tests 5 pass / 0 fail, isolated MySQL focused tests 55 pass / 0 fail, isolated MariaDB focused tests 55 pass / 0 fail, courier expense tests 1 pass / 0 fail. Full local backend suites were not rerun.

Prior behavior verified: closed-gate checkout remains ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Payment bands, Partial COD allocation, 20 kg limit, Porter buyer-paid delivery, kill-switch legacy checkout, and historical order 138 snapshot presentation are unchanged. Global source gates remain OFF.

Remaining risks: global activation remains NO-GO. Live production checkout still uses closed-gate billing until a separately approved activation. Closed-gate Full COD still follows the NCR allowlist because provider quotes stay OFF. Catalog measurement gaps and packed-versus-estimate weight differences remain.

Deployment status: this policy is deployed in live SHA `d43c066e3fb3129b3e62af8287b7e11af56567f4`. Production checkout still uses closed-gate billing while shipping is OFF. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Readiness] Final quote-only checkout shipping verification

1 January 2027. Completed final quote-only verification on live SHA `41476060b2f40bd37ce64ae31b6f28587f4d1dd8`. Authorized Delhivery prepaid, COD and Partial COD commercial rates and PIN serviceability were read. Checkout continues to use the prepaid commercial rate, and COD handling remains with Golden Creation. Live checkout did not enable COD for provider-ineligible or unserviceable PIN 201103, or for outside-NCR PIN 400001. Packed and estimated chargeable weights were compared. Current production checkout remains working legacy checkout. No paid order, deployment or global activation was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/FINAL-QUOTE-ONLY-VERIFICATION-REPORT.md`.

Tests: production identity, closed gates, Delhivery prepaid/COD/Partial COD quotes, NCR allowlist PIN scan, live diagnostic quotes for NCR and outside-NCR PINs, packed chargeable comparison, current legacy checkout, in-process kill-switch env copy, isolated MySQL focused tests 25 pass / 0 fail, isolated MariaDB focused tests 25 pass / 0 fail, and live Shipping Policy. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Shared env SHA-256 remains `cb17ad89414686dbbabbf8dbbf922572fd27252bb5fc4417ea4df8eb4d531af9`.

Remaining risks: global activation remains NO-GO. Order 118 estimate quotes ₹192.78 against packed ₹42.01. Order 121 estimate chargeable 501 g is 279 g below packed chargeable 780 g. PIN 201103 is on the NCR allowlist and is not found by Delhivery; closed-gate checkout still enables Full COD for that PIN. 339 in-stock scopes still fail closed.

Deployment status: live SHA remains `41476060b2f40bd37ce64ae31b6f28587f4d1dd8` at `/opt/goldencreation/releases/20270101T154647Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Readiness] Global checkout shipping activation review

1 January 2027. Completed a read-only global checkout shipping activation readiness review on live SHA `41476060b2f40bd37ce64ae31b6f28587f4d1dd8`. Estimated chargeable weight was compared with packed chargeable weight, including volumetric weight. Catalog measurements were not invented or rewritten. Diagnostic live quotes covered Prepaid, Full COD and Partial COD, merchandise below, at and above ₹1000, quantity and mixed carts, missing measurements, invalid PIN, and the 20 kg limit. Closed-gate billing, policy copy and kill-switch availability remained in place. No global activation, paid order, payment, refund, shipment booking or catalog write was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/GLOBAL-CHECKOUT-SHIPPING-ACTIVATION-READINESS-REPORT.md`.

Tests: production identity, closed gates, closed-gate quotes, diagnostic live quotes on PIN 122001, packed chargeable comparison, catalog coverage, 20 kg weight-limit payload, policy API, and live announcement/Shipping Policy. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Shared env SHA-256 remains `cb17ad89414686dbbabbf8dbbf922572fd27252bb5fc4417ea4df8eb4d531af9`.

Remaining risks: 339 in-stock scopes still fail closed. Packed samples show catalog measurement errors on SKUs 40457, 30004, 8646, 8568 and 21143. Order 118 estimate quotes ₹192.78 against packed ₹42.01. Order 121 estimate chargeable 501 g is 279 g below packed chargeable 780 g. Seven quantity-1 carts already exceed 20 kg. Global shipping activation was not performed.

Deployment status: live SHA remains `41476060b2f40bd37ce64ae31b6f28587f4d1dd8` at `/opt/goldencreation/releases/20270101T154647Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Deploy] Simple checkout shipping estimate SHA 4147606

1 January 2027. Owner-approved code-only production deployment of `41476060b2f40bd37ce64ae31b6f28587f4d1dd8` using verified backup, dry-run, and rollback workflow. No migration was applied. Global checkout shipping and restricted pilot runtime stayed OFF. Checkout now estimates parcel weight and dimensions from stored product measurements without requiring a packaging box. Missing measurements still fail closed. Exactly 20 kg remains allowed and anything above 20 kg is blocked. The ₹99 contribution rule is unchanged. Live announcement and Shipping Policy remain on closed-gate copy while shipping is OFF. If the policy API is unresolved or fails, the storefront shows neutral shipping text. Order Detail packing and booking remain. Historical orders 138, 134, and 108, variant 186 stock, and product 4260 stock were unchanged. No payment, refund, or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/SIMPLE-CHECKOUT-CODE-DEPLOY-4147606-REPORT.md`.

Tests: production preflight, verified DB backup, `deploy.sh --dry-run`, isolated deploy tests 1742 total / 1661 pass / 0 fail / 81 skip, storefront deploy tests 39/39, GitHub CI run `53160002046` SUCCESS, post-deploy health, policy API closed-gate, live announcement and Shipping Policy, catalog parcel estimates for single, quantity and mixed carts, 20 kg and ₹99 checks, packed-sample comparison, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Order 138 sequential number 35 and snapshot presentation are unchanged.

Remaining risks: products without stored weight or dimensions still cannot receive a live quote. Checkout estimates are not a substitute for actual packed measurements at dispatch. Quantity stacking can make volumetric estimates much larger than a tightly packed sample, as with order 118. Order 121 estimate was 3 g below the packed sample. Global shipping activation was not performed.

Deployment status: live SHA is `41476060b2f40bd37ce64ae31b6f28587f4d1dd8` at `/opt/goldencreation/releases/20270101T154647Z`. Rollback release is `/opt/goldencreation/releases/20270101T142435Z` SHA `133ab44e2c39ead759c078a758f3a1b91f601ca5`. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20270101T154613Z-pre-4147606.sql`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Fix] Simple checkout shipping estimate without mandatory packaging boxes

1 January 2027. Checkout now estimates parcel weight and dimensions from stored product measurements and quantities. The existing 10% packaging allowance with a 50 gram minimum is applied. Common Packaging and box assignment are no longer required for live checkout quotes. Missing product measurements still fail closed and are not invented. The ₹99 contribution rule and 20 kg checkout limit stay in place. Dispatch remains: staff physically pack the order, enter actual weight, length, width and height in Order Detail, save packing, book the shipment, print the label, create the manifest and request pickup. Existing packaging tables and records are retained. If the public checkout shipping policy API fails, the announcement and Shipping Policy show neutral shipping text that does not claim ₹99 delivery, free Standard delivery, or Golden Creation contribution. Payment, inventory and finance behavior are unchanged. No deployment, activation or migration was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/services/checkout-parcel.js`, `backend/services/checkout-weight-limit.js`, `backend/services/commerce.service.js`, `backend/controllers/checkout.controller.js`, `backend/services/delhivery-checkout-shipping-pilot-preview.js`, `backend/services/delhivery-shipping-policy.js`, `frontend/src/lib/checkoutWeightLimit.js`, `frontend/src/lib/shippingPolicyCopy.js`, `frontend/src/lib/useCheckoutShippingPolicyCopy.js`, `saas-panel/src/pages/ShippingManagement.jsx`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `saas-panel/src/pages/OrderDetail.jsx`, `saas-panel/src/components/packaging/PackagingMasterPanel.jsx`, `backend/test/checkout-parcel.test.js`, `backend/test/checkout-weight-limit.test.js`, `backend/test/checkout-packaging-allowance.test.js`, `backend/test/packaging-master.test.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `backend/test/delhivery-admin-workflow-b75.test.js`, `backend/test/delhivery-operational-closure-b108-b112.test.js`, `frontend/test/order-success-shipping-policy.test.js`.

Tests: focused backend checkout/shipping/policy tests 84 pass / 0 fail. Frontend checkout, announcement and policy tests 16 pass / 0 fail, including single-product, quantity, mixed-cart, conservative dimension, 20 kg and missing-measurement coverage. Admin packaging, packing and booking UI tests 83 pass / 0 fail. Frontend lint 0 errors, 1 existing warning. Full local MySQL/MariaDB suites were not rerun. GitHub CI is the full-suite verification after this commit. Local browser verification of admin copy was not performed because no local admin session was running and this change is not deployed.

Prior behavior verified: closed-gate checkout stays ₹99 Standard below ₹1,000 and free Standard from ₹1,000 while shipping is OFF. ₹1000 merchandise still pays the full verified charge after a later activation. Orders above ₹1000 remain the ₹99 contribution boundary. Exactly 20 kg remains allowed and anything above 20 kg is blocked. Order Detail packing, booking, label, manifest and pickup paths remain. Packaging Master data is not deleted.

Coverage without common packaging, from the 1 January 2027 13:34 UTC read-only catalog dump: 3641 active in-stock scopes, 3302 with complete stored weight and dimensions, 339 missing or invalid measurements that fail closed. Of the 3302 measured in-stock scopes, 3295 stay within 20 kg at quantity 1 after the packaging allowance and volumetric calculation, and 7 already exceed 20 kg at quantity 1. Twelve in-stock scopes still have a stored side of 100 cm or more. No catalog measurements were invented. Box fit is no longer required for checkout readiness.

Remaining risks: products without stored weight or dimensions still cannot receive a live quote. Checkout estimates are not a substitute for actual packed measurements at dispatch. The coverage dump predates the later code-only deploy of SHA `133ab44` and assumes the catalog was unchanged. This change is not deployed. Global checkout shipping remains OFF.

Deployment status: live SHA remains `133ab44e2c39ead759c078a758f3a1b91f601ca5` at `/opt/goldencreation/releases/20270101T142435Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. No deployment, activation or migration was performed. PR #8 remains draft and unmerged. Android remains HOLD.

## [Deploy] Shipping policy synchronization SHA 133ab44

1 January 2027. Owner-approved code-only production deployment of `133ab44e2c39ead759c078a758f3a1b91f601ca5` using verified backup, dry-run, and rollback workflow. No migration was applied. Global checkout shipping and restricted pilot runtime stayed OFF. The public policy API now reports closed-gate billing, and the live announcement and Shipping Policy match that OFF billing. Activated copy remains available for a later activation and uses strictly ABOVE ₹1000 wording. Closed-gate checkout remains ₹99 Standard below ₹1,000. Historical orders 138, 134, and 108, variant 186 stock, and product 4260 stock were unchanged. No payment, refund, or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`. Local report: `outputs/delhivery-shipping/POLICY-SYNC-CODE-DEPLOY-133AB44-REPORT.md`.

Tests: production preflight, verified DB backup, `deploy.sh --dry-run`, isolated deploy tests 1740 total / 1659 pass / 0 fail / 81 skip, storefront deploy tests 38/38, GitHub CI run `53150747087` SUCCESS, post-deploy health, policy API closed-gate, live announcement and Shipping Policy, closed-gate checkout ₹99 / ₹106 / 10600 paise, and operational fingerprint comparison. Full local backend suites were not rerun.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Order 138 sequential number 35 and snapshot presentation are unchanged.

Remaining risks: packaging coverage remains incomplete until staff complete the blank measurement workbook. Global shipping activation was not performed.

Deployment status: live SHA is `133ab44e2c39ead759c078a758f3a1b91f601ca5` at `/opt/goldencreation/releases/20270101T142435Z`. Rollback release is `/opt/goldencreation/releases/20270101T132001Z` SHA `c5fe2d21ec75906ef905b376fcf5039414ac2289`. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20270101T142406Z-pre-133ab44.sql`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Fix] Shipping policy synchronization and staff measurement workbook

1 January 2027. Finalized the local shipping policy synchronization. Activated announcement wording now says Golden Creation contributes up to ₹99 only for orders strictly ABOVE ₹1000. The announcement bar and Shipping Policy read the public checkout billing flag and switch between closed-gate and activated copy automatically. Global and restricted shipping remain OFF. A consolidated staff measurement workbook was prepared from the live catalog with recommended common packaging sizes, the 339 missing or invalid in-stock measurement scopes, the 12 suspicious dimension outliers, and the 481 measured scopes not covered by the suggested boxes. Staff measurement cells are blank. No catalog measurements were invented or bulk-updated. No deployment or activation was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/controllers/store.controller.js`, `backend/routes/store.routes.js`, `backend/test/store-checkout-shipping-policy.test.js`, `frontend/src/components/AnnouncementBar.jsx`, `frontend/src/lib/api.js`, `frontend/src/lib/shippingPolicyCopy.js`, `frontend/src/lib/useCheckoutShippingPolicyCopy.js`, `frontend/src/pages/PolicyPage.jsx`, `frontend/test/announcement-bar.test.js`, `frontend/test/order-success-shipping-policy.test.js`. Local workbook: `outputs/delhivery-shipping/staff-measurement-workbook-coverage.xlsx`.

Tests: focused backend policy/store/readiness tests 18 pass / 0 fail. Frontend tests 38 pass / 0 fail. Frontend lint 0 errors, 1 existing warning. Frontend production build succeeded. Isolated MySQL full suite 1740 total / 1717 pass / 8 fail / 15 skip, then the missing fixture rerun passed 8/8 after restoring local gitignored BUSY files. One remaining local MySQL case is the pre-existing VPS-style isolated server port check, which bound 18421 on the localhost gc_ci profile. The isolated MariaDB full suite was stopped by owner instruction after partial progress and is not treated as complete. GitHub CI is the full-suite verification for this commit.

Prior behavior verified: closed-gate billing remains ₹99 Standard below ₹1,000 and free Standard from ₹1,000 while shipping is OFF. ₹1000 merchandise still pays the full verified charge after a later activation. Orders above ₹1000 remain the contribution boundary. Production checkout and restricted runtime stay OFF.

Remaining risks: this commit is not deployed, so the live website still shows the closed-gate copy from SHA `c5fe2d2`. Packaging coverage remains incomplete until staff complete the blank measurement workbook.

Deployment status: live SHA remains `c5fe2d21ec75906ef905b376fcf5039414ac2289` at `/opt/goldencreation/releases/20270101T132001Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged. Android remains HOLD.

## [Deploy] Checkout readiness SHA c5fe2d2 and packaging coverage audit

1 January 2027. Owner-approved code-only production deployment of `c5fe2d21ec75906ef905b376fcf5039414ac2289` using verified backup, dry-run, and rollback workflow. No migration was applied. Global checkout shipping and restricted pilot runtime stayed OFF. After deployment, order 138 still has sequential number 35. Live Razorpay verify and COD confirmation return `sequentialOrderNo`, and the confirmation page reads that value. Admin and finance presentation of order 138 now show estimated courier charge ₹42.01 and Golden Creation contribution ₹0.00 from the stored quote snapshot, while dedicated shipping columns remain NULL. Customer shipping collected stays ₹42.01. Historical orders 138, 134, and 108, variant 186 stock, and product 4260 stock were unchanged. A read-only packaging coverage audit was completed without inventing measurements or writing catalog rows. Activated announcement wording was corrected locally to strictly ABOVE ₹1000. Website announcement and Shipping Policy now follow a public checkout-shipping-policy flag so copy matches the actual active checkout billing policy. That follow-up is not deployed. No payment, refund, or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/controllers/store.controller.js`, `backend/routes/store.routes.js`, `backend/test/store-checkout-shipping-policy.test.js`, `frontend/src/components/AnnouncementBar.jsx`, `frontend/src/lib/api.js`, `frontend/src/lib/shippingPolicyCopy.js`, `frontend/src/lib/useCheckoutShippingPolicyCopy.js`, `frontend/src/pages/PolicyPage.jsx`, `frontend/test/announcement-bar.test.js`, `frontend/test/order-success-shipping-policy.test.js`. Local reports: `outputs/delhivery-shipping/CHECKOUT-READINESS-CODE-DEPLOY-C5FE2D2-REPORT.md`, `outputs/delhivery-shipping/PACKAGING-COVERAGE-AUDIT-C5FE2D2.md`.

Tests: production preflight, verified DB backup, `deploy.sh --dry-run`, isolated deploy tests 1739 total / 1658 pass / 0 fail / 81 skip, storefront deploy tests 38/38, post-deploy health, closed-gate checkout ₹99 / ₹106 / 10600 paise, order 138 sequential and snapshot presentation, and operational fingerprint comparison. Focused backend policy/store/readiness tests 13 pass / 0 fail. Frontend tests 38 pass / 0 fail. Frontend lint 0 errors, 1 existing warning. Frontend production build succeeded. Local browser check of auto-matched closed-gate and activated copy. Production browser check of live closed-gate Shipping Policy and announcement.

Prior behavior verified: production checkout stays on closed-gate ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Restricted runtime remains OFF. Global source gates remain OFF. Closed-gate website copy remains live. Variant stock deduction and historical NULL shipping columns are unchanged.

Remaining risks: the wording and auto-match follow-up is not deployed. 339 in-stock active scopes still lack valid stored measurements and would fail closed on a later live quote. Only 75 in-stock measured scopes fit `PEN-BOX-001`. Mixed carts of larger stored items and quantity 2 of SKU 17804 currently fail packaging fit. Twelve in-stock scopes have stored dimensions of 100 cm or more, including SKU 20426 at 1605 × 5.2 × 0.8 cm. Confirmation-page browser login as customer 161 was not performed; sequential display was verified from live source, API mapping, and stored sequential number 35.

Deployment status: live SHA is `c5fe2d21ec75906ef905b376fcf5039414ac2289` at `/opt/goldencreation/releases/20270101T132001Z`. Rollback release is `/opt/goldencreation/releases/20270101T114928Z` SHA `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590`. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20270101T131937Z-pre-c5fe2d2.sql`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. The local wording/auto-match follow-up is uncommitted and not deployed. PR #8 remains draft and unmerged. Android remains HOLD.

## [Close] Restricted paid checkout pilot and global shipping readiness

1 January 2027. Closed the successful restricted paid checkout pilot. Production environment was already backed up and `DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENABLED` was set to false. `DELHIVERY_CHECKOUT_ENABLED` stayed false. API health was verified. Order 138 remains Paid with sequential number 35, shipping ₹42.01, and NULL dedicated shipping columns. Razorpay verify now returns the stored `sequentialOrderNo` so COD and online confirmation can both show Order No 35 after a later approved deploy. Admin order details, shipping lists, and finance reports can read stored courier charges from `quote_snapshot` when those columns are NULL, without double counting customer shipping or rewriting historical orders. New orders with a stored shipping snapshot write the dedicated columns only when they exist and are still NULL. Variant stock deduction is unchanged and does not deduct parent product stock again. The prepared global rollout path removes the single-customer/SKU restriction only after true source activation. Restricted runtime keeps customer 161 / SKU 17804. Missing measurements and unavailable quotes still fail closed. ₹99 contribution above ₹1000, the 20 kg limit, and all payment modes remain. Live announcement and Shipping Policy stay on the closed-gate copy until shipping is activated. No production deploy, global activation, migration, additional payment, refund, or shipment booking was performed. PR #8 remains draft. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/controllers/checkout.controller.js`, `backend/controllers/admin-modules.controller.js`, `backend/controllers/commerce-admin.controller.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-shipping-pilot-scope.js`, `backend/services/order-shipping-columns.js`, `backend/services/order-shipping-snapshot.js`, `backend/test/checkout-shipping-pilot-runtime.test.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `backend/test/order-shipping-schema.test.js`, `backend/test/parcel-expense.test.js`, `backend/test/pilot-close-shipping-readiness.test.js`, `frontend/src/components/AnnouncementBar.jsx`, `frontend/src/lib/shippingPolicyCopy.js`, `frontend/src/pages/OrderSuccess.jsx`, `frontend/src/pages/PolicyPage.jsx`, `frontend/test/announcement-bar.test.js`, `frontend/test/order-success-shipping-policy.test.js`. Local report: `outputs/delhivery-shipping/RESTRICTED-PILOT-CLOSE-AND-GLOBAL-ROLLOUT-READINESS.md`.

Tests: focused backend close/readiness, shipping schema, parcel expense, pilot scope/runtime, order insert, shipping policy, 20 kg limit, packaging readiness/eligibility, fail-closed quotes, commercial snapshot, production startup, Surface provider, sequential order, checkout quote, and packaging allowance `node --test` 127 pass / 0 fail. Frontend confirmation, announcement, checkout shipping, and totals tests 12 pass / 0 fail. Frontend lint 0 errors, 1 existing warning. Production read-only health, runtime flags, order 138 snapshot/stock, historical orders, and packaging coverage. Full backend MySQL/MariaDB suites are the GitHub CI check after push.

Prior behavior verified: restricted runtime is OFF and customer 161 remains on closed-gate checkout. Global source gates stay OFF. Historical order 138 columns stay NULL. Variant 186 stock remains 65 and parent product stock remains 186. Orders 134 and 108 were unchanged. Closed-gate website copy still shows ₹99 Standard below ₹1,000 and free Standard from ₹1,000.

Remaining risks: this commit is not deployed, so production confirmation for order 138 still shows Order No `-` until a later approved deploy. Global checkout shipping remains OFF. 355 production scopes still lack stored measurements and would fail closed on a later live quote. The active box `PEN-BOX-001` is measurement-complete but unverified, so checkout uses the packaging allowance.

Deployment status: live SHA remains `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590` at `/opt/goldencreation/releases/20270101T114928Z`. Restricted pilot runtime is OFF. Global checkout shipping remains OFF. Pre-close env backups are `/opt/goldencreation/backups/env/shared.env-20270101T130319Z-pre-restricted-pilot-close` and `/opt/goldencreation/backups/env/current.env-20270101T130319Z-pre-restricted-pilot-close`. PR #8 remains draft and unmerged. Android remains HOLD.

## [Verify] Paid restricted pilot order 138

1 January 2027. Read-only verification of paid pilot order 138. Customer 161, SKU 17804, quantity 1, merchandise ₹7.00, shipping ₹42.01, total ₹49.01, Razorpay captured payment 4901 paise, payment Paid, COD due zero. Stored Surface quote and contribution details are present in `quote_snapshot`. Variant `17804-1-BLUE` stock was deducted exactly once, from 66 to 65. No duplicate order or payment exists. Order No is blank on the confirmation page because Razorpay verify does not return `sequentialOrderNo`, even though the database assigned sequential number 35. No records were modified. No refund, shipment booking, or global checkout shipping activation was performed.

Files: `CHANGELOG.md`, `outputs/delhivery-shipping/ORDER-138-RESTRICTED-PILOT-VERIFICATION-REPORT.md`.

Tests: production health, order 138 amounts and payment rows, stored shipping snapshot, variant stock before and after, duplicate order and payment checks, confirmation-page source mapping, and protected historical orders. No local code tests were rerun because no source change was made.

Prior behavior verified: global checkout shipping remains OFF. Restricted runtime remains ON for customer 161. Historical orders 134, 108 and 135 were unchanged. Pickup, NDR, finance runtime and Android remain OFF/HOLD.

Remaining risks: confirmation page Order No stays blank until Razorpay verify returns `sequentialOrderNo`. Dedicated order shipping columns remain NULL while the live quote is stored in `quote_snapshot`. Parent product stock 186 was not reduced because this order deducted variant stock.

Deployment status: live SHA remains `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590`. Restricted pilot runtime remains ON. Global checkout shipping remains OFF. Order 138 is verified as the paid pilot order.

## [Activation] Restricted live checkout shipping for customer 161

1 January 2027. Owner-approved restricted live checkout shipping activation for customer 161 and SKU 17804 only on production SHA `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590`. Production environment was backed up. `DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENABLED` was set to true. `DELHIVERY_CHECKOUT_ENABLED` stayed false. The API was restarted and health was verified. Actual checkout, not only private preview, was tested for PIN 122001. Customer 161 / SKU 17804 received product ₹7.00, Surface shipping ₹42.01, total ₹49.01, Razorpay 4901 paise and chargeable weight 96 g. Those amounts matched a fresh Delhivery quote. Other customers and other SKUs remained on legacy checkout. Quote, timestamp, serviceability and payable checks passed, so the previous environment was not restored. No order was created and no payment was initiated. No migration or unrelated change was made. Pickup, NDR, finance runtime and Android remain OFF/HOLD. PR #8 remains draft and unmerged.

Files: `CHANGELOG.md`, `outputs/delhivery-shipping/CHECKOUT-RESTRICTED-LIVE-RUNTIME-ACTIVATION-B0362F5-REPORT.md`. Activation helper scripts were used only on the production host and were not committed.

Tests: production health, env backup checksums, restricted runtime registration, actual checkout quote for customer 161 / SKU 17804, fresh Delhivery amount match, quote TTL, payment verification, payable lock, customer 166 legacy checkout, customer 161 other SKU and mixed-cart legacy checkout, unauthorized quote 401, kill-switch availability, contribution maximum ₹99, and operational snapshot comparison. No local code tests were rerun because no source change was made.

Prior behavior verified: customer 166 still receives `legacy_flat` checkout at ₹99 / ₹106. Customer 161 with another SKU or a mixed cart stays on legacy checkout. Unsigned visitors to cart and checkout are redirected to login. Shipping Policy still shows ₹99 Standard below ₹1,000. Contribution remains capped at ₹99. Historical orders, finance records, packing row 11, order 108 and order 134 were unchanged.

Remaining risks: authenticated customer 161 browser click-through still needs that session. Live quotes expire after 15 minutes. Creating an order or initiating Razorpay payment still needs explicit owner approval.

Deployment status: live SHA remains `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590` at `/opt/goldencreation/releases/20270101T114928Z`. Restricted pilot runtime is ON for customer 161 and SKU 17804 only. Global checkout shipping remains OFF. Kill switch remains available and unset. Pre-activation env backups are `/opt/goldencreation/backups/env/shared.env-20270101T124551Z-pre-restricted-pilot-runtime` and `/opt/goldencreation/backups/env/current.env-20270101T124551Z-pre-restricted-pilot-runtime`. PR #8 remains draft and unmerged.

## [Deploy] Surface checkout quote freshness SHA b0362f5

1 January 2027. Owner-approved SHA-direct deploy of `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53133234837` was successful. No pending production migration was applied. Global checkout shipping remains OFF. Restricted pilot runtime remains OFF. Approved test customer ID 161 and SKU 17804 were preserved. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders and finance records were unchanged. PR #8 remains draft and unmerged. No order was created and no payment was initiated. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow. `CHANGELOG.md` records the deploy. `outputs/delhivery-shipping/CHECKOUT-QUOTE-FRESHNESS-CODE-DEPLOY-REPORT.md` records verification.

Tests: GitHub CI reused: MySQL 1728 tests, 1649 pass, 0 fail, 79 skip; MariaDB 1728 tests, 1649 pass, 0 fail, 79 skip; frontend 36 pass; admin 147 pass. Production `deploy.sh` isolated tests 1729, pass 1648, fail 0, skipped 81. Storefront tests during deploy: 36/36 pass. Post-deploy health, closed-gate checkout, customer 161 private quote, ₹99 contribution, 20 kg limit, and operational snapshot comparison passed.

Prior behavior verified: existing customer checkout remains closed-gate `legacy_flat`. Customer 161 / SKU 17804 still receives ₹99 shipping and total ₹106 while runtime is OFF. Customer 161 private quote still works for PIN 122001 with Surface ₹42.01 and Razorpay 4901 paise. Contribution remains capped at ₹99. Exactly 20 kg remains allowed and 20001 g is blocked.

Remaining risks: authenticated customer 161 browser click-through of cart and checkout still needs that session. Restricted live checkout stays OFF until a later owner runtime activation. Creating an order or initiating Razorpay payment still needs explicit owner approval. Production isolated suite skipped 81 tests. GitHub CI skipped 79 tests on each backend engine.

Deployment status: deployed as `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590` at `/opt/goldencreation/releases/20270101T114928Z`. Rollback release `/opt/goldencreation/releases/20270101T111521Z` SHA `3a6a500a0b732cfd651603841f99890e6a662670`. Checkout shipping remains OFF. Restricted pilot runtime remains OFF. Private pilot customer ID remains 161. Allowance columns remain absent. PR #8 remains draft and unmerged.

## [Fix] Surface checkout quote freshness after provider responses

1 January 2027. Fixed the remaining Surface checkout timestamp regression before any deploy of `9466e4f`. Quote freshness is now validated against current server time after the provider response, not the timestamp captured before the request. Serviceability evidence is validated against current server time after the serviceability request. Timestamp capture is request-local so concurrent quotes cannot overwrite each other. The original 15-minute TTL, cached quote timestamps, and fail-closed payment protection are unchanged. Focused tests cover an advancing clock, a delayed provider response, delayed serviceability, and concurrent quotes. Production runtime stays OFF. No deploy, activation, migration, order, or payment was performed. PR #8 remains draft and unmerged.

Files: `CHANGELOG.md`, `backend/services/delhivery-surface-checkout-provider.js`, `backend/test/surface-checkout-provider.test.js`.

Tests: focused Surface provider, production startup, fetch guard, restricted runtime, and fail-closed payment tests `node --test` 41 pass / 0 fail. Full backend MySQL/MariaDB suites are the GitHub CI check after push.

Prior behavior verified: missing `quoted_at` still uses the trusted server receipt timestamp. Cached quotes keep their original timestamp. Stale and future provider timestamps are still rejected. Restricted live quote failure still blocks payment. Legacy checkout for other customers remains in place.

Remaining risks: restricted live checkout stays OFF until a later owner runtime activation. Creating an order or initiating Razorpay payment still needs explicit owner approval.

Deployment status: deployed as `b0362f5e6717f67170d04c0bdcb83e2c0d3b6590` at `/opt/goldencreation/releases/20270101T114928Z`. Restricted pilot runtime remains OFF. Global checkout shipping remains OFF. PR #8 remains draft and unmerged.

## [Fix] Restricted live checkout quote timestamp and fail-closed shipping

1 January 2027. Fixed the restricted live checkout activation failure. A fresh successful Delhivery charge response that has no `quoted_at` now uses the trusted server receipt timestamp, and the 15-minute TTL is preserved from that original time. Cached quotes keep their original timestamp and are never refreshed. When restricted live shipping is active and the quote fails, checkout, order creation, and payment are blocked. Checkout no longer falls back to ₹0 shipping. Customers see "Unable to calculate shipping charges. Please try again." Focused tests cover missing timestamps, expired quotes, provider failures, and payable mismatches. The ₹99 contribution policy, 20 kg limit, packaging allowance, and legacy checkout for other customers are unchanged. Production runtime stays OFF. No deploy, activation, migration, order, or payment was performed. PR #8 remains draft and unmerged.

Files: `CHANGELOG.md`, `backend/controllers/checkout.controller.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-quote.js`, `backend/services/delhivery-shipping-policy.js`, `backend/services/delhivery-surface-checkout-provider.js`, `backend/test/checkout-delhivery-zero-shipping-guard.test.js`, `backend/test/checkout-shipping-pilot-runtime.test.js`, `backend/test/surface-checkout-provider.test.js`, `frontend/src/lib/checkoutTotals.js`, `frontend/src/pages/ConnectedCheckout.jsx`, `frontend/test/checkout-shipping-pilot.test.js`, `frontend/test/checkout-totals.test.js`.

Tests: focused restricted runtime, Surface provider, missing/cached/stale timestamps, live quote failure, payable lock, Razorpay paise, production startup, fetch guard, F81, weight limit, packaging allowance, checkout totals, private preview, and storefront checkout tests `node --test` 83 backend pass / 0 fail and 8 frontend pass / 0 fail. Full backend MySQL/MariaDB suites are the GitHub CI check after push.

Prior behavior verified: with the restricted runtime OFF, customer 161 and every other customer still receive closed-gate checkout at ₹99 below ₹1,000 and free Standard from ₹1,000. Unrelated customers stay on legacy checkout after a later runtime opens. Kill switch still returns the pilot cart to legacy checkout. Contribution, 20 kg, and packaging allowance tests passed.

Remaining risks: this commit is not deployed. Restricted live checkout stays OFF until a separately approved deploy and a later owner runtime activation. A later production quote still needs a fresh successful Delhivery response. Creating an order or initiating Razorpay payment still needs explicit owner approval.

Deployment status: live SHA remains `3a6a500a0b732cfd651603841f99890e6a662670`. Restricted pilot runtime remains OFF. Global checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [Activation] Restricted checkout shipping for customer 161

1 January 2027. Owner-approved restricted runtime activation for customer 161 and SKU 17804 only. Environment configuration was backed up. `DELHIVERY_CHECKOUT_SHIPPING_PILOT_RUNTIME_ENABLED` was set to true while `DELHIVERY_CHECKOUT_ENABLED` stayed false. The kill switch remained available. The API was restarted. Live checkout verification failed because the Delhivery charge response had no `quoted_at`. Customer 161 / SKU 17804 then received shipping ₹0.00 and total ₹7.00. Other customers stayed on legacy checkout. The pre-activation environment was restored and the API was restarted. Customer 161 returned to legacy checkout at ₹106.00 / 10600 paise. No order was created and no payment was initiated. Historical records were unchanged. PR #8 remains draft and unmerged.

Files: `CHANGELOG.md`, `outputs/delhivery-shipping/CHECKOUT-RESTRICTED-LIVE-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production health, env backup checksums, restricted runtime registration, customer 161 live quote, customer 166 and other-SKU legacy quotes, private preview after restore, restored legacy ₹106 checkout, and operational snapshot comparison. No local code tests were rerun because no source change was made.

Prior behavior verified: after restore, closed-gate checkout still bills ₹99 below ₹1,000. Customer 161 / SKU 17804 is `legacy_flat` at ₹99, total ₹106. Private preview still quotes ₹42.01 to PIN 122001. Pickup, NDR, finance runtime and Android remain OFF/HOLD.

Remaining risks: restricted live checkout cannot be activated until production quotes include `quoted_at` or the Surface provider can accept a charge response without that field. A failed live quote currently bills ₹0.00 and can be treated as payable legacy checkout. Creating an order or initiating Razorpay payment still needs explicit owner approval.

Deployment status: live SHA remains `3a6a500a0b732cfd651603841f99890e6a662670`. Restricted pilot runtime is OFF after restore. Global checkout shipping remains OFF. Report: `outputs/delhivery-shipping/CHECKOUT-RESTRICTED-LIVE-RUNTIME-ACTIVATION-REPORT.md`.

## [Deploy] Restricted live checkout for customer 161

1 January 2027. Owner-approved SHA-direct deploy of `3a6a500a0b732cfd651603841f99890e6a662670` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53128776420` was successful. No pending production migration was applied. Global checkout shipping remains OFF. Restricted pilot runtime remains OFF. Approved test customer ID 161 and SKU 17804 were preserved. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, finance records, packing row 11 for order 135, order 108 and order 134 were unchanged. PR #8 remains draft and unmerged. No order was created and no payment was initiated. Live checkout shipping was not activated.

Files: no additional source files. Production used the approved commit. Report: `outputs/delhivery-shipping/CHECKOUT-RESTRICTED-LIVE-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1720 tests, 1639 pass, 0 fail, 81 skip. Storefront deploy tests 34/34. Post-deploy health, 2-decimal storefront bundle, payable lock 409 `CHECKOUT_PAYABLE_CHANGED`, simulated kill switch, unauthorized payment-preview 401s, unauthorized customer 166 with 0 provider calls, authorized customer 161 destination serviceability for PIN 122001, fresh 15-minute quote, private preview total ₹49.01 / 4901 paise, closed-gate billing for customer 161 at ₹106 / 10600, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99, total ₹106, with no courier charge. Unauthenticated public quote remains 401. Cart, checkout and the private pilot page redirect unsigned visitors to login. Shipping Policy still shows ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Order Detail packing for shipment 11 remains 25000 g.

Remaining risks: restricted runtime activation still needs separate owner approval. Authenticated customer 161 browser click-through still needs that session. `PEN-BOX-001` remains unverified. Custom allowance save still needs a separately approved migration. Creating an order or initiating Razorpay payment still needs explicit owner approval. Code rollback does not restore the database.

Deployment status: deployed as `3a6a500a0b732cfd651603841f99890e6a662670` at `/opt/goldencreation/releases/20270101T111521Z`. Rollback release `/opt/goldencreation/releases/20270101T103749Z` SHA `7f02c0f06b298393e509f36da3abca5aa7f76c81`. Checkout shipping remains OFF. Restricted pilot runtime remains OFF. Private pilot customer ID remains 161. Allowance columns remain absent. PR #8 remains draft and unmerged.

## [Release] Restricted live checkout for customer 161

1 January 2027. Owner-approved commit, push, and GitHub CI for restricted live checkout implementation. Pilot scope remains customer 161 and SKU 17804 only. Checkout and payment display exact currency amounts to 2 decimal places. A later restricted runtime can use a fresh Delhivery quote whose server total matches the Razorpay paise amount. If the kill switch closes during payment, the confirmed payable amount is compared with the rebuilt server quote and a mismatch fails closed with `CHECKOUT_PAYABLE_CHANGED` instead of silently charging the new total. An already-created Razorpay order still verifies against the stored order amount. Global shipping and the restricted pilot remain OFF. No production deploy, migration, runtime activation, order, or payment was performed.

Files: `CHANGELOG.md`, `backend/server.js`, `backend/controllers/checkout.controller.js`, `backend/services/checkout-totals.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-quote.js`, `backend/services/delhivery-checkout-shipping-pilot-runtime.js`, `backend/services/delhivery-shipping-policy.js`, `backend/services/delhivery-surface-checkout-provider.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `backend/test/checkout-shipping-pilot-runtime.test.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `backend/test/checkout-totals.test.js`, `frontend/src/components/PriceOffer.jsx`, `frontend/src/context/AppContext.jsx`, `frontend/src/lib/api.js`, `frontend/src/pages/CheckoutShippingPilot.jsx`, `frontend/src/pages/ConnectedCart.jsx`, `frontend/src/pages/ConnectedCheckout.jsx`, `frontend/src/pages/OrderSuccess.jsx`, `frontend/test/checkout-shipping-pilot.test.js`.

Tests: focused restricted runtime, live quote, Razorpay paise, kill switch, payable-change lock, unrelated-customer legacy checkout, quote freshness, serviceability, production startup, Surface provider, F81, weight limit, packaging allowance, commercial snapshot, and checkout totals `node --test` 81 pass / 0 fail. Storefront lint passed with the existing Profile warning and 0 errors. Storefront tests 34 pass / 0 fail. Completed local checkout tests were reused where the payable-lock change did not require a rerun. Full backend MySQL/MariaDB suites are the GitHub CI check after push.

Prior behavior verified: with the restricted runtime OFF, customer 161 and every other customer still receive closed-gate checkout at ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99, total ₹106. Source activation and execution constants remain false. Catalog prices keep the existing whole-rupee display. Razorpay verification and webhook recovery still use stored order amounts after a Razorpay order exists.

Remaining risks: this commit is not deployed. Restricted live checkout stays OFF until a separately approved deploy and a later owner runtime activation. Creating an order or initiating Razorpay payment still needs explicit owner approval. After a later deploy, checkout clients must send the confirmed payable amount or payment fails closed. `PEN-BOX-001` remains unverified. Custom allowance save still needs a separately approved migration.

Deployment status: release candidate for GitHub CI only after push. Live SHA remains `7f02c0f06b298393e509f36da3abca5aa7f76c81`. Restricted pilot runtime remains OFF. Global checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [Local] Restricted live checkout preparation for customer 161

1 January 2027. Recorded successful authenticated payment preview UAT. Prepared restricted live checkout activation for customer 161 and SKU 17804 only. Checkout and payment now display exact currency amounts to 2 decimal places. Focused tests confirm that a later restricted runtime can use a fresh Delhivery quote whose server total matches the Razorpay paise amount. Unrelated customers stay on legacy checkout. An immediate kill switch closes the restricted pilot without a code redeploy. Global shipping remains OFF. No production deploy, runtime activation, order, or payment was performed.

Files: `CHANGELOG.md`, `backend/server.js`, `backend/controllers/checkout.controller.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-quote.js`, `backend/services/delhivery-checkout-shipping-pilot-runtime.js`, `backend/services/delhivery-shipping-policy.js`, `backend/services/delhivery-surface-checkout-provider.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `backend/test/checkout-shipping-pilot-runtime.test.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `frontend/src/components/PriceOffer.jsx`, `frontend/src/lib/api.js`, `frontend/src/pages/CheckoutShippingPilot.jsx`, `frontend/src/pages/ConnectedCart.jsx`, `frontend/src/pages/ConnectedCheckout.jsx`, `frontend/src/pages/OrderSuccess.jsx`, `frontend/test/checkout-shipping-pilot.test.js`.

Tests: focused restricted runtime, live quote, Razorpay paise, kill switch, unrelated-customer legacy checkout, quote freshness, serviceability, production startup, Surface provider, F81, weight limit, packaging allowance, and commercial snapshot `node --test` 72 pass / 0 fail. Storefront pilot and checkout totals tests 5 pass / 0 fail. Storefront lint on the edited checkout files passed. Full backend MySQL/MariaDB suites were not restarted.

Prior behavior verified: with the restricted runtime OFF, customer 161 and every other customer still receive closed-gate checkout at ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99, total ₹106. Source activation and execution constants remain false. `DELHIVERY_CHECKOUT_ENABLED` remains the global checkout flag and stays unused by this preparation. Catalog prices keep the existing whole-rupee display.

Remaining risks: this local code is not committed, pushed, or deployed. Restricted live checkout stays OFF until a separately approved deploy and a later owner runtime activation. Creating an order or initiating Razorpay payment still needs explicit owner approval. `PEN-BOX-001` remains unverified. Custom allowance save still needs a separately approved migration.

Deployment status: local preparation only. Live SHA remains `7f02c0f06b298393e509f36da3abca5aa7f76c81`. Restricted pilot runtime remains OFF. Global checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [UAT] Authenticated payment preview for customer 161

1 January 2027. Owner-confirmed authenticated browser UAT of the private payment preview succeeded on live SHA `7f02c0f06b298393e509f36da3abca5aa7f76c81`. The preview showed destination serviceability, a fresh quote, server totals and the Razorpay payable amount without creating an order or initiating payment. Global checkout shipping remained OFF. Pickup, NDR, finance runtime and Android remained OFF/HOLD. Historical records were unchanged.

Files: no source files. This records the completed UAT against the deployed payment-pilot SHA.

Tests: owner-confirmed authenticated browser UAT. Production read-only payment preview previously returned destination PIN 122001 serviceable, a fresh 15-minute quote, merchandise ₹7.00, customer shipping ₹42.01, server total ₹49.01 and Razorpay 4901 paise. Closed-gate checkout for the same cart remained ₹106.00 / 10600 paise.

Prior behavior verified: unauthorized payment-preview requests remained blocked. Other customers remained on existing checkout. No order was created and no payment was initiated.

Remaining risks: checkout and payment previously displayed whole-rupee amounts, so ₹49.01 could appear as ₹49. Restricted live checkout is not activated. Order creation and Razorpay payment still need explicit owner approval.

Deployment status: UAT recorded against live SHA `7f02c0f06b298393e509f36da3abca5aa7f76c81`. Checkout shipping remains OFF. PR #8 remains draft and unmerged.

## [Deploy] Controlled checkout payment pilot for customer 161

1 January 2027. Owner-approved SHA-direct deploy of `7f02c0f06b298393e509f36da3abca5aa7f76c81` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53125582676` was successful. No pending production migration was applied. Global checkout shipping remains OFF. Approved test customer ID 161 and SKU 17804 were preserved. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, finance records, packing row 11 for order 135, order 108 and order 134 were unchanged. PR #8 remains draft and unmerged. No order was created and no payment was initiated. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow. `CHANGELOG.md` records the deploy.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1711 tests, 1630 pass, 0 fail, 81 skip. Storefront deploy tests 32/32. Post-deploy health, unauthorized payment-preview 401s, unauthorized customer 166 with 0 provider calls, authorized customer 161 destination serviceability for PIN 122001, fresh 15-minute quote, server total ₹49.01, Razorpay payable 4901 paise, closed-gate billing, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99, total ₹106, with no courier charge. Unauthenticated public quote remains 401. Cart, checkout and the private pilot page redirect unsigned visitors to login. Shipping Policy still shows ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Order Detail packing for shipment 11 remains 25000 g.

Remaining risks: authenticated payment preview UAT is now recorded as successful. `PEN-BOX-001` remains unverified. Custom allowance save still needs a separately approved migration. Creating an order or initiating Razorpay payment still needs explicit owner approval. Live checkout shipping stays OFF until separate owner approval. Code rollback does not restore the database.

Deployment status: deployed as `7f02c0f06b298393e509f36da3abca5aa7f76c81` at `/opt/goldencreation/releases/20270101T103749Z`. Rollback release `/opt/goldencreation/releases/20270101T100329Z` SHA `ece229be0bae44fdcec7920a481fdd0bde81ee41`. Checkout shipping remains OFF. Private pilot customer ID remains 161. Allowance columns remain absent. PR #8 remains draft and unmerged.

## [Release] Controlled checkout payment pilot for customer 161

1 January 2027. Finalized the controlled checkout payment pilot restricted to customer 161 and SKU 17804. Authenticated browser UAT remains recorded as successful, and the packaging underestimation warning remains resolved. The private payment preview now verifies destination serviceability, quote freshness, server-calculated customer shipping, checkout totals and Razorpay paise without creating an order or initiating payment. The live checkout payment path now keeps the volumetric divisor on the quote so fingerprint revalidation can succeed, and Razorpay plus COD payment checks compare server totals. Missing destination serviceability, a stale quote or stale serviceability evidence, and a mismatched payable amount fail closed. Duplicate checkout keys and already-paid Razorpay captures remain protected. If source checkout shipping gates later open, live shipping stays limited to customer 161 and SKU 17804 so every other customer remains on existing checkout. Global checkout shipping remains OFF. No production deploy, migration, activation, order or payment was performed.

Files: `CHANGELOG.md`, `backend/services/delhivery-checkout-shipping-pilot-preview.js`, `backend/services/delhivery-checkout-shipping-pilot-quote.js`, `backend/services/delhivery-checkout-shipping-pilot-scope.js`, `backend/services/commerce.service.js`, `backend/controllers/checkout.controller.js`, `backend/controllers/order.controller.js`, `backend/routes/checkout.routes.js`, `backend/routes/customer.routes.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `backend/test/checkout-shipping-pilot-quote.test.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `frontend/src/pages/CheckoutShippingPilot.jsx`, `frontend/src/lib/api.js`, `frontend/test/checkout-shipping-pilot.test.js`.

Tests: focused backend pilot scope, quote, quote-only registration, payment preview, destination serviceability, quote expiry, live payment-path totals and fingerprint revalidation `node --test` 22 pass / 0 fail. Reused checkout attempt duplicate-prevention tests 9 pass / 0 fail, captured-payment duplicate tests 7 pass / 0 fail, and Surface payment/serviceability tests 8 pass / 0 fail. Storefront pilot page test 1 pass / 0 fail. Storefront lint on the edited pilot files passed. Full backend MySQL/MariaDB suites were not restarted. GitHub CI on the pushed release commit is the remaining full-suite check.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99, total ₹106. Unauthorized customers cannot request the private payment preview. Activation and execution constants remain false. Public Surface checkout registration stays withheld.

Remaining risks: creating an order or initiating Razorpay payment still needs explicit owner approval. `PEN-BOX-001` remains unverified. Custom allowance save still needs a separately approved migration. Live checkout shipping stays OFF.

Deployment status: later deployed as SHA `7f02c0f06b298393e509f36da3abca5aa7f76c81`. Checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [Deploy] Checkout packaging weight allowance

1 January 2027. Owner-approved SHA-direct deploy of `ece229be0bae44fdcec7920a481fdd0bde81ee41` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53117335267` was successful. The packaging allowance settings migration was not applied. Live defaults remain 10% of total product weight with a 50 gram minimum, because missing `payment_settings` columns resolve to those code defaults. Global checkout shipping remains OFF. Approved test customer ID 161 was preserved. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, finance records, packing row 11 for order 135, order 108 and order 134 were unchanged. PR #8 remains draft and unmerged. No order was created and no payment was initiated. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow. `CHANGELOG.md` records the deploy.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1707 tests, 1626 pass, 0 fail, 81 skip. Storefront deploy tests 32/32. Post-deploy health, unauthorized pilot 401s, unauthorized customer 166 with 0 provider calls, authorized customer 161 Surface ₹59.14 and Express ₹78.64 at 96 g chargeable weight, closed-gate billing, allowance defaults without migration, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99 with no courier charge. Unauthenticated public quote remains 401. Cart, checkout and the private pilot page redirect unsigned visitors to login. Shipping Policy still shows ₹99 Standard below ₹1,000 and free Standard from ₹1,000. Order Detail packing for shipment 11 remains 25000 g.

Remaining risks: unverified `PEN-BOX-001` with a 20 g pen now estimates packed weight 70 g and chargeable weight 96 g, while stored measured packed weight is 2,170 g. That underestimation must be reviewed before live checkout. Authenticated Shipping Settings click-through and customer 161 browser quote still need those sessions. Custom allowance save still needs a separately approved migration. Live checkout shipping stays OFF until separate owner approval. Code rollback does not restore the database.

Deployment status: deployed as `ece229be0bae44fdcec7920a481fdd0bde81ee41` at `/opt/goldencreation/releases/20270101T100329Z`. Rollback release `/opt/goldencreation/releases/20270101T084101Z` SHA `1415c2dc40ab8992238627e415f78ab085bba16f`. Checkout shipping remains OFF. Private pilot customer ID remains 161. Allowance columns remain absent. PR #8 remains draft and unmerged.

## [Release] Checkout packaging weight allowance

1 January 2027. Prepared the checkout packaging allowance implementation for GitHub release. Defaults remain 10% of total product weight with a 50 gram minimum. Verified measured packaging empty weight is used instead of the allowance and is never added twice. Checkout still quotes complete unverified packaging. Shipping Settings keeps Common packaging without reintroducing independent staff verification or a separate Packaging Master menu. The additive `payment_settings` migration was reviewed and rehearsed twice on isolated MySQL 8.0.46 `127.0.0.1:3308` and MariaDB 10.11 `127.0.0.1:3312`. Historical orders were unchanged. Live checkout shipping stays OFF. No production migration, deploy or activation was performed.

Files: `CHANGELOG.md`, `backend/services/checkout-packaging-allowance.js`, `backend/services/checkout-parcel.js`, `backend/services/packaging-master.js`, `backend/services/checkout-weight-limit.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-shipping-pilot-preview.js`, `backend/controllers/checkout.controller.js`, `backend/controllers/commerce-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/scripts/packaging-allowance-migration.sql`, `backend/test/checkout-packaging-allowance.test.js`, `backend/test/checkout-parcel.test.js`, `backend/test/checkout-weight-limit.test.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `saas-panel/src/pages/ShippingManagement.jsx`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/packagingMasterUi.test.js`, `frontend/src/pages/CheckoutShippingPilot.jsx`, `frontend/test/checkout-shipping-pilot.test.js`.

Tests: focused backend allowance, parcel, weight-limit and private preview `node --test` 36 pass / 0 fail. Storefront pilot page test 1 pass / 0 fail. Admin packaging UI tests 21 pass / 0 fail. Isolated migration rehearsal added `packaging_allowance_percent DECIMAL(5,2) NOT NULL DEFAULT 10.00` and `packaging_allowance_minimum_grams DECIMAL(10,3) NOT NULL DEFAULT 50.000`, left the second apply unchanged, and left isolated order fingerprints unchanged. Previous local lint and production builds were reused. Full backend MySQL/MariaDB suites were not restarted. GitHub CI on the pushed release commit is the remaining full-suite check.

Prior behavior verified: complete unverified packaging still quotes. Incomplete packaging still fails closed. Closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Exactly 20,000 g remains allowed. Order Detail packing and booking still use packed measurements. Activation and execution constants remain false.

Remaining risks: unverified `PEN-BOX-001` with a 20 g pen estimates packed weight 70 g and chargeable weight 96 g, while stored measured packed weight is 2,170 g. That underestimation must be reviewed before live checkout. Production custom allowance save needs a separately approved migration. Live checkout shipping stays OFF.

Deployment status: release candidate for GitHub CI only after push. Live SHA remains `1415c2dc40ab8992238627e415f78ab085bba16f`. Checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [Deploy] Quote-only Delhivery registration for private shipping pilot

1 January 2027. Owner-approved SHA-direct deploy of `1415c2dc40ab8992238627e415f78ab085bba16f` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53113623109` was successful. No production migration was applied. Global checkout shipping remains OFF. Approved test customer ID 161 was preserved. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, finance records, packing row 11 for order 135, order 108 and order 134 were unchanged. PR #8 remains draft and unmerged. No order was created and no payment was initiated. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1698 tests, 1617 pass, 0 fail, 81 skip. Storefront deploy tests 32/32. Post-deploy health, unauthorized pilot 401s, unauthorized customer 166 with 0 provider calls, authorized customer 161 Surface ₹228.27 and Express ₹356.64, closed-gate billing, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99 with no courier charge. Unauthenticated public quote remains 401. Cart, checkout and the private pilot page redirect unsigned visitors to login. Shipping Policy still shows ₹99 Standard below ₹1,000 and free Standard from ₹1,000.

Remaining risks: authenticated browser click-through of actual cart totals still needs the customer 161 session. `PEN-BOX-001` measurement status remains unverified. Live checkout shipping stays OFF until separate owner approval. Code rollback does not restore the database.

Deployment status: deployed as `1415c2dc40ab8992238627e415f78ab085bba16f` at `/opt/goldencreation/releases/20270101T084101Z`. Rollback release `/opt/goldencreation/releases/20270101T080919Z` SHA `7143993320a149e6356423575adfb7924ea4946c`. Checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [Release] Quote-only Delhivery registration for private shipping pilot

1 January 2027. Completed private quote-only Delhivery provider registration for approved customer ID 161. The private pilot route reuses the existing guarded live Delhivery quote adapter and can return Surface and Express quotes while global `DELHIVERY_CHECKOUT_ENABLED` remains false and source activation/execution flags remain false. Public checkout still withholds the Surface checkout provider. The private route keeps customer, SKU, rate-limit and fail-closed access checks, and unauthorized requests make zero provider calls. An authenticated storefront page at `/checkout/shipping-pilot` shows actual cart totals and a separate table of policy examples. The preview does not book shipments, create orders, initiate payments or request pickup. PR #8 remains draft and unmerged. No production deploy or activation was performed.

Files: `CHANGELOG.md`, `backend/server.js`, `backend/services/delhivery-checkout-shipping-pilot-quote.js`, `backend/controllers/checkout.controller.js`, `backend/test/checkout-shipping-pilot-quote.test.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `frontend/src/App.jsx`, `frontend/src/lib/api.js`, `frontend/src/pages/CheckoutShippingPilot.jsx`, `frontend/test/checkout-shipping-pilot.test.js`.

Tests: focused quote-only registration, private preview, unauthorized access, rate limit, closed-gate quote regression, production startup, guarded fetch and Surface provider source tests 52 pass / 0 fail. Storefront lint 0 errors / 1 pre-existing Profile warning. Storefront focused pilot page test 1 pass / 0 fail. Storefront production build passed. Full local backend MySQL/MariaDB suites were not restarted. GitHub CI on the pushed release commit is the remaining full-suite check.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public checkout quote path is unchanged. Activation and execution constants remain false. Unauthorized customer 166 still fails before any provider call.

Remaining risks: live production still runs SHA `7143993320a149e6356423575adfb7924ea4946c`, so the live HTTP pilot route cannot return courier quotes until this commit is deployed with owner approval. Authenticated browser click-through needs a later approved deploy and the customer 161 session. `PEN-BOX-001` measurement status remains unverified. Live checkout shipping stays OFF.

Deployment status: release candidate for GitHub CI only after push. Live SHA remains `7143993320a149e6356423575adfb7924ea4946c`. Checkout shipping remains OFF. Private pilot customer ID remains 161. PR #8 remains draft and unmerged.

## [Config] Private shipping quote pilot customer 161

1 January 2027. Owner-approved configuration of `DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID=161` on live SHA `7143993320a149e6356423575adfb7924ea4946c`. Environment files were backed up, only that one key was added, and `goldencreation-api` was restarted. Global checkout shipping remains OFF. Pickup, NDR, finance runtime and Android remain OFF/HOLD. Order 108 and all historical records were unchanged. No order was created and no payment was initiated.

Files: no source files. Production shared and live `.env` only.

Tests: unauthenticated pilot routes returned 401. Customer 166 was denied with `customer_not_authorized` and 0 provider calls. Customer 161 was authorized. Quote-only Surface ₹228.27 and Express ₹356.64 succeeded for SKU 17804 without booking. Public checkout for SKU 17804 remained `legacy_flat` at ₹99.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000. Health remained ok. Orders 120 / 178476.00 and payments 232 / 39556 were unchanged.

Remaining risks: the live API pilot route still has no registered checkout quote provider while `DELHIVERY_CHECKOUT_ENABLED=false` and source activation/execution stay false. Signed-in customer 161 can pass the access check, but the live HTTP route cannot yet return courier quotes until a quote-only provider is registered without opening global checkout shipping. Authenticated browser click-through needs the customer 161 session.

Deployment status: live SHA unchanged. Private pilot customer ID is 161. Checkout shipping remains OFF. PR #8 remains draft and unmerged.

## [Deploy] Private checkout shipping quote pilot for SKU 17804

1 January 2027. Owner-approved SHA-direct deploy of `7143993320a149e6356423575adfb7924ea4946c` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53109778885` was successful. No production migration was applied. Global checkout shipping remains OFF. `DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID` remains unset. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, finance records, packing row 11 for order 135, and order 134 were unchanged. PR #8 remains draft and unmerged. No order was created and no payment was initiated. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1694 tests, 1613 pass, 0 fail, 81 skip. Storefront deploy tests 31/31. Post-deploy health, unauthorized pilot 401s, unset-customer 403 without provider calls, closed-gate billing, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Public quote of SKU 17804 remains `legacy_flat` at ₹99. Unauthenticated public quote remains 401. Cart and checkout still redirect unsigned visitors to login.

Remaining risks: the approved test customer ID is still unset, so private live quotes stay blocked. `PEN-BOX-001` measurement status remains unverified. Authenticated cart and checkout click-through needs a customer session. Live checkout shipping stays OFF until separate owner approval. Code rollback does not restore the database.

Deployment status: deployed as `7143993320a149e6356423575adfb7924ea4946c` at `/opt/goldencreation/releases/20270101T080919Z`. Rollback release `/opt/goldencreation/releases/20270101T070434Z` SHA `3b698cafe4a22e5f031461f34624b7b4e2aab998`. Checkout shipping remains OFF. Private pilot customer ID remains unset.

## [Release] Private checkout shipping quote pilot for SKU 17804

1 January 2027. Finalized the private checkout shipping quote pilot for in-stock product 4260 / SKU 17804. Restricted live-quote scope accepts only that product and refuses SKU 30203, mixed carts, other products and bundles. Private quote testing at `/api/customer/checkout/pilot-quote` and `/api/checkout/pilot-quote` requires a signed-in customer, a server-side match to `DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID`, and a dedicated rate limit of 10 requests per 15 minutes. Unauthorized customers, unauthenticated requests, and an unset approved customer ID fail closed before any provider quote. Actual cart totals are calculated from stored catalog prices, quantity and server discounts. Simulated merchandise ₹999, ₹1000, ₹1001 and ₹2000 stay in a separate policy table and cannot replace the cart total. The preview uses stored product measurements 20 g and 14 × 1 × 1 cm, and stored `PEN-BOX-001` measurements inner 14 × 1.5 × 1.5 cm, outer 20 × 6 × 4 cm and empty weight 2150 g. Public checkout, Razorpay order creation and payment verification stay on the existing closed-gate path. The preview does not create orders or initiate payments. Global live checkout shipping stays OFF. PR #8 remains draft and unmerged. No production deploy or activation was performed.

Files: `CHANGELOG.md`, `backend/middleware/rate-limit.js`, `backend/services/delhivery-checkout-shipping-pilot-scope.js`, `backend/services/delhivery-checkout-shipping-pilot-preview.js`, `backend/services/delhivery-shipping-policy.js`, `backend/services/commerce.service.js`, `backend/controllers/checkout.controller.js`, `backend/routes/checkout.routes.js`, `backend/routes/customer.routes.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `backend/test/checkout-shipping-pilot-preview.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`.

Tests: focused pilot scope, private preview, unauthorized access, rate limit, closed-gate quote regression, B75 and runtime-safety tests 33 pass / 0 fail. Admin lint on the updated Delhivery Management page reported 0 errors and 1 pre-existing hook warning. Previously completed packaging, contribution, 20 kg, live-quote preview, F81 and B108–B112 results were reused. Full local backend MySQL/MariaDB suites were not restarted. GitHub CI on the pushed release commit is the remaining full-suite check.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Incomplete-measurement carts can still quote legacy shipping. Public quote and Razorpay routes are unchanged. Activation and execution constants remain false.

Remaining risks: `PEN-BOX-001` measurement status remains unverified, although stored complete measurements were used. Empty weight 2150 g still dominates parcel weight. The approved test customer ID must be set in `DELHIVERY_CHECKOUT_SHIPPING_PILOT_CUSTOMER_ID` before a later approved deploy can run private quotes. Live checkout shipping stays OFF until separate owner approval.

Deployment status: release candidate for GitHub CI only after push. Live SHA remains `3b698cafe4a22e5f031461f34624b7b4e2aab998`. Checkout shipping remains OFF. PR #8 remains draft and unmerged.

## [Read-only] Live Delhivery shipping charge preview

1 January 2027. Ran a production read-only shipping charge preview on live SHA `3b698cafe4a22e5f031461f34624b7b4e2aab998` for in-stock product 4260 / SKU 17804. Catalog weight is 20 g and dimensions are 14 × 1 × 1 cm. Quantity 1 fits active `PEN-BOX-001`. Actual parcel weight is 2170 g, volumetric weight is 96 g, chargeable weight is 2170 g. Prepaid Surface to PIN 711106 is GST-inclusive ₹228.27. Prepaid Express is GST-inclusive ₹356.64. Merchandise ₹999 and ₹1000 keep the customer paying the full shipping charge. Merchandise ₹1001 and ₹2000 apply Golden Creation contribution ₹99.00. Closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Checkout shipping, pickup, finance runtime and NDR stayed OFF. No order, payment or catalog write was performed.

Files: `CHANGELOG.md`, `outputs/delhivery-shipping/LIVE-SHIPPING-CHARGE-PREVIEW-4260.md`.

Tests: no unrelated suites were rerun. Production evaluation used the live release services, stored measurements, and read-only Delhivery serviceability and charge quotes.

Prior behavior verified: live SHA remains `3b698cafe4a22e5f031461f34624b7b4e2aab998`. Orders 120 / 178476.00 and order 134 remain unchanged. `DELHIVERY_CHECKOUT_ENABLED=false`.

Remaining risks: `PEN-BOX-001` empty weight 2150 g still dominates parcel weight. Product 5173 remains out of stock. Live checkout shipping stays OFF until separate owner approval.

Deployment status: read-only. Live checkout shipping was not activated.

## [Deploy] Strict 20 kg checkout shipping weight limit

1 January 2027. Owner-approved SHA-direct deploy of `3b698cafe4a22e5f031461f34624b7b4e2aab998` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53103642438` was successful. No production migration was applied. Checkout shipping activation and execution remain false. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, packing row 11 for order 135, and the six stored finance batches were unchanged. PR #8 remains draft and unmerged. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1687 tests, 1606 pass, 0 fail, 81 skip. Storefront deploy tests 31/31. Post-deploy health, closed-gate billing, 20 kg weight preview, payment-preview overweight rejection, quantity-reduction restore, missing-measurement non-zero handling, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Incomplete-measurement carts can still quote legacy shipping. Order 134 remains Processing / Full Online / 2000.00 / shipping 0.00.

Remaining risks: authenticated cart and checkout click-through needs a customer session. Live COD and Razorpay orders were not placed. While shipping gates stay OFF, carts that cannot be fully weighed can still check out unless known catalog weight already exceeds 20 kg. Production still has incomplete catalog measurements and a small active `PEN-BOX-001`. Code rollback does not restore the database.

Deployment status: deployed as `3b698cafe4a22e5f031461f34624b7b4e2aab998` at `/opt/goldencreation/releases/20270101T070434Z`. Rollback release `/opt/goldencreation/releases/20270101T051503Z` SHA `34ce2a696ccd40f611ba16d7576f86f9f3b666ac`. Checkout shipping remains OFF.

## [Release] Strict 20 kg checkout shipping weight limit

1 January 2027. Prepared a checkout shipping weight limit of 20 kg / 20000 g for GitHub release. When catalog and packaging measurements are complete, chargeable weight includes every product quantity and packaging and uses the greater of actual and volumetric weight. Exactly 20000 g is allowed. Above 20000 g is blocked across quote, payment preview, Full COD, Full Online, Partial COD, Razorpay order creation and direct order insert. Reducing quantity restores eligibility. Missing measurements are never treated as zero. Closed-gate / legacy checkout is not blocked solely because product, variant or packaging measurements are incomplete, or because the active box does not fit. Known overweight carts stay blocked even when packaging cannot be confirmed. Cart and checkout show live weight validation, revalidate after quantity changes, and disable Proceed to Checkout, Continue to Payment and Place Order only for overweight carts. Client weight claims and parcel splitting cannot bypass the cart total. The approved ₹99 contribution rule is unchanged. Historical orders were not modified. Production checkout shipping gates remain OFF. No deployment was performed.

Files: `CHANGELOG.md`, `backend/services/checkout-weight-limit.js`, `backend/services/commerce.service.js`, `backend/controllers/checkout.controller.js`, `backend/routes/checkout.routes.js`, `backend/routes/customer.routes.js`, `backend/test/checkout-weight-limit.test.js`, `backend/test/checkout-quote-regression.test.js`, `backend/test/order-insert-compatibility.test.js`, `backend/test/shipment-update-permission.test.js`, `frontend/src/lib/checkoutWeightLimit.js`, `frontend/src/lib/api.js`, `frontend/src/pages/ConnectedCart.jsx`, `frontend/src/pages/ConnectedCheckout.jsx`, `frontend/test/checkout-weight-limit.test.js`.

Tests: focused backend weight-limit, parcel, auto-selection, closed-gate quote regression, order insert and shipment-permission tests 45 pass / 0 fail. Storefront tests 31 pass / 0 fail. Storefront lint 0 errors / 1 pre-existing Profile warning. Storefront production build passed. Full backend MySQL/MariaDB suites were not restarted.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Incomplete-measurement carts can still quote legacy shipping. Checkout shipping activation and execution remain false.

Remaining risks: while shipping gates stay OFF, carts that cannot be fully weighed are not treated as 0 g, but they can still check out unless known catalog weight already exceeds 20 kg. Production still has incomplete catalog measurements and a small active `PEN-BOX-001`. Live checkout shipping activation still requires complete measurements. Browser click-through needs a local API. Full local backend suites were not rerun.

Deployment status: GitHub release candidate only after CI. Live SHA remains `34ce2a696ccd40f611ba16d7576f86f9f3b666ac`. Checkout shipping activation and execution remain false. PR #8 remains draft and unmerged.

## [Read-only] Product 5173 checkout shipping pilot preflight

1 January 2027. Ran a production read-only checkout shipping pilot preflight for product 5173 / SKU 30203 on live SHA `34ce2a696ccd40f611ba16d7576f86f9f3b666ac`. Saved catalog weight is 215 g and dimensions are 14 × 1.5 × 1.5 cm. `PEN-BOX-001` is active with inner 14 × 1.5 × 1.5 cm, outer 20 × 6 × 4 cm and empty weight 2150 g. Quantity 1 physically fits. Actual parcel weight is 2365 g, volumetric weight is 96 g, chargeable weight is 2365 g. Production prepaid Surface quote to PIN 711106 is ₹228.27. Merchandise ₹1000 customer shipping ₹228.27 and Golden Creation contribution ₹0.00. Merchandise ₹2000 customer shipping ₹129.27 and Golden Creation contribution ₹99.00. Closed-gate checkout still bills ₹0 from ₹1,000. Checkout shipping, pickup, finance runtime and NDR stayed OFF. No order, payment or catalog write was performed.

Files: `CHANGELOG.md`, `outputs/delhivery-shipping/PRODUCT-5173-CHECKOUT-PILOT-PREFLIGHT.md`.

Tests: no unrelated suites were rerun. Production evaluation used the live release services, stored measurements, and read-only Delhivery serviceability and charge quotes.

Prior behavior verified: live SHA remains `34ce2a696ccd40f611ba16d7576f86f9f3b666ac`. Orders 120 / 178476.00, payments 232 / 39556, and order 134 remain unchanged. `DELHIVERY_CHECKOUT_ENABLED=false`. Activation and execution constants remain false.

Remaining risks: `PEN-BOX-001` empty weight 2150 g needs owner confirmation before activation. Inner box equals product dimensions with no spare clearance. Packaging measurement status remains unverified. Live checkout shipping stays OFF until separate owner approval.

Deployment status: read-only. Live checkout shipping was not activated.

## [Deploy] Simplified packaging and checkout shipping code deployment

1 January 2027. Owner-approved SHA-direct deploy of `34ce2a696ccd40f611ba16d7576f86f9f3b666ac` using `/opt/goldencreation/deploy.sh`. GitHub CI run `53092124605` was successful. No production migration was applied. Checkout shipping activation and execution remain false. Pickup, official finance runtime, NDR and Android remain OFF/HOLD. Historical orders, packing row 11 for order 135, and the six stored finance batches were unchanged. PR #8 remains draft and unmerged. Live checkout shipping was not activated.

Files: no additional source files. Production used the existing SHA-direct release workflow.

Tests: GitHub CI on the deployed SHA succeeded. Production `deploy.sh` isolated tests 1678 tests, 1597 pass, 0 fail, 81 skip. Storefront deploy tests 28/28. Post-deploy health, closed-gate billing, packaging and packing authentication, unchanged schema fingerprint, operational fingerprints, and protected records passed.

Prior behavior verified: closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Order 134 remains Processing / Full Online / 2000.00 / shipping 0.00.

Remaining risks: production still has no complete active common packaging. Product 5173 dimensions remain NULL. Authenticated Shipping Settings and Order Detail packing click-through need an admin session. Code rollback does not restore the database.

Deployment status: deployed as `34ce2a696ccd40f611ba16d7576f86f9f3b666ac` at `/opt/goldencreation/releases/20270101T051503Z`. Rollback release `/opt/goldencreation/releases/20261231T145631Z` SHA `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Checkout shipping remains OFF.

## [Release] Simplified packaging and checkout shipping prepared for GitHub CI

1 January 2027. Prepared the accumulated checkout shipping and simplified packaging work for GitHub release on `release/step49-inventory-g1`. Removed the standalone Packaging Master menu and moved common packaging configuration into Shipping Settings. Checkout automatically selects the smallest suitable active box from stored product dimensions, weight and quantity. Mixed-cart quantity fit now fails closed when any SKU exceeds that box's empty-box quantity capacity. Manual per-product packaging assignment and the separate verification step are no longer required. Existing packaging tables, records, measurement history and audit history were kept. Parcel actual weight remains catalog item weight times quantity plus packaging empty weight; chargeable weight is the greater of actual and volumetric weight from the selected box outer dimensions. Confirmed contribution remains merchandise `<= ₹1000` customer pays the full verified charge, merchandise `> ₹1000` Golden Creation contributes `min(99, charge)`. Closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000. Production checkout shipping activation and execution remain false. Historical orders, including order 134, were not changed. PR #8 stays draft and unmerged. No production deploy or shipping activation was performed.

Files: `CHANGELOG.md`, `backend/controllers/commerce-admin.controller.js`, `backend/scripts/export-measurement-audit-workbook.mjs`, `backend/services/catalog-measurement-audit.js`, `backend/services/checkout-parcel.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-quote.js`, `backend/services/delhivery-checkout-shipping-pilot-scope.js`, `backend/services/delhivery-quote-readiness.js`, `backend/services/delhivery-shipping-policy.js`, `backend/services/packaging-eligibility.js`, `backend/services/packaging-master-write.js`, `backend/services/packaging-master.js`, `backend/services/packaging-measurement-workbook.js`, `backend/services/packaging-readiness.js`, `backend/test/catalog-measurement-audit.test.js`, `backend/test/checkout-commercial-snapshot.test.js`, `backend/test/checkout-delhivery-fetch.test.js`, `backend/test/checkout-parcel.test.js`, `backend/test/checkout-production-startup.test.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `backend/test/courier-expenses.test.js`, `backend/test/delhivery-admin-workflow-b75.test.js`, `backend/test/delhivery-checkout-pricing-f81a.test.js`, `backend/test/delhivery-checkout-quote.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-notification-outbox-migration-f77.test.js`, `backend/test/delhivery-operational-closure-b108-b112.test.js`, `backend/test/delhivery-operational-completion.test.js`, `backend/test/delhivery-policy.test.js`, `backend/test/delhivery-release-candidate-b108-b112.test.js`, `backend/test/packaging-auto-selection.test.js`, `backend/test/packaging-eligibility.test.js`, `backend/test/packaging-master-http.test.js`, `backend/test/packaging-master-write.test.js`, `backend/test/packaging-master.test.js`, `backend/test/packaging-readiness.test.js`, `backend/test/shipping-contribution.test.js`, `backend/test/shipping-policy-confirmed.test.js`, `backend/test/surface-checkout-provider.test.js`, `frontend/src/pages/PolicyPage.jsx`, `frontend/test/announcement-bar.test.js`, `saas-panel/src/App.jsx`, `saas-panel/src/components/Sidebar.jsx`, `saas-panel/src/components/packaging/PackagingMasterPanel.jsx`, `saas-panel/src/lib/packagingMasterUi.js`, `saas-panel/src/lib/packagingMasterUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `saas-panel/src/pages/PaymentIntegrations.jsx`, `saas-panel/src/pages/ShippingManagement.jsx`.

Tests: reused focused backend packaging, auto-selection, checkout quote, payment revalidation, confirmed policy, F81 and packaging RBAC 143 pass / 0 fail. After the mixed-cart quantity-fit correction, focused auto-selection, eligibility, parcel weight and confirmed contribution tests 34 pass / 0 fail. Admin tests 147 pass / 0 fail. Admin lint 0 errors / 31 pre-existing warnings. Admin production build passed. Full local backend suites were not restarted. GitHub CI on `1502bfa47750b61e2977f8e36559cf16f7ebc842` failed one backend assertion: B75 still expected the previous Delhivery Management packaging sentence. That source assertion was updated to the new Shipping Settings copy. Focused B75 then passed 4 / 0.

Prior behavior verified: checkout shipping activation and execution remain false. Order Detail packing is unchanged. Closed-gate billing remains ₹99 below ₹1,000 and free Standard from ₹1,000.

Remaining risks: production still has no complete active common packaging. Product 5173 dimensions remain NULL. Mixed-cart fit uses per-SKU empty-box quantity plus total inner volume. Isolated MariaDB full suite remains incomplete. GitHub CI must succeed before any later deploy approval.

Deployment status: GitHub release candidate only. Live SHA remains `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Checkout shipping activation and execution remain false. PR #8 remains draft and unmerged.

## [Preparation] Product 5173 checkout shipping pilot scope

31 December 2026. Prepared a server-controlled checkout shipping pilot restricted to product 5173 / SKU 30203. Reused Packaging Master draft, measurement, independent verification, activation and eligibility assignment. Live commercial quotes remain impossible while source gates stay OFF. After a later activation, live quotes apply only to a cart containing only product 5173. Mixed carts, other products and bundles stay on closed-gate billing. Product 5173 still has catalog weight 215 g and dimensions NULL. Measurements and packaging were not invented. Historical order 134 was not changed. Local shipping copy continues to match active closed-gate billing of ₹99 below ₹1,000 and free Standard delivery from ₹1,000. F77 MariaDB authentication now accepts GitHub CI isolated `gc_ci` credentials from the existing environment without embedding secrets. Production checkout shipping, pickup, finance runtime, NDR and Android remain OFF/HOLD. No commit, push, deploy or activation was performed.

Files: `CHANGELOG.md`, `backend/services/delhivery-checkout-shipping-pilot-scope.js`, `backend/services/commerce.service.js`, `backend/services/delhivery-checkout-quote.js`, `backend/services/delhivery-shipping-policy.js`, `backend/test/checkout-shipping-pilot-scope.test.js`, `backend/test/delhivery-notification-outbox-migration-f77.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `outputs/delhivery-shipping/PRODUCT-5173-CHECKOUT-PILOT-PREPARATION.md`.

Tests: focused pilot-scope, measurement, parcel, packaging, confirmed policy and F81 `node --test` 40 pass / 0 fail; F77 with isolated MariaDB client 3 pass / 0 fail; F77 without `GC_MARIADB_BIN` 2 pass / 0 fail / 1 skip, matching GitHub CI. Frontend shipping-copy tests 2 pass / 0 fail. Admin lint 0 errors / 31 pre-existing warnings; admin tests 146 pass / 0 fail; admin production build passed. Full backend suites were not restarted.

Prior behavior verified: checkout shipping activation and execution remain false. Closed-gate checkout still bills ₹99 below ₹1,000 and free Standard from ₹1,000.

Remaining risks: product 5173 dimensions are missing. Packaging remains inactive unverified `TEST-BOX-001` with 0 assignments. Live Shipping Policy copy is still undeployed. Isolated MariaDB full suite remains incomplete.

Deployment status: local only. Live SHA remains `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Checkout shipping activation and execution remain false.

## [Fix] F77 isolated MariaDB notification migration authentication

31 December 2026. Investigated only the F77 MariaDB notification migration authentication failure from the stopped isolated MariaDB suite. Isolated MariaDB `127.0.0.1:3312` is MariaDB 10.11.14. The isolated env user `gc_ci_user` authenticated to `gc_ci`. Root authentication without a password was refused. The F77 test had invoked the MariaDB client as `root` with no password, which produced `Access denied for user 'root'@'127.0.0.1' (using password: NO)`. The test now reads the isolated MariaDB root secret and passes it through `MYSQL_PWD`. Database authentication was not weakened. Production `:3306` was not used. Uncommitted shipping changes were preserved. The stopped MariaDB full suite remains incomplete. No commit, push, deploy or production change was performed.

Files: `CHANGELOG.md`, `backend/test/delhivery-notification-outbox-migration-f77.test.js`.

Tests: credential verification on isolated MariaDB `127.0.0.1:3312` without printing secrets; F77 `node --test test/delhivery-notification-outbox-migration-f77.test.js` 2 pass / 0 fail / 0 skip. The isolated MariaDB full suite was not restarted and remains incomplete after being stopped at test 841.

Prior behavior verified: checkout shipping remains OFF. Uncommitted shipping policy, packaging, measurement and copy changes were left in place. Pickup, finance runtime, NDR and Android remain OFF/HOLD.

Remaining risks: real packaging, staff measurements, packaging verification and fit-gated assignments are still missing. Live Shipping Policy copy still does not state the active closed-gate ₹99 / free-from-₹1,000 rule. Isolated MariaDB full suite is incomplete.

Deployment status: local test fix only. Live SHA remains `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Checkout shipping activation and execution remain false.

## [Read-only] Order 134 manual pickup pilot verification

31 December 2026. Selected genuine order 134 for the first controlled Delhivery manual pickup pilot and verified it read-only. Order 134 is Full Online, Paid ₹2,000.00, Processing, Standard delivery to PIN 711106. It contains product 5173 / SKU 30203, quantity 1, catalog weight 215 g, dimensions NULL. No shipment, packing, AWB or manifest exists. Booking currently requires saved packed measurements and a fresh serviceability result. Pickup remains blocked until packing, AWB, a new manifest, Manifested tracking, pilot scope and separate runtime approval exist. Protected orders 106, 108 and 135, return request 8, held AWB `48351010003194` and pickup `PU-1797419946890-1` were unchanged. Checkout shipping, finance runtime, automatic pickup, NDR and Android stayed OFF/HOLD. No booking, AWB, pickup activation or production write was performed.

Files: `CHANGELOG.md`, `outputs/delhivery-pickup/ORDER-134-MANUAL-PICKUP-PILOT-READONLY.md`.

Tests: live production eligibility evaluation against SHA `da824e4eb9efbb2e5e60e4d715aacd0173f55884` confirmed genuine order 134, prepaid booking blocks `PACKED_MEASUREMENTS_MISSING` and `SERVICEABILITY_UNAVAILABLE`, pickup execution false, and `PICKUP_PILOT_SCOPE_REQUIRED`. No provider call was made.

Prior behavior verified: pickup runtime unset, automatic pickup unset, finance runtime false, checkout shipping false, NDR execution false. Order 135 packing remains 25000 g.

Remaining risks: order 134 has no saved packing and catalog dimensions are missing. Packaging remains inactive unverified `TEST-BOX-001` with 0 assignments. Fresh PIN serviceability is still required before booking.

Deployment status: read-only. Live SHA remains `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. No commit, push, deploy, booking, AWB or pickup activation.

## [Readiness] Shipping measurement audit and controlled checkout pilot plan

31 December 2026. Prepared a staff measurement audit and controlled checkout release plan locally only. Reused the existing Packaging Master measurement workbook export, preview import, validation and explicit confirmation. Added duplicate product/variant and SKU checks to preview. Generated `outputs/delhivery-shipping/staff-measurement-audit.xlsx` from a read-only production catalog dump. Missing, zero, invalid and suspicious weights are identified. A unit weight of 10 g or less is not treated as incorrect by itself. Product 4815 / SKU 21143 is high priority. Variant fallback, multi-quantity packing and volumetric weight were re-verified. Website and admin shipping text now match the active closed-gate billing of ₹99 below ₹1,000 and free Standard delivery from ₹1,000. Confirmed contribution copy stays hidden until checkout shipping is active. Catalog data, including product 4815, was not changed. Checkout shipping, pickup runtime and finance runtime stay OFF. No commit, push, deploy or activation was performed. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/services/catalog-measurement-audit.js`, `backend/services/packaging-measurement-workbook.js`, `backend/scripts/export-measurement-audit-workbook.mjs`, `backend/test/catalog-measurement-audit.test.js`, `backend/test/shipping-policy-confirmed.test.js`, `frontend/src/components/AnnouncementBar.jsx`, `frontend/src/pages/PolicyPage.jsx`, `frontend/src/pages/ConnectedHome.jsx`, `frontend/src/pages/ConnectedProductDetail.jsx`, `frontend/src/pages/Home.jsx`, `frontend/src/pages/ProductDetail.jsx`, `frontend/test/announcement-bar.test.js`, `saas-panel/src/pages/PaymentIntegrations.jsx`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `outputs/delhivery-shipping/staff-measurement-audit.xlsx`, `outputs/delhivery-shipping/measurement-audit-summary.json`, `outputs/delhivery-shipping/MEASUREMENT-READINESS-AND-CHECKOUT-PILOT-PLAN.md`.

Tests: measurement audit, parcel, import preview, quote freshness and payment consistency `node --test` 48 pass / 0 fail; frontend 28 pass / 0 fail; saas-panel 146 pass / 0 fail. Local storefront announcement, home and shipping policy pages showed the active ₹99 / free-from-₹1,000 copy. Read-only production catalog dump recorded 5,791 products and 253 variants without catalog writes. Workbook inspection confirmed product 4815 / SKU 21143 on the high-priority sheet with blank staff cells.

Prior behavior verified: live checkout shipping gates stay false, so checkout still collects ₹99 below ₹1,000 and ₹0 from ₹1,000. Missing quotes fail closed on the prepared live path. Order 135 remains Paid ₹3,080.00 with shipping ₹0.00. Finance persist and automatic settlement stay OFF.

Remaining risks: 1,515 products are blocked for live checkout shipping. Product 4815 remains 10 g with dimensions NULL. The only packaging row is inactive unverified `TEST-BOX-001`, and there are 0 packaging assignments. Staff measurements have not been imported. Confirmed contribution billing is prepared but not live. Full backend suite, production builds and GitHub CI were not run.

Deployment status: local only. Live SHA remains `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Checkout shipping activation and execution remain false. No production catalog, order or gate change.

## [Implementation] Confirmed Golden Creation shipping contribution policy

31 December 2026. Owner-confirmed shipping billing rule implemented locally only. Merchandise after product discounts up to ₹1,000 pays the full verified applicable shipping charge, with Golden Creation contribution ₹0. Merchandise above ₹1,000 receives Golden Creation contribution `min(99, shipping charge)`, and the customer pays any remainder. Golden Creation never contributes more than ₹99. The same split applies to Surface and Express on the verified applicable charge. Porter charges remain payable by the customer. Shipping coupons cannot bypass the cap. Missing catalog measurements and unreliable quotes fail closed on the new live path. Catalog data, including product 4815, was audited and not changed. Historical and already-paid orders, including order 135, were not rewritten. Live checkout shipping remains OFF. No commit, push, deploy, migration or activation was performed. Pickup and finance safeguards were left unchanged. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/services/delhivery-shipping-policy.js`, `backend/services/delhivery-checkout-quote.js`, `backend/services/commerce.service.js`, `backend/services/checkout-parcel.js`, `backend/services/catalog-measurement-audit.js`, `backend/services/delhivery-quote-readiness.js`, `backend/controllers/commerce-admin.controller.js`, `backend/test/shipping-policy-confirmed.test.js`, `backend/test/shipping-contribution.test.js`, `backend/test/checkout-parcel.test.js`, `backend/test/delhivery-checkout-quote.test.js`, `backend/test/checkout-commercial-snapshot.test.js`, `backend/test/checkout-production-startup.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-checkout-pricing-f81a.test.js`, `backend/test/delhivery-policy.test.js`, `backend/test/checkout-delhivery-fetch.test.js`, `backend/test/surface-checkout-provider.test.js`, `backend/test/courier-expenses.test.js`, `backend/test/delhivery-operational-closure-b108-b112.test.js`, `backend/test/delhivery-operational-completion.test.js`, `backend/test/delhivery-release-candidate-b108-b112.test.js`, `frontend/src/components/AnnouncementBar.jsx`, `frontend/src/pages/PolicyPage.jsx`, `frontend/src/pages/ConnectedHome.jsx`, `frontend/src/pages/ConnectedProductDetail.jsx`, `frontend/src/pages/Home.jsx`, `frontend/src/pages/ProductDetail.jsx`, `frontend/test/announcement-bar.test.js`, `saas-panel/src/pages/PaymentIntegrations.jsx`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `outputs/delhivery-shipping/SHIPPING-POLICY-IMPLEMENTATION-REPORT.md`.

Tests: focused backend shipping/checkout/payment `node --test` 114 pass / 0 fail; extra closed-gate quote, totals and payment-hold tests 38 pass / 0 fail; frontend 55 pass / 0 fail; saas-panel 146 pass / 0 fail. Frontend lint 0 errors / 1 pre-existing warning. saas-panel lint 0 errors / 31 pre-existing warnings. Isolated MySQL `127.0.0.1:3308` and MariaDB `127.0.0.1:3312` catalog audit found 2 dummy products without measurements and did not write catalog rows. Read-only production catalog audit recorded measurement gaps without changing products, variants or orders.

Prior behavior verified: live checkout shipping gates stay false, so closed-gate checkout still collects the legacy ₹99 below ₹1,000 and ₹0 from ₹1,000. Merchandise discounts, Full Online, Full COD, Partial COD and Razorpay paise remain consistent with the quoted customer shipping. Porter stays buyer-paid. Order 135 remains Paid ₹3,080.00 with shipping ₹0.00. Finance persist, automatic settlement and official finance runtime stay OFF.

Remaining risks: 1,491 production products currently lack a usable weight or dimensions and would fail closed if live checkout shipping were activated. Product 4815 remains 10 g with dimensions NULL. 322 products have unit weight at or below 10 g and need measurement review. Website copy now describes the confirmed rule while closed-gate checkout still collects the legacy flat charge until live shipping is separately approved. Full backend suite, production builds and GitHub CI were not run because this step is local implementation only.

Deployment status: local only. Live SHA remains `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Checkout shipping activation and execution remain false. No production data, catalog, order or gate change.

## [Closure] Official Delhivery finance manifest imports

31 December 2026. Owner-reported five additional authenticated production finance imports succeeded through the Super Admin UI. Official finance manifest runtime was immediately disabled with the existing shared/live `.env` and `pm2 restart goldencreation-api --update-env` procedure. Read-only production verification confirmed exactly six import batches: domestic invoice `EPL26522705` 521.56, original WalletReport 38 unique transactions, Protect VAS `EPVASPL2671645` 13.37, credit note `ROUNDS&E78241` 3.54, credit note `CD1737653843977` 199.00, and COD remittance `R5193212026120100005` 900.00. Invoice totals are taxable 453.33, GST 81.60 and gross expenses 534.93. Credit notes total 202.54. Wallet deductions 1579.99, credits 977.53, recharge 1000.00 and closing balance 369.90 remain excluded from expenses. Protected AWB `48351010003194` and order 108 remain without finance order linkage. The INR 199.00 wallet overlap remains unverified. COD remittance remains bank-unverified with pending reconciliation 900.00 and settled amount 0.00. Communication VAS `EPVASL26262078` remains unimported. No import retry, redeploy, migration or other production-record or gate change was performed. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-MANIFEST-CLOSURE-REPORT.md`.

Tests: production runtime-off restart and read-only database, gate, hash, audit, import-history, ledger, wallet, remittance, duplicate-lookup and protected-record verification. Runtime false. Pilot execution false. Persist refused with `PROVIDER_FORMAT_UNVERIFIED`. Global persistence, accounts posting and automatic settlement remain OFF. No application test suite was required because this step disabled runtime and verified stored production records only.

Prior behavior verified: live SHA remained `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, and return request 8 were unchanged.

Remaining risks: Communication VAS import remains on hold pending clarification of the 14.78 ledger versus 14.76 PDF invoice reporting. Credit-note `CD1737653843977` wallet overlap remains possible_match and unverified. Debit-note format is unverified. Actual bank evidence is pending for remittance `R5193212026120100005`. Allowlist ID 1 remains configured while runtime is OFF.

Deployment status: no redeploy. Live SHA unchanged. Official finance runtime OFF. Pilot execution OFF. Six approved finance batches stored. Communication VAS unimported. Accounts posting OFF. Automatic settlement OFF.

## [Activation] Official Delhivery finance manifest runtime for Super Admin ID 1

31 December 2026. Owner-approved temporary official finance manifest runtime activation on live SHA `da824e4eb9efbb2e5e60e4d715aacd0173f55884` for Super Admin ID 1 only. Shared and live `.env` files were backed up, then only `DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED` was changed from `false` to `true`. Allowlist ID `1` was preserved. Used `pm2 restart goldencreation-api --update-env`. No document was imported. No migration was repeated. No redeploy. Global persist, provider-format verification, legacy writers, accounts posting and automatic settlement stay OFF. Pickup and NDR stay OFF. Communication VAS import remains on hold pending clarification of the 14.78 ledger versus 14.76 PDF invoice reporting. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-MANIFEST-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production preflight, post-runtime verification, approved manifest execution, batch 1 duplicate lookup, unauthorized admin refusal and both kill switches. Health, schema fingerprint, preserved invoice `EPL26522705` batch 1, unchanged operational checksums, and protected records passed. No original file was uploaded, previewed or imported. No application test suite was required because this step changed production environment flags only.

Prior behavior verified: live SHA remained `da824e4eb9efbb2e5e60e4d715aacd0173f55884`. Orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, and return request 8 were unchanged. Invoice `EPL26522705` remained batch 1 with 5 source rows, 19 charge lines and ledger total 521.56.

Remaining risks: Super Admin ID 1 can now persist remaining approved original documents after a manual upload and preview. Communication VAS `EPVASL26262078` is on the live manifest and must not be imported until the 14.78 ledger versus 14.76 PDF reporting is clarified. Credit-note overlap remains unresolved. Debit-note format is unverified. Actual bank evidence is pending. Authenticated confirm-import click-through still needs the owner session.

Deployment status: no redeploy. Live SHA unchanged. Manifest runtime ON for allowlisted Super Admin ID 1. Global finance persistence OFF. Waiting for the owner to upload and preview approved original files manually, excluding Communication VAS.

## [Deploy] Official Delhivery finance manifest code deployment

31 December 2026. Owner-approved SHA-direct deploy of `da824e4eb9efbb2e5e60e4d715aacd0173f55884` using `/opt/goldencreation/deploy.sh`. No production migration was applied. Invoice `EPL26522705` batch 1, INR 521.56, was preserved and not reimported. No remaining finance document was imported. Official finance runtime stays OFF. Manual pickup, automatic pickup, NDR, finance persist, accounts posting, automatic settlement and provider-format activation stay OFF. Cancellation, reverse pickup, return refund, return stock restoration, tracking and the eight inventory gates stay ON. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-MANIFEST-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52961506200` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1659 tests, 1578 pass, 0 fail, 81 skip. Storefront deploy tests 27/27. Post-deploy health, manifest readiness, preserved invoice batch 1, closed persist and writers, both kill switches, unchanged schema fingerprint, operational fingerprints, shipment row match to the pre-deploy dump, and protected records passed.

Prior behavior verified: live SHA was `08157f947cb2a6d453620bd3f6050afc379dd4db` before deployment. Official finance schema migrations remained applied. Invoice `EPL26522705` remained batch 1. Orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, return request 8, and shared environment hash unchanged. Communication VAS remains unimported. PDF 14.76, stated CSV 14.75 and calculated CSV 14.78 remain the later-import ledger treatment.

Remaining risks: live activation and remaining original-file imports still need separate owner approval. Credit-note overlap remains unresolved. Debit-note format is unverified. Actual bank evidence is pending. Authenticated confirm-import click-through needs an owner session.

Deployment status: deployed as `da824e4eb9efbb2e5e60e4d715aacd0173f55884` at `/opt/goldencreation/releases/20261231T145631Z`. Rollback release `/opt/goldencreation/releases/20261231T101609Z` SHA `08157f947cb2a6d453620bd3f6050afc379dd4db`. Finance persistence OFF. Official finance runtime OFF. Allowlist remains ID 1.

## [Release] Controlled official finance import manifest for remaining verified documents

31 December 2026. Owner-approved scoped commit of the consolidated controlled manual official finance import release from production SHA `08157f947cb2a6d453620bd3f6050afc379dd4db`, for GitHub CI only. The single-document pilot limitation is replaced by a server-owned approved document manifest of type, identity and original file hashes. Covered documents: domestic invoice `EPL26522705`, Communication VAS `EPVASL26262078`, Protect VAS `EPVASPL2671645`, official WalletReport `WalletReport-30_12_2026-20_48_05.xlsx`, credit notes `CD1737653843977` and `ROUNDS&E78241`, and official COD remittance `R5193212026120100005`. Existing invoice `EPL26522705` batch 1 is preserved and duplicate-blocked. Wallet movements are stored unverified and are not invoice expenses. Possible credit-note wallet overlap stays unresolved without evidence. COD remittance stores pending bank reconciliation and is not settled without independent bank evidence. Unsupported debit-note formats stay blocked. Owner/admin allowlist, runtime gate, kill switches, server revalidation, transactional persistence, audit history and duplicate prevention stay in place. Legacy writers, global persist, accounts posting and automatic settlement stay OFF. No migration, production import, deploy or runtime activation was performed. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `backend/services/delhivery-official-finance-pilot.js`, `backend/services/delhivery-finance-official-store.js`, `backend/services/delhivery-finance-official.js`, `backend/services/delhivery-cod-settlement.js`, `backend/controllers/delhivery-admin.controller.js`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.js`, `saas-panel/src/components/DelhiveryOfficialFinance.jsx`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `backend/test/delhivery-official-finance-pilot.test.js`, `backend/test/delhivery-official-finance-pilot-isolated.test.js`, `backend/test/delhivery-official-finance-manifest-isolated.test.js`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.test.js`.

Tests: isolated MySQL `127.0.0.1:3308` and MariaDB `127.0.0.1:3312` stored original remittance `R5193212026120100005` with portal metadata, `bank_verified=0`, settled amount `0.00` and pending reconciliation. Isolated persist stored invoice `EPL26522705` as batch 1 and refused reimport. WalletReport persist did not change canonical invoice expenses. Protected AWB `48351010003194` stayed unlinked and order 108 stayed Dispatched with COD due 2425.00. Communication VAS rounding difference 0.01 was stored once. Credit note `CD1737653843977` remained possible_match and unverified. Reverse import order, duplicate prevention, manifest hashes, allowlist and both kill switches passed. Previous official storage, wallet, COD persist, admin UI, lint and admin production build evidence was reused. Production `:3306` was not used.

Prior behavior verified: first-pilot duplicate protection for invoice `EPL26522705`, closed global persist, closed legacy invoice/wallet/COD writers, overlap resolution still gated, debit-note preview refusal, unmatched AWB storage, COD settled amount `0.00` without bank evidence, and protected AWB `48351010003194` stored as an unverified wallet observation with `order_id` null.

Remaining risks: production still runs the closed first-pilot SHA until an approved deploy. Credit-note overlap remains unresolved. Debit-note format remains unverified. GitHub CI on the new SHA is required before any later deploy approval.

Deployment status: GitHub CI only. No migration, production deploy, runtime activation or production import. Live SHA remains `08157f947cb2a6d453620bd3f6050afc379dd4db`. Official finance runtime remains OFF. Invoice `EPL26522705` remains stored as batch 1.

## [Closure] Official Delhivery finance pilot import of invoice EPL26522705

31 December 2026. Owner-reported first authenticated production finance pilot import of invoice `EPL26522705`, import batch 1, total INR 521.56, UI result `Imported batch 1. Posted: no.` Official finance pilot runtime was immediately disabled with the existing shared/live `.env` and `pm2 restart goldencreation-api --update-env` procedure. Read-only production verification confirmed exactly one invoice, five source rows, taxable 442.00, CGST 39.78, SGST 39.78, GST 79.56, gross 521.56, reconciliation difference 0.00, matching canonical ledger totals, five unmatched AWBs, original source hashes, admin ID 1 audit event, duplicate lookup, import history and dashboard totals. No accounts posting or COD settlement occurred. Other finance tables and operational records remained unchanged. No import retry, test-row insert, redeploy, migration or other runtime-gate change was performed. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-PILOT-CLOSURE-REPORT.md`.

Tests: production runtime-off restart and read-only database, gate, duplicate-lookup, import-history, dashboard and operational checksum verification. Pilot runtime false. Pilot execution false. Persist refused with `PROVIDER_FORMAT_UNVERIFIED`. No application test suite was required because this step disabled runtime and verified stored production records only.

Prior behavior verified: live SHA remained `08157f947cb2a6d453620bd3f6050afc379dd4db`. Orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, and return request 8 were unchanged.

Remaining risks: global persist and provider-format verification stay OFF. Debit-note format is unverified. Actual bank evidence is pending. The stored invoice remains unmatched to shipments. Allowlist ID 1 remains configured while runtime is OFF.

Deployment status: no redeploy. Live SHA unchanged. Official finance pilot runtime OFF. Pilot execution OFF. Invoice `EPL26522705` stored as batch 1. Accounts posting OFF.

## [Activation] Official Delhivery finance pilot runtime for Super Admin ID 1

31 December 2026. Owner-approved temporary controlled official finance pilot activation on deployed SHA `08157f947cb2a6d453620bd3f6050afc379dd4db`. Configured `DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS=1` first with runtime still OFF, then set only `DELHIVERY_OFFICIAL_FINANCE_PILOT_RUNTIME_ENABLED=true`. Shared and live `.env` files were backed up before each change and remain byte-identical. Used `pm2 restart goldencreation-api --update-env`. No document was imported. No migration was repeated. No redeploy. Global persist, provider-format verification, accounts posting and automatic settlement stay OFF. Pickup and NDR stay OFF. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-PILOT-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production preflight, allowlist-only verification, post-runtime verification, extra refusal and empty-table checks. Health, schema fingerprint, empty finance tables, both kill switches, ID 1-only execution, other admin and document refusals, unauthenticated finance routes 401, unchanged operational checksums, and protected records passed. No application test suite was required because this step changed production environment flags only.

Prior behavior verified: live SHA remained `08157f947cb2a6d453620bd3f6050afc379dd4db`. Orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, and return request 8 were unchanged. Finance tables remained at 0 rows.

Remaining risks: Super Admin ID 1 can now persist only the approved original invoice `EPL26522705` after a manual upload and preview. Other admins and documents stay refused. Debit-note format is unverified. Actual bank evidence is pending. Authenticated confirm-import click-through still needs the owner session.

Deployment status: no redeploy. Live SHA unchanged. Pilot runtime ON for allowlisted Super Admin ID 1. Global finance persistence OFF. Waiting for the owner to upload and preview the original PDF and CSV manually.

## [Deploy] Official Delhivery finance first-import pilot code deployment

31 December 2026. Owner-approved SHA-direct deploy of `08157f947cb2a6d453620bd3f6050afc379dd4db` using `/opt/goldencreation/deploy.sh`. No production migration was applied. No finance documents were imported or persisted. Pilot runtime stays OFF. Admin allowlist was not configured. Manual pickup, automatic pickup, NDR, finance persist, accounts posting, automatic settlement and provider-format activation stay OFF. Cancellation, reverse pickup, return refund, return stock restoration, tracking and the eight inventory gates stay ON. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-PILOT-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52941253077` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1655 tests, 1578 pass, 0 fail, 77 skip. Storefront deploy tests 27/27. Post-deploy health, official finance pilot readiness, original invoice hashes, allowlist fail-closed, both kill switches, empty finance tables, unchanged schema and operational fingerprints, and protected records passed.

Prior behavior verified: production was SHA `4cdd2a0ff8a5561d84865a9cae114e9970e64831` before deployment. Official finance schema migrations remained applied. Orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, return request 8, and shared environment hash unchanged.

Remaining risks: live pilot activation still needs a separately approved admin allowlist and runtime enablement. Original-file production import needs a later owner approval. Debit-note format is unverified. Actual bank evidence is pending. Authenticated confirm-import click-through needs an owner session.

Deployment status: deployed as `08157f947cb2a6d453620bd3f6050afc379dd4db` at `/opt/goldencreation/releases/20261231T101609Z`. Rollback release `/opt/goldencreation/releases/20261231T080537Z` SHA `4cdd2a0ff8a5561d84865a9cae114e9970e64831`. Finance persistence OFF. Pilot runtime OFF. Admin allowlist not configured.

## [Feature] Official Delhivery finance first-import pilot

31 December 2026. Owner-approved scoped commit of the official finance single-document pilot for GitHub CI only, based on deployed SHA `4cdd2a0ff8a5561d84865a9cae114e9970e64831`. Adds a separate server-owned official finance pilot for domestic invoice `EPL26522705` only. Live activation requires an explicitly approved owner or admin ID in `DELHIVERY_OFFICIAL_FINANCE_PILOT_ADMIN_IDS`. A missing or empty allowlist fails closed with `PILOT_ADMIN_ALLOWLIST_REQUIRED`. The pilot also requires the verified original PDF and CSV hashes, a privileged admin role, an explicit runtime switch that defaults OFF, and both emergency kill switches. Global persist, provider-format verification, accounts posting and automatic settlement stay OFF. Other invoices, VAS, credit notes, remittances, legacy finance writers, automatic imports and overlap resolution stay refused. Unmatched AWBs are stored without forcing order links. Concurrent duplicate imports of the approved invoice allow only one successful store. Admin UI shows the pilot invoice, runtime, kill-switch and allowlist state. Production was not activated, no finance records were imported, no migration was repeated, and nothing was deployed. PR #8 remains draft and unmerged.

Files: `backend/services/delhivery-official-finance-pilot.js`, `backend/services/delhivery-finance-official-store.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/test/delhivery-official-finance-pilot.test.js`, `backend/test/delhivery-official-finance-pilot-isolated.test.js`, `backend/test/delhivery-finance-official.test.js`, `saas-panel/src/components/DelhiveryOfficialFinance.jsx`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.js`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`.

Tests: official finance 25/25 plus existing isolated storage on MySQL `127.0.0.1:3308` and MariaDB `127.0.0.1:3312`. Pilot unit tests 3/3. Isolated pilot tests 2/2, including missing-allowlist refusal, original invoice `EPL26522705` persist, original hashes `e765a2ba9e27131b57d1d563642a45031a0ea4897f058cf77c5b1d40d70a395f` and `c930c0fa60765842fe57c3ec6da01fb959aadf348fc317b256a7d96665887c20`, both kill switches, concurrent duplicate import allowing one success and one `DUPLICATE_DOCUMENT`, unmatched AWBs, VAS/credit/remittance refusal, overlap refusal, wallet/invoice/COD writer refusal and closed default. Official source flags remained false. Admin 146/146. Official finance UI tests 9/9. Finance operational and logistics tests 15/15. Lint 0 errors. Admin production build passed. Full backend suites were not rerun locally; GitHub CI covers this commit.

Prior behavior verified: global persist remains fail-closed with `PROVIDER_FORMAT_UNVERIFIED`, WalletReport preview, finance gates, pickup and NDR stay OFF, and production schema is unchanged by this step.

Remaining risks: production still runs SHA `4cdd2a0` without this pilot code. Runtime activation needs a configured admin allowlist and separate owner approval. Original-file production import and any later persist expansion also need separate owner approval. Debit-note format is unverified. Actual bank evidence is pending.

Deployment status: owner-approved GitHub CI commit and push only. Not deployed. Finance persistence OFF. Pilot runtime OFF. Admin allowlist not configured. PR #8 remains draft and unmerged.

## [Migration] Official Delhivery finance schema on production


31 December 2026. Owner-approved production schema migrations for deployed SHA `4cdd2a0ff8a5561d84865a9cae114e9970e64831` at `/opt/goldencreation/releases/20261231T080537Z`. Applied `backend/scripts/delhivery-finance-official-format-migration.sql`, verified it, then applied `backend/scripts/delhivery-official-finance-persist-migration.sql`. F78 and F38-A were already applied and were not rerun. No finance documents were imported. Finance persist, provider-format verification, accounts posting, automatic settlement, manual pickup, automatic pickup and NDR stay OFF. PR #8 remains draft and unmerged. Android remains HOLD.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-SCHEMA-MIGRATION-REPORT.md`.

Tests: production identity, F78/F38-A prerequisites, disk and lock preflight, backup checksum, exact column and index definitions for both migrations, five new tables at zero rows, operational checksums, protected records, in-memory official previews, storage queries, and persist fail-closed with `PROVIDER_FORMAT_UNVERIFIED`. No new application tests were required because this step applied reviewed SQL only.

Prior behavior verified: orders 120 / 9300 / 178476.00, payments 232 / 39556, tracking 99, stock 11578 / 111110.000000, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, return request 8, closed persist gates, and shared environment hash unchanged.

Remaining risks: persist stays closed until provider-format verification and persist activation are separately approved. Debit-note format is unverified. Actual bank evidence is pending. Authenticated confirm-import click-through needs an owner session. DDL cannot be rolled back as one transaction; recovery would use the pre-migration backup.

Deployment status: schema applied on production. No code redeploy. Finance persistence OFF.

## [Feature] Controlled official Delhivery finance persistence readiness

31 December 2026. Local finance work based on deployed SHA `44a34483e521f268afc561f44ffa92e57bb18528`. Adds an authenticated, permission-controlled, gated confirm-import path that revalidates the previewed files on the server, stores a whole document in one transaction, refuses duplicates, and writes an audit event. Unmatched AWBs and rounding differences are kept without forcing an order link. Possible credit-note and wallet overlap stays unverified until explicit evidence. COD remains pending without verified bank evidence. A separate canonical courier expense ledger records invoice charges, GST once per source row, VAS and credit notes, and never treats wallet recharges or COD remittances as expenses or revenue. Import history, discrepancy review, filtering and CSV exports are included. The additive persist migration is source only. Finance persist, provider-format verification, accounts posting and automatic settlement stay OFF. Pickup and NDR stay OFF. Authenticated production preview UAT was recorded from the owner statement and was not repeated.

Files: `backend/services/delhivery-finance-official.js`, `backend/services/delhivery-finance-official-store.js`, `backend/services/delhivery-finance-official-ledger.js`, `backend/scripts/delhivery-official-finance-persist-migration.sql`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/test/delhivery-finance-official.test.js`, `backend/test/delhivery-finance-official-isolated.test.js`, `saas-panel/src/components/DelhiveryOfficialFinance.jsx`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.test.js`, `CHANGELOG.md`.

Tests: official finance 29/29, including isolated MySQL 8.0.46 on `127.0.0.1:3308` and MariaDB 10.11.14 on `127.0.0.1:3312`. Isolated confirm-import, transaction rollback, concurrent duplicate protection, stale preview rejection, remittance combined totals 8/8, and import permission enforcement passed. Focused pickup and finance gate tests 31/31 were reused because pickup source files were unchanged. Admin 144/144, lint 0 errors, admin production build passes from the prior local run. Full backend suites were not rerun.

Prior behavior verified: official read-only previews, WalletReport preview, finance gates, pickup safety, order 106 block, order 108 HOLD, return request 8, and closed persist gates.

Remaining risks: production official storage is not installed, debit-note format is unverified, actual bank evidence is pending, and persist stays closed until separately approved.

Deployment status: owner-approved SHA-direct production deployment of `4cdd2a0ff8a5561d84865a9cae114e9970e64831` to `/opt/goldencreation/releases/20261231T080537Z`. Migration not applied. Finance persistence, accounts posting, automatic settlement and provider-format activation OFF. PR #8 not merged.

## [Deploy] Controlled official Delhivery finance persistence code deployment

31 December 2026. Owner-approved SHA-direct deploy of `4cdd2a0ff8a5561d84865a9cae114e9970e64831` using `/opt/goldencreation/deploy.sh`. No production migration was applied. No finance documents were imported or persisted. Manual pickup, automatic pickup, NDR, finance persist, accounts posting, automatic settlement and provider-format activation stay OFF. Cancellation, reverse pickup, return refund, return stock restoration, tracking and the eight inventory gates stay ON. PR #8 remains draft and unmerged.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-PERSIST-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52925570407` SUCCESS. Isolated deploy tests 1650 tests, 1575 pass, 0 fail, 75 skip. Storefront deploy tests 27/27. Production health, finance preview in-memory checks and official finance fail-closed checks passed.

Prior behavior verified: pickup pilot restriction, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1`, return request 8, WalletReport preview routes, and closed persist gates.

Remaining risks: authenticated finance confirm-import click-through needs an owner session. Official finance storage is not installed. Persist stays closed until separately approved.

Deployment status: deployed. Migration not applied. Finance persistence OFF.

## [Feature] Official Delhivery finance format previews

31 December 2026. Finance-only release based on production SHA `2571340c36c4518041e1b8f4af8f64e1c03788f5`. Adds authenticated, read-only previews for domestic invoices, communication and Protect VAS invoices, credit notes, COD remittance ZIP/CSV files and bank credit matching. Previews show GST rates and per-row GST, PDF minus CSV differences for each total, rounding and validation issues, COD discrepancies and wallet match basis. Rows and session documents can be filtered and exported to CSV, and stored official totals follow the dashboard filters. Provider amounts are never corrected; the 0.01 communication invoice difference is kept. The additive migration is included as source only and read-only previews do not need it. The gated writer has no HTTP route. Fixtures are synthetic.

Files: `backend/services/delhivery-finance-files.js`, `backend/services/delhivery-finance-official.js`, `backend/services/delhivery-finance-official-store.js`, `backend/services/delhivery-finance-dashboard.js`, `backend/scripts/delhivery-finance-official-format-migration.sql`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/test/delhivery-finance-official.test.js`, `backend/test/delhivery-finance-official-isolated.test.js`, `backend/test/delhivery-official-finance-fixtures.js`, `saas-panel/src/components/DelhiveryOfficialFinance.jsx`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.js`, `saas-panel/src/lib/delhiveryOfficialFinanceUi.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`.

Tests: 412 targeted backend tests, 412 pass, 0 fail, 0 skip, covering finance, WalletReport, pickup safety, the pilot restriction, cancellation and shared admin flows, with storage checks on isolated MySQL and MariaDB. Admin 144/144, lint 0 errors, admin production build passes. Private checks on the original provider files pass. Browser check on a local component harness. Earlier full suites on 30 December: MySQL 1607 tests, 1592 pass, 0 fail, 15 skip; MariaDB 1607 tests, 1594 pass, 0 fail, 13 skip. They were not rerun locally; GitHub CI covers this commit.

Prior behavior verified: pickup safety corrections, cancellation guard, pilot restriction, pickup gates, WalletReport preview, shared GST validation, finance gates and protected records.

Remaining risks: no import route, ledger mapping, debit note sample, verified bank evidence or identity-verification workflow. PDF parsing covers one layout and communication VAS covers WhatsApp and SMS. The F38-A prerequisite migration must be confirmed before the finance migration is applied.

Deployment status: owner-approved SHA-direct production deployment of `44a34483e521f268afc561f44ffa92e57bb18528` to `/opt/goldencreation/releases/20261231T052048Z`. Migration not applied. Finance persistence, accounts posting, automatic settlement and provider-format activation OFF. PR #8 not merged.

## [Deploy] Official Delhivery finance preview code deployment

31 December 2026. Owner-approved SHA-direct deploy of `44a34483e521f268afc561f44ffa92e57bb18528` using `/opt/goldencreation/deploy.sh`. No production migration was applied. No finance documents were imported or persisted. Manual pickup, automatic pickup, NDR, finance persist, accounts posting, automatic settlement and provider-format activation stay OFF. Cancellation, reverse pickup, return refund, return stock restoration, tracking and the eight inventory gates stay ON. PR #8 remains draft and unmerged.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/OFFICIAL-FINANCE-PREVIEW-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52821669599` SUCCESS. Isolated deploy tests 1648 tests, 1573 pass, 0 fail, 75 skip. Storefront deploy tests 27/27. Production health, finance preview routes, pickup in-memory checks and official finance fail-closed checks passed.

Prior behavior verified: pickup safety, pilot restriction, cancellation guard, WalletReport preview, finance gates, protected orders 106 and 108, AWB `48351010003194`, pickup `PU-1797419946890-1` and return request 8.

Remaining risks: authenticated finance preview click-through needs an owner session. Official finance storage is not installed. Persist stays closed until separately approved.

Deployment status: deployed. Migration not applied. Finance persistence OFF.

## [Fix] Pickup-only release: cancellation conflicts and pilot restriction

31 December 2026. Pickup-only release based on production SHA `9134fd81ea1019a294da5d7e6ddc8af5e9af5e86`. Shipment cancellation and pre-dispatch order cancellation now refuse with `CANCELLATION_PICKUP_CLAIM_ACTIVE` (409) while a pickup claim is active, checked under the same row locks that pickup claiming takes. Nothing is written or sent. Dispatched and in-transit orders still need an explicit carrier interception or received return. Live pickup is limited in source to one shipment for the single order and IST date in `DELHIVERY_PICKUP_PILOT_ORDER_NUMBER` and `DELHIVERY_PICKUP_PILOT_DATE`. Missing or invalid values refuse every live pickup, and automatic submission is refused during the pilot. No migration is needed. Finance work is excluded.

Files: `backend/services/delhivery-pickup-claim-guard.js`, `backend/services/delhivery-pickup-pilot-scope.js`, `backend/services/delhivery-admin-pickup-flow.js`, `backend/services/delhivery-pickup-scheduler.js`, `backend/services/delhivery-shipment-lifecycle.js`, `backend/services/order-cancellation-store.js`, `backend/test/delhivery-pickup-pilot-and-cancellation.test.js`, adapted pickup tests, mock support in `backend/test/delhivery-api-contract.test.js` and `backend/test/delhivery-cancellation-operational.test.js`, `CHANGELOG.md`.

Tests: 160 targeted backend tests, 160 pass, 0 fail, 0 skip, including 10 new tests and isolated MySQL and MariaDB race checks. Admin pickup payload test 1/1 and lint 0 errors. The full local suites were not rerun; earlier results are recorded below and GitHub CI covers this commit.

Prior behavior verified: cancellation without an active claim, historical holds, facility + IST date uniqueness, independent gates and kill-switch.

Remaining risks: no eligible production order, provider acceptance of a later date is unconfirmed, and there is no in-app way to release an active claim while reconciliation writes stay OFF.

Deployment status: committed for GitHub CI. Not deployed. Manual pickup, automatic pickup and finance gates OFF.

## [Fix] Pickup operational safety closure

30 December 2026. Provider duplicate responses now keep the facility and IST date claim in `reconciliation_required`. Pickup preview and submit load eligibility from database rows, ignore or refuse browser-supplied shipment details, and revalidate under transaction locks before creating a claim. The scheduler skips ineligible shipments, occupied dates and past same-day slots. No pickup migration is needed.

Files: `backend/services/delhivery-pickup-eligibility.js`, `backend/services/delhivery-admin-pickup-flow.js`, `backend/services/delhivery-pickup.js`, `backend/services/delhivery-pickup-scheduler.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/test/delhivery-pickup-safety-closure.test.js`, `backend/test/delhivery-pickup-safety-isolated.test.js`, `backend/test/delhivery-pickup-eligibility-fixtures.js`, four adapted pickup test files, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryPickupPayload.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`.

Tests: focused pickup 102/102. MySQL 1635 tests, 1620 pass, 0 fail, 15 skip. MariaDB 1635 tests, 1622 pass, 0 fail, 13 skip. Admin 142/142, storefront 27/27, lint 0 errors, production builds pass, browser check on a local harness. Local backend build fails on the pre-existing missing `public/index.html`.

Prior behavior verified: facility + IST date uniqueness, independent gates and kill-switch, protected orders 106 and 108, AWB `48351010003194` and `PU-1797419946890-1` and closed finance gates.

Remaining risks: no eligible production order, unverified provider pickup status, reconciliation writes OFF. The cancellation gap recorded here is closed in the entry above.

Deployment status: included in the pickup-only release. Not deployed. Production pickup runtime OFF.

## [Fix] Independent automatic pickup runtime gate

30 December 2026. Controlled production forward pickup readiness. In deployed SHA `9134fd81ea1019a294da5d7e6ddc8af5e9af5e86`, `DELHIVERY_PICKUP_RUNTIME_ENABLED` also starts automatic pickup, so production runtime stayed OFF. Added a separate default-OFF `DELHIVERY_AUTOMATIC_PICKUP_RUNTIME_ENABLED` flag. Automatic pickup now requires that flag plus effective pickup execution. No genuine order is eligible: the only AWBs belong to held order 108 and delivered orders 118, 119 and 121.

Files: `backend/services/delhivery-pickup-execution-gate.js`, `backend/services/delhivery-pickup.js`, `backend/services/delhivery-pickup-scheduler.js`, `backend/test/delhivery-automatic-pickup-runtime-gate.test.js`, `backend/test/delhivery-pickup-runtime-activation.test.js`, `CHANGELOG.md`.

Tests: 217 pickup-related tests across 27 files, 217 pass, 0 fail, 0 skip, including 10 new tests and isolated MySQL and MariaDB claim-scope tests. Two existing assertions now set the new flag. The full suite was not rerun for this change.

Prior behavior verified: facility + IST date uniqueness, order 106 block, order 108 and `PU-1797419946890-1` hold, kill-switch, ambiguous-response reconciliation without retry, and independence of other gates.

Remaining risks: a provider duplicate response still releases the claim; the manual path does not verify manifest membership, packing, payment, delivery state or another active claim for the shipment; the preview trusts browser-supplied shipments; provider pickup status is unverified.

Deployment status: included in the pickup-only release. Not deployed. Production pickup runtime OFF. No production change.

## [Fix] WalletReport float-artifact parser and upload feedback

30 December 2026. Fixed official Delhivery WalletReport XLSX parsing so provider Miles strings such as `86.05000000000001` normalize to two decimal places inside the WalletReport parser only. Global `moneyText` stays strict. Invalid amounts, unsafe precision, and genuine fractional-paise values such as `86.051` remain rejected. Live F38-G2 and F38-G3 checks used the original Downloads workbook `WalletReport-30_12_2026-20_48_05.xlsx` through `GC_WALLET_REPORT_XLSX`. The original workbook and transaction-level rows were not copied into the repository. Sanitized fixtures and the live file both reconcile 38 unique transactions, 36 duplicate rows skipped, deductions 1579.99, refunds 977.53, recharge 1000.00, opening -27.64, closing 369.90, and reconciliation/summary differences 0.00. Admin WalletReport upload now shows loading, filename, validation errors, reconciliation totals, and success below the upload control. Finance persist, accounts posting, automatic settlement, and provider-format activation stay OFF. Production gates and protected records were not changed. No deploy, migration, or production write.

Files: `backend/services/delhivery-wallet-reconciliation.js`, `backend/test/delhivery-wallet-report-precision.test.js`, `backend/test/delhivery-wallet-report-format-f38g2.test.js`, `backend/test/delhivery-wallet-report-upload-f38g3.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/lib/api.js`, `CHANGELOG.md`.

Tests: live F38-G2 PASS and live F38-G3 PASS against the original workbook. Isolated MySQL 8.0.46 `gc_ci` on `127.0.0.1:3308`: 1583 tests, 1568 PASS, 0 FAIL, 15 SKIP. Isolated MariaDB 10.11.14 `gc_ci` on `127.0.0.1:3312`: 1583 tests, 1570 PASS, 0 FAIL, 13 SKIP. Storefront tests 27/27 PASS. Admin helper tests 136/136 PASS. Storefront lint 0 errors, 1 existing warning. Admin lint 0 errors, 31 existing warnings. Storefront and admin production builds PASS. Production bundles contain no `localhost:5000` or `127.0.0.1:5000` API URL.

Skipped locally: MySQL skipped F77 MariaDB client, locked import confirmation, isolated sequence allocation, isolated print fixture, isolated payment fixture, MariaDB migration client, VPS-style port 5001, isolated Godown staging, STEP49-F4, STEP49-F7 (3), STEP51, and STEP52 (2). MariaDB skipped the same set except the two STEP52 cases, which ran. GitHub CI does not receive the original workbook, so live G2/G3 checks SKIP there and the sanitized 38-transaction fixture remains the CI coverage.

Prior behavior verified: persist, posting, automatic settlement, and provider-format verification remain OFF; manual wallet preview still rejects `1.999` and `86.05000000000001`; G2 synthetic 13-transaction reconciliation still PASSes; finance persist remains OFF.

Remaining risks: authenticated admin click-through still needs an owner session. Production still runs `5de1c342c42508c5d5051eb9cc6da6c1f7415520` until a later approved deploy. Provider format verification stays false, so persist stays closed.

Deployment status: not deployed. Finance persist OFF. Provider format verified false. Accounts posting OFF. Automatic settlement OFF.

## [Deploy] Courier finance and COD settlement code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `5de1c342c42508c5d5051eb9cc6da6c1f7415520` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. No production migration, finance persist, accounts posting, automatic settlement, wallet transaction, provider mutation, pickup, NDR, notification, or live checkout shipping action was executed. Finance persist, provider format verification, accounts posting, and automatic settlement stay OFF. Pickup runtime and NDR runtime stay OFF. Cancellation, reverse pickup, return stock-restoration, return refund, and all eight inventory gates stay ON. Orders 106 and 108 and return request 8 were not modified.

Files: `CHANGELOG.md`, `outputs/delhivery-finance/FINANCE-COD-SETTLEMENT-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52771282249` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1578, pass 1507, fail 0, skipped 71. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T144153Z-pre-5de1c34.sql` SHA-256 `90e61221f05f4814cf01d3cfde28ba4f69589701361c0804d7d6d16aadbc49a6`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T144209Z.sql` SHA-256 `35e2c93c9c3efbf10aed17e7a7811797639d15dd31cc596803a1184b0b376851`. Post-deploy health, rollback release, gate matrix, finance preview/import 401, reports permission mapping, and unchanged operational fingerprints.

Prior behavior verified: website, admin, and API health; cancellation runtime ON; reverse runtime ON; refund runtime ON; stock-restoration runtime ON; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; payment transactions 230 / 38985; order 108 Dispatched; order 106 Processing; return request 8 Replacement / Requested; finance wallet/COD/invoice/settlement rows 0.

Remaining risks: official invoice, COD remittance, and current WalletReport samples are unavailable, so provider format verification stays false and persist stays closed. Authenticated admin click-through still needs an owner session.

Deployment status: deployed as `5de1c342c42508c5d5051eb9cc6da6c1f7415520` at `/opt/goldencreation/releases/20261230T144209Z`. Rollback release `/opt/goldencreation/releases/20261230T140530Z` SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. Finance persist OFF. Provider format verified false. Accounts posting OFF. Automatic settlement OFF. Pickup runtime unset. NDR runtime unset.

## [Release] Courier finance and COD settlement operational completion

30 December 2026. Completed courier finance and COD settlement operational wiring on production SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. Reused existing finance, invoice, wallet, and COD modules. Actual expenses stay shipment-wise and AWB-wise and never copy estimates. Forward, reverse, and RTO charges stay separate. Official WalletReport XLSX preview is available. Invoice preview validates GST breakdown. COD is not marked settled without verified bank-credit evidence. Partial COD keeps the Razorpay advance separate from courier receivable. Dashboard, filters, discrepancy sweep, bank-credit match preview, and Excel export are available to reports staff. Finance persist, provider format verification, accounts posting, and automatic settlement stay OFF. Pickup runtime, NDR runtime, notifications, and live checkout shipping stay OFF. Currently active cancellation, reverse, return stock-restoration, return refund, and inventory gates were not changed. No production deploy, migration, finance posting, wallet transaction, or settlement write.

Files: `backend/services/delhivery-finance-execution-gate.js`, `backend/services/delhivery-finance-dashboard.js`, `backend/services/delhivery-finance-guards.js`, `backend/services/delhivery-cod-settlement.js`, `backend/services/delhivery-invoice-import.js`, `backend/services/delhivery-wallet-reconciliation.js`, `backend/services/admin-audit.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/test/delhivery-finance-operational-completion.test.js`, `backend/test/delhivery-wallet-report-format-f38g2.test.js`, `backend/test/delhivery-wallet-report-upload-f38g3.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-finance/FINANCE-COD-SETTLEMENT-OPERATIONAL-COMPLETION-REPORT.md`.

Tests: focused finance operational completion 9/9 PASS. F78, logistics/finance, accounts, G2, and G3 tests PASS. G2/G3 live official workbook checks SKIP because the workbook is absent. Controller-importing Delhivery and audit tests 119 PASS, 1 SKIP. Admin helper tests 135/135 PASS. Storefront tests 27/27 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Admin bundle contains no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: persist and posting stay gated; estimate-as-actual remains forbidden; delivery does not collect COD; remittance is not a verified bank receipt; finance routes still require reports permission; pickup and NDR runtime stay OFF.

Remaining risks: official invoice, COD remittance, and current WalletReport samples are unavailable, so provider format verification stays false and persist stays closed. Authenticated admin click-through still needs an owner session.

Deployment status: prepared for CI. Production remains `4bd472702ea6605d79c462a30c214794f68d38a9`. Finance persist OFF. Provider format verified false. Accounts posting OFF.

## [Activate] Return refund runtime

30 December 2026. Owner-approved runtime activation only on live SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. Added only `DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED=true` to the shared and live `.env` files, then restarted `goldencreation-api`. Refund kill-switch remains unset. Effective refunds are ON. Automatic refunds remain OFF. Pickup runtime remains unset. NDR runtime remains unset. Stock-restoration runtime remains ON. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Refunds stay limited to inspected sellable quantity against verified collected amounts. Damaged and missing quantities are not refunded. COD refunds stay pending until payout evidence is recorded. Orders 106 and 108 and return request 8 were not modified. No redeploy, migration, refund, stock restoration, test return, or PR merge.

Files: `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-REFUND-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production preflight of live SHA, safety schema, deploy, pre-migration, and stock-runtime env backup checksums, admin refund/reconcile/COD-payout controls, unique refund key, and existing runtime gates. Local damaged-only, mixed sellable/damaged, and uncollected COD refund calculations. Env backups checksum-verified. Post-restart health, effective refund gate ON, stock/cancellation/reverse/inventory ON, pickup/NDR OFF, automatic refunds OFF, unchanged operational fingerprints, and unauthenticated refund/reconcile/COD-payout 401.

Prior behavior verified: live SHA unchanged; website, admin, and API health; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; payment transactions 230 / 38985; return request 8 Replacement / Requested; order 108 Dispatched; order 106 Processing; RTO/inspection/refund/stock rows 0.

Remaining risks: authenticated admin click-through still needs an owner session; authorized refunds now require a completed inspection and still refuse damaged-only, uncollected COD, duplicate, and protected-order cases.

Deployment status: code remains `4bd472702ea6605d79c462a30c214794f68d38a9` at `/opt/goldencreation/releases/20261230T140530Z`. Refund runtime ON. Stock-restoration runtime ON. Pickup runtime unset. NDR runtime unset. Cancellation runtime ON. Reverse pickup runtime ON.

## [Activate] Return stock restoration runtime

30 December 2026. Owner-approved runtime activation only on live SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. Added only `DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED=true` to the shared and live `.env` files, then restarted `goldencreation-api`. Stock-restoration kill-switch remains unset. Effective stock restoration is ON. Refund runtime remains unset. Pickup runtime remains unset. NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Unsupported variant and unit identities remain fail-closed. Orders 106 and 108 and return request 8 were not modified. No redeploy, migration, refund, stock restoration, test return, or PR merge.

Files: `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-STOCK-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production preflight of live SHA, safety schema, deploy and pre-migration backup checksums, admin permission mapping, inspection and restore routes, live admin restore controls, and existing runtime gates. Env backups checksum-verified. Post-restart health, effective stock gate ON, refund/pickup/NDR OFF, cancellation/reverse/inventory ON, unchanged operational fingerprints, and unauthenticated inspection/restore 401.

Prior behavior verified: live SHA unchanged; website, admin, and API health; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; payment transactions 230 / 38985; return request 8 Replacement / Requested; order 108 Dispatched; order 106 Processing; RTO/inspection/refund/stock rows 0.

Remaining risks: refund runtime stays OFF until separate owner approval; authenticated admin click-through still needs an owner session; authorized restore now requires a completed inspection and still fails closed for unsupported variant or unit identity.

Deployment status: code remains `4bd472702ea6605d79c462a30c214794f68d38a9` at `/opt/goldencreation/releases/20261230T140530Z`. Stock-restoration runtime ON. Refund runtime unset. Pickup runtime unset. NDR runtime unset. Cancellation runtime ON. Reverse pickup runtime ON.

## [Migrate] Return operations safety schema

30 December 2026. Owner-approved production apply of `backend/scripts/delhivery-return-operations-safety-migration.sql` on live SHA `4bd472702ea6605d79c462a30c214794f68d38a9`. No redeploy. Refund runtime remains unset and stock-restoration runtime remains unset. Pickup runtime remains unset and NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Existing RTO, inspection, refund, and stock-operation rows stayed at 0. Orders 106 and 108 and return request 8 were not modified. No refund, stock write, or provider action was executed. PR #8 was not merged.

Files: `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-SAFETY-SCHEMA-REPORT.md`.

Tests: production preflight, deploy backup checksum, fresh pre-migration backup checksum, unique `uq_delhivery_return_receipt_active`, inspection-item `variant_id`, separate Razorpay and COD component status, COD payout reference, and stock `posted_quantity`. Health, gates, order/payment/return/inventory fingerprints, tracking events, and held pickup claim rechecked after apply.

Prior behavior verified: live SHA unchanged; website, admin, and API health; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; payment transactions 230 / 38985; return request 8 Replacement / Requested; order 108 Dispatched; order 106 Processing.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; authenticated admin click-through still needs an owner session.

Deployment status: code remains `4bd472702ea6605d79c462a30c214794f68d38a9` at `/opt/goldencreation/releases/20261230T140530Z`. Return-operations safety migration applied. Refund runtime unset. Stock-restoration runtime unset. Pickup runtime unset. NDR runtime unset.

## [Deploy] Return operations safety code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `4bd472702ea6605d79c462a30c214794f68d38a9` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. The return-operations safety migration was not applied. Refund runtime remains unset and stock-restoration runtime remains unset, so effective refunds and stock restoration stay OFF. Pickup runtime remains unset and NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Order 108 remains on HOLD, order 106 remains blocked, return request 8 remains unmodified, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing orders, payments, tracking, and inventory fingerprints were unchanged. No live refund, stock restoration, pickup, NDR, cancellation, payment, or provider call was executed.

Files: `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-SAFETY-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52764670444` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1556, pass 1487, fail 0, skipped 69. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T140458Z-pre-4bd4727.sql` SHA-256 `2f8f2cd6164b3beeb29581754d673dd4eb95fe2c1709276140fc27cc5c3ebcae`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T140530Z.sql` SHA-256 `5d3068cbe1da30d02e679098f934b375d8cc2a57f5aab4ea86b3ed396970ded8`.

Prior behavior verified: website, admin, and API health; cancellation runtime ON; reverse runtime ON; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; payment transactions 230 / 38985; order 108 Dispatched; order 106 Processing; return request 8 Replacement / Requested.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; production safety migration is unapplied, so safety-column writes fail closed; authenticated admin click-through still needs an owner session.

Deployment status: deployed as `4bd472702ea6605d79c462a30c214794f68d38a9` at `/opt/goldencreation/releases/20261230T140530Z`. Rollback release `/opt/goldencreation/releases/20261230T115214Z` SHA `bdeaa78855126ffb9263be44699e31c6ee68f258`. Refund runtime unset. Stock-restoration runtime unset. Pickup runtime unset. NDR runtime unset. Cancellation runtime ON. Reverse pickup runtime ON. Safety migration unapplied.

## [Release] Return operations concurrency and stock-identity safety

30 December 2026. Closed remaining return-operation concurrency and stock-identity gaps on base SHA `24a219e44c7228ef6776895264781862aafe3d79`. Inspection, refund, and restoration reservations now lock the order and its order items inside a database transaction before cumulative quantities are re-read. Concurrent requests against different inspections of the same order serialize on that lock. Stock restoration no longer omits `variantId`. Variant-level posting stays blocked by the existing inventory write path, and unsupported variant or unit identities fail closed unless the verified inventory ledger supports them. Refund runtime stays OFF. Stock-restoration runtime stays OFF. Pickup and NDR runtime stay OFF. Cancellation runtime, reverse pickup runtime, and all eight inventory gates stay ON. Orders 106 and 108 and return request 8 stay protected. No deploy, production refund, production stock write, or production migration.

Files: `backend/services/delhivery-return-operations.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/test/delhivery-return-operations.test.js`, `backend/test/delhivery-return-operations-isolated.test.js`, `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-CONCURRENCY-IDENTITY-REPORT.md`.

Tests: focused return operations 13/13 PASS. Isolated MariaDB and MySQL dual-apply PASS. Isolated concurrent same-order inspection, refund, and restoration PASS on MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`). F80, NDR, cancellation, reverse, sandbox, logistics, returns, and order-cancellation tests 66/66 PASS. Admin helper tests 135/135 PASS. Storefront tests 27/27 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Admin bundle contains no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: refund and stock-restoration runtime stay OFF; closed gates still refuse before reservation; RTO delivered still requires physical receipt and inspection; cancellation and reverse runtime remain gated in source; pickup and NDR remain effectively OFF; order 106 blocked; order 108 HOLD; return request 8 unmodified.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; production safety migration is unapplied; authenticated admin click-through still needs an owner session.

Deployment status: prepared for CI. Production remains `bdeaa78855126ffb9263be44699e31c6ee68f258`. Return-operations safety migration unapplied. Refund runtime unset. Stock-restoration runtime unset.

## [Release] Return operations targeted safety closure

30 December 2026. Closed verified return-operation activation blockers on production SHA `bdeaa78855126ffb9263be44699e31c6ee68f258`. COD refunds stay pending until payout evidence is recorded. Online and COD refunds are capped independently against verified collected amounts and prior refunds. Mixed Partial COD refunds stay pending until both components are reconciled. Physical receipts use a durable unique key. Inspection completion is claimed atomically. Cumulative order-item quantities are enforced across inspections, refunds, and stock restorations. Return and RTO identity, product, variant, and original Shop or Warehouse location are verified before inspection, refund, or restoration. Partial stock writes stay reserved and resume with the same posting identities. Ambiguous Razorpay refund responses stay reconciliation-required and are not posted again. Refund runtime stays OFF. Stock-restoration runtime stays OFF. Pickup and NDR runtime stay OFF. Cancellation runtime, reverse pickup runtime, and all eight inventory gates stay ON. Orders 106 and 108 and return request 8 stay protected. The additive safety migration was rehearsed twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`) and was not applied to production. No deploy, production refund, production stock write, or production migration.

Files: `backend/services/delhivery-return-operations.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/controllers/expansion.controller.js`, `backend/routes/admin.routes.js`, `backend/scripts/delhivery-return-operations-safety-migration.sql`, `backend/test/delhivery-return-operations.test.js`, `backend/test/delhivery-return-operations-isolated.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/pages/ReturnsManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-SAFETY-CLOSURE-REPORT.md`.

Tests: focused return operations 12/12 PASS. Isolated MariaDB and MySQL dual-apply PASS, including unique receipt rejection. F80, NDR, cancellation, reverse, sandbox, logistics, returns, and order-cancellation tests PASS. Admin helper tests 135/135 PASS. Storefront tests 54/54 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Admin bundle contains no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: refund and stock-restoration runtime stay OFF; closed gates still refuse before reservation; RTO delivered still requires physical receipt and inspection; cancellation and reverse runtime remain gated in source; pickup and NDR remain effectively OFF; order 106 blocked; order 108 HOLD; return request 8 unmodified.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; production safety migration is unapplied; authenticated admin click-through still needs an owner session.

Deployment status: prepared for CI. Production remains `bdeaa78855126ffb9263be44699e31c6ee68f258`. Return-operations safety migration unapplied. Refund runtime unset. Stock-restoration runtime unset.

## [Migrate] Return operations schema preparation


30 December 2026. Owner-approved production apply of `backend/scripts/delhivery-return-operations-migration.sql` on live SHA `bdeaa78855126ffb9263be44699e31c6ee68f258`. No redeploy. Refund runtime remains unset and stock-restoration runtime remains unset. Pickup runtime remains unset and NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Existing RTO and inspection rows stayed at 0. Orders 106 and 108 and return request 8 were not modified. No refund, stock write, or provider action was executed. PR #8 was not merged.

Files: `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-SCHEMA-PREPARATION-REPORT.md`.

Tests: production preflight, deploy backup checksum, fresh pre-migration backup checksum, item-wise inspection table, generated refund and stock keys, unique `uq_delhivery_return_refund_active` and `uq_delhivery_return_stock_active`. Health, gates, order/payment/return/inventory fingerprints, tracking events, and held pickup claim rechecked after apply.

Prior behavior verified: live SHA unchanged; website, admin, and API health; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; payment transactions 230 / 38985; return request 8 Replacement / Requested; order 108 Dispatched; order 106 Processing.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; authenticated admin click-through still needs an owner session.

Deployment status: code remains `bdeaa78855126ffb9263be44699e31c6ee68f258` at `/opt/goldencreation/releases/20261230T115214Z`. Return-operations migration applied. Refund runtime unset. Stock-restoration runtime unset. Pickup runtime unset. NDR runtime unset.

## [Deploy] RTO, returns, refund and stock restoration code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `bdeaa78855126ffb9263be44699e31c6ee68f258` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. The return-operations migration was not applied. Refund runtime remains unset and stock-restoration runtime remains unset, so effective refunds and stock restoration stay OFF. Pickup runtime remains unset and NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Order 108 remains on HOLD, order 106 remains blocked, return request 8 remains unmodified, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing orders, payments, and tracking were unchanged. No live refund, stock restoration, pickup, NDR, cancellation, payment, or provider call was executed.

Files: `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52740059681` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1548, pass 1481, fail 0, skipped 67. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T115158Z-pre-bdeaa78.sql` SHA-256 `9e8266d6703a5986c33b4f85761bc884cc4adefb53fe46faa3fb1067a2345912`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T115214Z.sql` SHA-256 `7271bb8d013a9811bfd0d63c931787b8a047dc188cd11fbc5c9278d8af11aff1`.

Prior behavior verified: website, admin, and API health; cancellation runtime ON; reverse runtime ON; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; order 108 Dispatched; order 106 Processing; return request 8 Replacement / Requested.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; production return-operations migration is unapplied; authenticated admin click-through still needs an owner session.

Deployment status: deployed as `bdeaa78855126ffb9263be44699e31c6ee68f258` at `/opt/goldencreation/releases/20261230T115214Z`. Rollback release `/opt/goldencreation/releases/20261230T104403Z` SHA `922901d6258bf3a2bc089196808d00a9807a07d6`. Refund runtime unset. Stock-restoration runtime unset. Pickup runtime unset. NDR runtime unset. Cancellation runtime ON. Reverse pickup runtime ON.

## [Release] RTO, returns, inspection, refund and stock restoration operational completion

30 December 2026. Completed RTO reconciliation, return and replacement approval, physical receipt, item-wise inspection, sellable/damaged/missing classification, authorized Shop or Warehouse stock restoration, and Full Online / COD / Partial COD refund calculation on base SHA `922901d6258bf3a2bc089196808d00a9807a07d6`. Existing return, reverse, F80, Razorpay transport, and inventory ledger modules were reused. RTO or delivery status does not restore stock or issue a refund. Physical receipt and inspection are required first. Refund and stock restoration now refuse execution before any reservation when runtime is OFF, so a closed gate cannot block later activation. Restore location stays on the original Shop or Warehouse receipt location. Inspection quantities bind to the ordered items. Admin Returns and Delhivery Management expose approval, receipt, inspection, gated refund, gated restoration, and refund reconciliation. Refund source and stock-restoration source are prepared. Effective refunds require `DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED` and a clear `DELHIVERY_RETURN_REFUND_GATE_CLOSED` kill-switch. Effective stock restoration requires `DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED` and a clear `DELHIVERY_RETURN_STOCK_GATE_CLOSED` kill-switch. Both runtime flags stay unset. Razorpay acknowledgement is not a completed refund until reconciliation. Duplicate receipt, inspection, refund, and restoration operations are blocked. Orders 106 and 108 and return request 8 stay protected. Cancellation runtime, reverse pickup runtime, and all eight inventory gates stay ON. Pickup and NDR runtime stay OFF. The additive migration was applied twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`) and was not applied to production. No deploy, production refund, or production stock write.

Files: `backend/services/delhivery-return-refund-execution-gate.js`, `backend/services/delhivery-return-stock-execution-gate.js`, `backend/services/delhivery-return-operations.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/controllers/expansion.controller.js`, `backend/routes/admin.routes.js`, `backend/scripts/delhivery-return-operations-migration.sql`, `backend/test/delhivery-return-operations.test.js`, `backend/test/delhivery-return-operations-isolated.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `saas-panel/src/pages/ReturnsManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-returns/RTO-RETURNS-REFUND-STOCK-READINESS-REPORT.md`.

Tests: focused return operations PASS. Isolated MariaDB and MySQL dual-apply PASS. F80, NDR, cancellation, reverse, sandbox, logistics, returns, and order-cancellation tests PASS. Admin helper tests 135/135 PASS. Storefront tests 54/54 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Admin bundle contains no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: automatic refund and stock restoration stay false; RTO delivered still requires inspection; cancellation runtime ON in production posture; reverse runtime ON in production posture; pickup and NDR remain effectively OFF; order 106 blocked; order 108 HOLD; return request 8 unmodified.

Remaining risks: refund and stock-restoration runtime stay OFF until separate owner approval; production migration is unapplied; authenticated admin click-through still needs an owner session.

Deployment status: prepared for CI. Production remains `922901d6258bf3a2bc089196808d00a9807a07d6`. Return-operations migration unapplied. Refund runtime unset. Stock-restoration runtime unset.

## [Verify] Final pickup and NDR provider verification


30 December 2026. Completed final pickup and NDR provider verification on production SHA `922901d6258bf3a2bc089196808d00a9807a07d6`. No migration, deployment, development, live pickup, live NDR, cancellation, refund, or stock write was executed. Orders 106 and 108 were not used for testing. Pickup runtime remains unset and NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Pickup request `PU-1797419946890-1` remains held. Production-account future-date pickup confirmation was not obtained. Authenticated sandbox NDR evidence remains submission acknowledgement plus final UPL Failure / Zero waybills affected. Eligible NDR success remains unverified. Separate decisions: pickup NO-GO; NDR NO-GO.

Files: `CHANGELOG.md`, `outputs/delhivery-ndr/FINAL-PICKUP-NDR-PROVIDER-VERIFICATION-REPORT.md`.

Tests: production read-only SHA, health, gates, schema uniqueness, held pickup claim, order fingerprints, stored tracking statuses, and unauthenticated NDR routes. Official pickup-creation, FAQ, and NDR docs rechecked. Existing authenticated sandbox pickup and NDR evidence reused. Delhivery One execute redirected to login. No live provider call.

Prior behavior verified: live SHA unchanged; website, admin, and API health; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; order 108 Dispatched; order 106 Processing; NDR rows 0.

Remaining risks: pickup runtime activation stays blocked until the production account confirms a future-date pickup while request 1 is held; NDR runtime activation stays blocked until eligible sandbox success is reconciled from final UPL status; Delhivery One owner login is required for those remaining provider checks.

Deployment status: production remains `922901d6258bf3a2bc089196808d00a9807a07d6` at `/opt/goldencreation/releases/20261230T104403Z`. Pickup runtime unset. NDR runtime unset. Cancellation runtime ON. Reverse pickup runtime ON.

## [Migrate] Pickup and NDR database schema preparation


30 December 2026. Owner-approved production apply of `backend/scripts/delhivery-ndr-migration-production-candidate.sql` and `backend/scripts/delhivery-pickup-claim-scope-migration.sql` on live SHA `922901d6258bf3a2bc089196808d00a9807a07d6`. No redeploy. Pickup runtime remains unset and NDR runtime remains unset. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Existing NDR tables stayed at 0 rows. Pickup request `PU-1797419946890-1` remained `reconciliation_required`. Orders 106 and 108 were not modified. No provider action, refund, or stock write was executed. PR #8 was not merged.

Files: `CHANGELOG.md`, `outputs/delhivery-ndr/PICKUP-NDR-SCHEMA-PREPARATION-REPORT.md`.

Tests: production preflight, backup checksum, NDR generated `active_awb_key` and unique `uq_delhivery_ndr_open_awb`, pickup generated `active_facility_date_key` and unique `uq_delhivery_pickup_active_facility_date` verified before dropping `uq_delhivery_pickup_active_location`. Health, gates, order fingerprints, tracking events, and held pickup claim rechecked after apply.

Prior behavior verified: live SHA unchanged; website, admin, and API health; tracking events 99; forward AWBs 108/118/119/121 unchanged; orders fingerprint 119 / 9163 / 178197.00; order 108 Dispatched; order 106 Processing.

Remaining risks: pickup and NDR runtime stay OFF until separate owner approval; production-account later-date pickup while request 1 is held remains unverified; eligible NDR success remains unverified; restoring facility-only pickup uniqueness after a later-date claim exists must not be forced.

Deployment status: code remains `922901d6258bf3a2bc089196808d00a9807a07d6` at `/opt/goldencreation/releases/20261230T104403Z`. Pickup claim-scope migration applied. NDR candidate migration applied. Pickup runtime unset. NDR runtime unset.

## [Deploy] Combined automatic pickup and NDR code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `922901d6258bf3a2bc089196808d00a9807a07d6` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. Pickup claim-scope and NDR candidate migrations were not applied. Pickup runtime remains unset and NDR runtime remains unset, so effective pickup and NDR stay OFF. Cancellation runtime remains ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Order 108 remains on HOLD, order 106 remains blocked, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing forward shipments and tracking were unchanged. No live pickup, NDR, cancellation, refund, stock restoration, payment, or provider call was executed.

Files: `CHANGELOG.md`, `outputs/delhivery-ndr/PICKUP-NDR-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52731456053` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1538, pass 1473, fail 0, skipped 65. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T104331Z-pre-922901d.sql` SHA-256 `32d140b83c9bff2559f3cbec45501760fefbadcbd9629c1af64d41ee79a0f49a`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T104403Z.sql` SHA-256 `389ed86867fbf35b3303fc86526cd2d93e4aadc94e9e97b1518dcc30c0c50c13`.

Prior behavior verified: website, admin, and API health; cancellation runtime ON; reverse runtime ON; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; pickup uniqueness still `uq_delhivery_pickup_active_location`; NDR open-AWB index still absent.

Remaining risks: production pickup and NDR stay OFF until separate owner approval applies the reviewed migrations and sets the runtime flags; production-account later-date pickup while request 1 is held remains unverified; eligible NDR success remains unverified; authenticated Delhivery Management click-through still needs an owner session.

Deployment status: deployed as `922901d6258bf3a2bc089196808d00a9807a07d6` at `/opt/goldencreation/releases/20261230T104403Z`. Rollback release `/opt/goldencreation/releases/20261230T093122Z` SHA `d88c5bce7e5eefa2e8a35ffc30a700656c160c24`. Pickup runtime unset. NDR runtime unset. Cancellation runtime ON. Reverse pickup runtime ON.

## [Release] Delhivery NDR operational completion with automatic pickup readiness

30 December 2026. Prepared a single activation-ready release on base SHA `7088af2d2558a02c90f65958e19646c389040935` that keeps automatic pickup readiness and adds NDR operational completion. Existing NDR contract code and authenticated sandbox evidence were reused: POST `/api/p/update` with `{data:[{waybill, act}]}`, actions `RE-ATTEMPT` and `PICKUP_RESCHEDULE`, submission acknowledgement `{message:"Request submitted successfully!", request_id}` that is not final success, and UPL status GET `/api/cmu/get_bulk_upl/{UPL_ID}?verbose=true`. `DELHIVERY_NDR_EXECUTION_ENABLED` is now `true`. Effective NDR still requires `DELHIVERY_NDR_RUNTIME_ENABLED` and a clear `DELHIVERY_NDR_GATE_CLOSED` kill-switch. Pickup runtime stays OFF. NDR runtime stays OFF. Authorized admin submit, reconcile, and history routes require shipping access and use the persisted shipment AWB. Eligibility uses current tracking status and documented EOD codes. Durable reservation and `uq_delhivery_ndr_open_awb` block duplicate open actions. UPL request IDs are persisted and reconciled separately from acknowledgement. Order 106 remains blocked. Order 108 / AWB `48351010003194` remains on HOLD. The NDR production-candidate migration was applied twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`) and was not applied to production. Cancellation runtime, reverse pickup runtime, and all eight inventory gates stay ON. No production NDR, pickup, cancellation, refund, stock restoration, migration, or deployment.

Files: `backend/services/delhivery-ndr-execution-gate.js`, `backend/services/delhivery-ndr-operations.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/scripts/delhivery-ndr-migration-production-candidate.sql`, `backend/test/delhivery-ndr-operational.test.js`, `backend/test/delhivery-ndr-isolated.test.js`, `backend/test/delhivery-returns-lifecycle-f80.test.js`, `backend/test/delhivery-sandbox-contract.test.js`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-all-eligible-orders-b107.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-ndr/NDR-AND-PICKUP-RELEASE-READINESS-REPORT.md`.

Tests: focused NDR, isolated MariaDB/MySQL NDR migration, pickup claim-scope, cancellation, reverse activation, F80, sandbox, logistics, F81, B107, API contract, F69, and release-candidate tests PASS. Admin helper tests 135/135 PASS. Storefront tests 27/27 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: pickup remains effectively OFF with source prepared and runtime unset; NDR remains effectively OFF with source prepared and runtime unset; kill-switch overrides runtime; acknowledgement stays non-final; order 106 remains blocked; order 108 remains on HOLD; cancellation runtime ON; reverse pickup runtime ON; eight inventory gates ON.

Remaining risks: production NDR and pickup stay OFF until separate owner approval deploys this source, applies the reviewed migrations, and sets the runtime flags; eligible NDR success remains unverified because sandbox UPL status returned Failure / Zero waybills affected; production-account later-date pickup while request 1 is held remains unverified; authenticated Delhivery Management click-through still needs an owner session.

Deployment status: committed for CI. Production remains `d88c5bce7e5eefa2e8a35ffc30a700656c160c24`. Pickup claim-scope migration unapplied. NDR candidate migration unapplied. Pickup runtime unset. NDR runtime unset.

## [Release] Automatic forward pickup release closure

30 December 2026. Closed the automatic forward pickup release while keeping pickup runtime OFF. Pickup uniqueness remains facility plus IST date. The existing claim-scope migration was rehearsed twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`) and was not applied to production. Durable pre-provider claims, same-day duplicate protection, and ambiguous-response reconciliation remain in place. Pickup source and automatic pickup source are prepared. Effective pickup now requires `DELHIVERY_PICKUP_RUNTIME_ENABLED` and a clear `DELHIVERY_PICKUP_GATE_CLOSED` kill-switch. Admin status shows pickup source, runtime, kill-switch, automatic pickup, and operational history. Historical request `PU-1797419946890-1` and order 108 remain on HOLD. Order 106 remains blocked. Authenticated sandbox evidence remains: same facility and date with a different time was rejected; next-date pickup `161364` succeeded while earlier request `161363` existed. Production-account confirmation that a future-date pickup is accepted while request 1 remains held is still pending, because a live production pickup is not approved. Cancellation runtime, reverse pickup runtime, and all eight inventory gates stay ON. No production pickup, production migration, or deployment.

Files: `backend/services/delhivery-pickup-execution-gate.js`, `backend/services/delhivery-pickup.js`, `backend/services/delhivery-pickup-scheduler.js`, `backend/services/delhivery-pickup-reconciliation.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/server.js`, `backend/test/delhivery-pickup-runtime-activation.test.js`, `backend/test/delhivery-pickup-claim-scope.test.js`, `backend/test/delhivery-controlled-pickup-activation-f61.test.js`, `backend/test/delhivery-pickup-tracking-f55.test.js`, `backend/test/delhivery-sandbox-contract.test.js`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-pickup-reconciliation-f79.test.js`, `backend/test/delhivery-all-eligible-orders-b107.test.js`, `backend/test/delhivery-all-eligible-orders-activation-f69.test.js`, `backend/test/delhivery-notification-integration-f76.test.js`, `backend/test/delhivery-schema-compatibility-step20.test.js`, `backend/test/delhivery-tracking-automation-f72.test.js`, `backend/test/delhivery-returns-lifecycle-f80.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-controlled-reverse-activation.test.js`, `backend/test/delhivery-finance-reconciliation-f78.test.js`, `backend/test/delhivery-release-candidate-b108-b112.test.js`, `backend/test/delhivery-operational-closure-b108-b112.test.js`, `backend/test/delhivery-code-blocker-closure.test.js`, `backend/test/delhivery-tracking-classification-step47a1.test.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-pickup/AUTOMATIC-FORWARD-PICKUP-RELEASE-CLOSURE-REPORT.md`.

Tests: focused pickup runtime, claim-scope, F61, F55, sandbox, logistics, F79, reverse activation, B107, and release-candidate tests PASS, including isolated MariaDB and MySQL claim-scope migration. Isolated-MySQL B107 and controlled live booking PASS. Admin helper tests 134/134 PASS. Storefront tests 27/27 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: pickup remains effectively OFF with source prepared and runtime unset; kill-switch overrides runtime; held request 1 is unchanged; order 106 remains blocked; cancellation runtime ON; reverse pickup runtime ON; eight inventory gates ON.

Remaining risks: production pickup stays OFF until a separate owner approval applies the claim-scope migration and sets the runtime flag; production-account later-date pickup while request 1 is held remains unverified; official FAQ text still says another pickup cannot be raised until the previous PUR is completed.

Deployment status: committed for CI. Production remains `d88c5bce7e5eefa2e8a35ffc30a700656c160c24`. Pickup claim-scope migration unapplied. Pickup runtime unset.

## [Activate] Delhivery shipment cancellation runtime gate

30 December 2026. Owner-approved production runtime activation on live SHA `d88c5bce7e5eefa2e8a35ffc30a700656c160c24`. The existing `delhivery_cancellation_operations` table was inspected read-only, matched the generated active key, unique index, RESTRICT foreign key, and CHECK constraints, and was left unchanged with 0 rows. No cancellation or pickup migration was applied. Only `DELHIVERY_CANCELLATION_RUNTIME_ENABLED=true` was added to the shared and current production environment files. The cancellation kill-switch remains clear. `goldencreation-api` was restarted with the existing PM2 workflow. Effective cancellation is ON. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Order 108 remains on HOLD, order 106 remains blocked, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing forward shipments and tracking were unchanged. No live cancellation, refund, stock restoration, payment, or provider call was executed. PR #8 was not merged.

Files: `CHANGELOG.md`, `outputs/delhivery-cancellation/CANCELLATION-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production identity, cancellation schema, env backup checksums, API health, live gate evaluation from the release `.env`, shipment/tracking fingerprints, and remaining closed refund/stock gates were verified. No new automated suite was required for this env-only change.

Prior behavior verified: live SHA unchanged; reverse runtime ON; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; unauthenticated cancellation history and status still 401; cancellation rows remain 0.

Remaining risks: cancellation is now live for shipping-authorized admins; authenticated Delhivery Management click-through still needs an owner session; no genuine shipment has been cancelled yet; terminal cancellation tracking after a live cancel remains unverified.

Deployment status: code remains `d88c5bce7e5eefa2e8a35ffc30a700656c160c24` at `/opt/goldencreation/releases/20261230T093122Z`. Runtime cancellation execution ON. Kill-switch clear. Reverse pickup runtime ON.

## [Deploy] Delhivery shipment cancellation code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `d88c5bce7e5eefa2e8a35ffc30a700656c160c24` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. Cancellation and pickup migrations were not applied. The existing production `delhivery_cancellation_operations` table was inspected read-only, found compatible, and left unchanged with 0 rows. Cancellation runtime remains unset, so effective cancellation stays OFF. Reverse pickup runtime remains ON. All eight inventory gates remain ON. Order 108 remains on HOLD, order 106 remains blocked, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing forward shipments and tracking were unchanged. No live cancellation, refund, stock restoration, payment, or provider call was executed.

Files: `CHANGELOG.md`, `outputs/delhivery-cancellation/CANCELLATION-CODE-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52717655466` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1522, pass 1461, fail 0, skipped 61. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T093021Z-pre-d88c5bc.sql` SHA-256 `657f2249a010a6769fbe1bda0280298fa7f5520a08b36b1b7b3e2dffab344cd9`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T093122Z.sql` SHA-256 `aa809aad45b2768259647c6d81a06b0b8764d0193d84b388b3b02a5c84efffb3`.

Prior behavior verified: website, admin, and API health; reverse runtime ON; cancellation source prepared and effective OFF; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; pickup uniqueness still `uq_delhivery_pickup_active_location`.

Remaining risks: production cancellation stays OFF until a separate owner approval sets the runtime flag; authenticated Delhivery Management click-through still needs an owner session; terminal cancellation tracking after a live cancel remains unverified.

Deployment status: deployed as `d88c5bce7e5eefa2e8a35ffc30a700656c160c24` at `/opt/goldencreation/releases/20261230T093122Z`. Rollback release `/opt/goldencreation/releases/20261230T080855Z` SHA `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401`. Cancellation runtime unset. Reverse pickup runtime ON.

## [Release] Delhivery shipment cancellation release closure

30 December 2026. Closed the cancellation release after reviewing the complete cancellation diff for security, concurrency, authorization, and duplicate protection. Durable reservation now reloads `order_number` and the latest tracking raw status under the shipment lock, so order 106 stays blocked and order 108 / AWB `48351010003194` stays on HOLD even if the caller omits those fields. Production cancel ignores client `syntheticTrustedResult`. Shipping authorization remains required. Acknowledgement stays non-terminal and cannot refund payments, restore stock, or create a second cancellation. The isolated and production-candidate cancellation migrations were each applied twice on disposable MySQL 8.0.46 (`127.0.0.1:3308`) and MariaDB 10.11.14 (`127.0.0.1:3312`). Existing shipment and tracking rows were preserved. Cancellation runtime stays OFF. Reverse pickup runtime stays ON. All eight inventory gates stay ON. No deployment, production migration, or live cancellation.

Files: `backend/services/delhivery-cancellation-execution-gate.js`, `backend/services/delhivery-cancellation-operations.js`, `backend/services/delhivery-shipment-lifecycle.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/services/delhivery-release-candidate.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/scripts/delhivery-cancellation-migration-production-candidate.sql`, `backend/test/delhivery-cancellation-operational.test.js`, `backend/test/delhivery-cancellation-isolated.test.js`, `backend/test/delhivery-admin-booking-b2.test.js`, `backend/test/delhivery-admin-workflow-b75.test.js`, `backend/test/delhivery-api-contract.test.js`, `backend/test/delhivery-sandbox-contract.test.js`, `backend/test/delhivery-returns-lifecycle-f80.test.js`, `backend/test/delhivery-controlled-reverse-activation.test.js`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-controlled-pickup-activation-f61.test.js`, `backend/test/delhivery-pickup-tracking-f55.test.js`, `backend/test/delhivery-operational-completion.test.js`, `backend/test/order-shipping-schema.test.js`, `backend/test/delhivery-tracking-automation-f72.test.js`, `backend/test/delhivery-schema-compatibility-step20.test.js`, `backend/test/delhivery-phase1-go-live.test.js`, `backend/test/delhivery-notification-integration-f76.test.js`, `backend/test/delhivery-controlled-live-booking.test.js`, `backend/test/delhivery-all-eligible-orders-activation-f69.test.js`, `backend/test/delhivery-all-eligible-orders-b107.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-cancellation/CANCELLATION-OPERATIONAL-READINESS-REPORT.md`, `outputs/delhivery-cancellation/CANCELLATION-RELEASE-CLOSURE-REPORT.md`.

Tests: focused cancellation, isolated MySQL/MariaDB cancellation, API contract, sandbox, F80, reverse activation, and B75 tests 68/68 PASS. B2 cancellation subset 4/4 PASS. Isolated-MySQL B107 and controlled live booking 57/57 PASS. Admin helper tests 134/134 PASS. Storefront tests 27/27 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI after push.

Prior behavior verified: cancellation remains effectively OFF with source prepared and runtime unset; kill-switch overrides runtime; acknowledgement stays non-terminal; Manifested tracking is not classified as cancelled; reverse source remains prepared; refunds and stock restoration stay OFF; order 106 remains blocked; order 108 remains on HOLD.

Remaining risks: production cancellation stays OFF until a separate owner approval deploys this source, applies the cancellation migration, and sets the runtime flag; authenticated Delhivery Management click-through still needs an owner session; terminal cancellation tracking after a live cancel remains unverified.

Deployment status: committed for CI. Production remains `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401`. Cancellation migration unapplied. Runtime flag unset. Reverse pickup runtime remains ON.

## [Prepare] Delhivery shipment cancellation activation-ready source

30 December 2026. Prepared a single activation-ready cancellation release while keeping runtime execution OFF. Existing cancellation code and authenticated sandbox evidence were reused: POST `/api/p/edit` with `{waybill, cancellation:"true"}`, Manifested-only live eligibility, durable `delhivery_cancellation_operations` reservation, and acknowledgement `{status:true, remark:"Shipment has been cancelled.", waybill}` that is not terminal. `DELHIVERY_CANCELLATION_EXECUTION_ENABLED` is now `true` in `backend/services/delhivery-cancellation-execution-gate.js`. Effective cancellation still requires `DELHIVERY_CANCELLATION_RUNTIME_ENABLED` and a clear `DELHIVERY_CANCELLATION_GATE_CLOSED` kill-switch. The runtime flag stays unset. Request bodies cannot open the gate. The production hard-block was replaced by the effective runtime gate so a later owner-approved runtime activation does not need another code release. Admin cancel now loads the latest tracking raw status for Manifested eligibility, uses durable reservation and duplicate protection, and reports acknowledgement separately from tracking. Refunds and stock restoration stay OFF. Admin status shows source, runtime, kill-switch, and cancellation audit history. The Cancel button stays disabled while the effective gate is OFF. Reverse pickup activation is preserved. Order 108 HOLD, order 106 block, eight inventory gates, and notification, measurement, checkout shipping, and Android HOLDs are unchanged. No deployment, migration, production cancellation, commit, or push.

Files: `backend/services/delhivery-cancellation-execution-gate.js`, `backend/services/delhivery-cancellation-operations.js`, `backend/services/delhivery-shipment-lifecycle.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/services/delhivery-release-candidate.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/test/delhivery-cancellation-operational.test.js`, `backend/test/delhivery-admin-booking-b2.test.js`, `backend/test/delhivery-admin-workflow-b75.test.js`, `backend/test/delhivery-api-contract.test.js`, `backend/test/delhivery-sandbox-contract.test.js`, `backend/test/delhivery-returns-lifecycle-f80.test.js`, `backend/test/delhivery-controlled-reverse-activation.test.js`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `backend/test/delhivery-controlled-pickup-activation-f61.test.js`, `backend/test/delhivery-pickup-tracking-f55.test.js`, `backend/test/delhivery-operational-completion.test.js`, `backend/test/order-shipping-schema.test.js`, `backend/test/delhivery-tracking-automation-f72.test.js`, `backend/test/delhivery-schema-compatibility-step20.test.js`, `backend/test/delhivery-phase1-go-live.test.js`, `backend/test/delhivery-notification-integration-f76.test.js`, `backend/test/delhivery-controlled-live-booking.test.js`, `backend/test/delhivery-all-eligible-orders-activation-f69.test.js`, `backend/test/delhivery-all-eligible-orders-b107.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-cancellation/CANCELLATION-OPERATIONAL-READINESS-REPORT.md`.

Tests: focused cancellation, API contract, sandbox, F80, reverse activation, and B75 tests 58/58 PASS. Logistics and checkout tests 13/13 PASS. B2 cancellation subset 15/15 PASS. Admin helper tests 134/134 PASS. Storefront tests 54/54 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend MySQL/MariaDB regression remains GitHub CI after commit.

Prior behavior verified: cancellation remains effectively OFF with source prepared and runtime unset; kill-switch overrides runtime; acknowledgement stays non-terminal; Manifested tracking is not classified as cancelled; reverse source remains prepared; refunds and stock restoration stay OFF.

Remaining risks: production cancellation stays OFF until a separate owner approval deploys this source, applies the cancellation migration, and sets the runtime flag; authenticated Delhivery Management click-through still needs an owner session; terminal cancellation tracking after a live cancel remains unverified.

Deployment status: local activation-ready source only. Production remains `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401`. Cancellation migration unapplied. Runtime flag unset. Reverse pickup runtime remains ON.

## [Activate] Reverse pickup runtime gate

30 December 2026. Owner-approved production runtime activation on live SHA `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401`. Only `DELHIVERY_REVERSE_RUNTIME_ENABLED=true` was added to the shared and current production environment files. The reverse kill-switch remains clear. `goldencreation-api` was restarted with the existing PM2 workflow. Effective reverse execution is ON. No deployment, migration, code change, provider call, return booking, or test return was performed. Return request 8 remains Replacement / Requested. Refunds and stock restoration remain OFF. Order 108 HOLD, order 106 block, eight inventory gates, and notification, measurement, checkout shipping, and Android HOLDs are unchanged. Forward shipments and tracking were unchanged. Reverse requests, attempts, and reverse AWBs remain 0.

Files: `CHANGELOG.md`, `outputs/delhivery-reverse-pickup/REVERSE-RUNTIME-ACTIVATION-REPORT.md`.

Tests: production identity, env backup checksums, API health, live gate evaluation, reverse schema, shipment/tracking fingerprints, and remaining closed source gates were verified. No new automated suite was required for this env-only change.

Prior behavior verified: live SHA unchanged; reverse schema intact; eight inventory gates ON; tracking events 99; forward AWBs 108/118/119/121 unchanged; unauthenticated reverse book still 401.

Remaining risks: reverse booking is now live for shipping-authorized admins; authenticated Delhivery Management click-through still needs an owner session; no genuine return has been booked yet.

Deployment status: code remains `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401` at `/opt/goldencreation/releases/20261230T080855Z`. Runtime reverse execution ON. Kill-switch clear.

## [Deploy] Reverse activation-ready code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. No migration was executed. `DELHIVERY_REVERSE_RUNTIME_ENABLED` remains unset. Source gate is prepared, and effective reverse execution remains false. Refunds and stock restoration remain OFF. Return request 8 was not booked, and no test return was created. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing forward shipments and tracking were unchanged.

Files: `CHANGELOG.md`, `outputs/delhivery-reverse-pickup/REVERSE-ACTIVATION-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52707634873` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1503, pass 1448, fail 0, skipped 55. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T080840Z-pre-2ce34ab.sql` SHA-256 `2f0f4e0229104061579e3dc5045130a391196628279d917fac8a5780c71584e6`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T080855Z.sql` SHA-256 `76717e9cf00dce9abe1fcef5b13d9bb1d1ab067f98bdb790e6c2c6bc7a1d5bf9`.

Prior behavior verified: website, admin login, and API health; reverse preview and book routes present and unauthenticated 401; reverse schema intact; source true, runtime unset, effective gate false; tracking events 99; forward AWBs 108/118/119/121 unchanged; pickup uniqueness still `uq_delhivery_pickup_active_location`.

Remaining risks: reverse booking stays OFF until a separate owner approval sets the runtime flag; authenticated Delhivery Management click-through still needs an owner session.

Deployment status: deployed as `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401` at `/opt/goldencreation/releases/20261230T080855Z`. Rollback release `/opt/goldencreation/releases/20261230T073010Z` SHA `bac7b31ddc6eea0577b603f8869f81e1074c85d1`. Runtime flag unset. Reverse booking remains effectively OFF.

## [Release] Reverse pickup activation-ready source gate

30 December 2026. Prepared the reverse booking source gate for later activation while keeping production booking effectively OFF. `DELHIVERY_REVERSE_EXECUTION_ENABLED` is now `true` in `backend/services/delhivery-reverse-execution-gate.js`. Effective booking still requires `DELHIVERY_REVERSE_RUNTIME_ENABLED` and a clear `DELHIVERY_REVERSE_GATE_CLOSED` kill-switch. The runtime flag stays unset. Request bodies cannot open the gate. `createReverseShipment`, authorized reverse booking, F80 preview, and admin status all use the effective runtime gate, not the source flag alone. Isolated fake reverse remains test-only. Refunds, stock restoration, and physical receipt stay independent and OFF. Return request 8, a Replacement still in Requested status, is not booked. Order 108 HOLD, order 106 block, the eight inventory gates, and notification, measurement, checkout shipping, and Android HOLDs are unchanged. No production call, deployment, runtime-flag change, or migration.

Files: `backend/services/delhivery-reverse-execution-gate.js`, `backend/services/delhivery-returns.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/services/delhivery-reverse-booking.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/test/delhivery-controlled-reverse-activation.test.js`, `backend/test/delhivery-reverse-booking.test.js`, `backend/test/delhivery-returns-lifecycle-f80.test.js`, `backend/test/delhivery-sandbox-contract.test.js`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-checkout-shipping-f81.test.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-reverse-pickup/REVERSE-ACTIVATION-PLAN.md`.

Tests: focused reverse activation, reverse booking, F80, sandbox contract, logistics, checkout, and isolated MariaDB/MySQL reverse tests 55/55 PASS. Admin helper tests 56/56 PASS. Storefront tests 54/54 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI.

Prior behavior verified: reverse execution remains closed with source prepared and runtime unset; kill-switch overrides runtime; isolated reverse booking still keeps refunds, stock, receipt, and a second pickup OFF.

Remaining risks: production execution stays OFF until a separate owner approval sets the runtime flag; authenticated admin click-through still needs an owner session.

Deployment status: committed and CI-approved. Later deployed as `2ce34ab6d0c539f8c20ce3b7a95bf68d3b27f401`. `DELHIVERY_REVERSE_RUNTIME_ENABLED` remains unset. Reverse booking migration already applied. Pickup claim-scope migration not applied.

## [Migrate] Reverse booking production storage

30 December 2026. Owner-approved production apply of `backend/scripts/delhivery-reverse-booking-migration.sql` only, on deployed SHA `bac7b31ddc6eea0577b603f8869f81e1074c85d1`. The pickup claim-scope migration was not applied. Reverse execution, refunds, and stock restoration remain OFF. No production test return or reverse AWB was created. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing returns, orders, payments, forward shipments, and stock were unchanged. Reverse booking preview queries now succeed against the additive storage; booking remains gated OFF.

Files: `CHANGELOG.md`, `outputs/delhivery-reverse-pickup/REVERSE-BOOKING-MIGRATION-REPORT.md`.

Tests: isolated MariaDB and MySQL rehearsals were already complete and were not repeated. Production identity, LF SQL SHA-256 `19cc7d08607bdb5ba17e039a36b21ef94ea519b88cca91ae0088d9a417a6b111`, pre-migration backup, bounded lock wait apply, and post-migration fingerprints were verified. Full regression suites were not rerun.

Prior behavior verified: reverse execution const false; tracking events 99; forward AWBs unchanged; pickup uniqueness still `uq_delhivery_pickup_active_location`; website/admin/API health ok.

Remaining risks: reverse execution remains OFF; authenticated Delhivery Management click-through not completed without an owner session; physical receipt unverified.

Deployment status: code remains `bac7b31ddc6eea0577b603f8869f81e1074c85d1`. Reverse booking migration applied. Pickup claim-scope migration not applied.

## [Deploy] Reverse pickup code deployment

30 December 2026. Owner-approved SHA-direct production deployment of `bac7b31ddc6eea0577b603f8869f81e1074c85d1` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. The reverse booking migration and the pickup claim-scope migration were not applied. Reverse execution, refunds, and stock restoration remain OFF. No production test return or reverse AWB was created. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and notifications, measurements, checkout shipping, and Android remain on HOLD. Existing forward shipments and tracking were unchanged.

Files: `CHANGELOG.md`, `outputs/delhivery-reverse-pickup/REVERSE-PICKUP-DEPLOY-REPORT.md`.

Tests: GitHub CI run `52699155238` SUCCESS on the deployed SHA. Production `deploy.sh` isolated tests 1493, pass 1438, fail 0, skipped 55. Pre-deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T071627Z-pre-bac7b31.sql` SHA-256 `34d8491d89320a747d403e1b75880913fe738bbfb65e81334735777048635120`. Deploy backup `/opt/goldencreation/backups/db/goldencreation_db-20261230T073010Z.sql` SHA-256 `b170ada5bd132edf2e69be200b0f66b88905d3e473c88fee48ff4f6f63dc21e5`.

Prior behavior verified: website, admin login, and API health; reverse preview and book routes present and unauthenticated 401; reverse execution const false; tracking events 99; forward AWBs 108/118/119/121 unchanged; pickup uniqueness still `uq_delhivery_pickup_active_location`.

Remaining risks: additive reverse booking migration unapplied, so authenticated reverse booking preview fails closed until that migration is approved; authenticated Delhivery Management click-through not completed without an owner session; reverse execution remains OFF.

Deployment status: deployed as `bac7b31ddc6eea0577b603f8869f81e1074c85d1` at `/opt/goldencreation/releases/20261230T073010Z`. Rollback release `/opt/goldencreation/releases/20261230T061040Z` SHA `1ee2efa222c621bcb9e1ebf34a2a1368d06ef2d9`. Production reverse booking migration not applied.

## [Release] Controlled reverse pickup preparation

30 December 2026. Prepared the authorized reverse pickup source for commit and GitHub CI. Review found that concurrent return bookings could over-reserve quantity if validation ran before the reservation lock; booking now locks the return request, order, and order items first, then revalidates remaining delivered quantity. Isolated MariaDB 10.11.14 and MySQL 8.0.46 rehearsals applied `delhivery-reverse-booking-migration.sql` twice, preserved existing reverse rows, rejected duplicate reverse AWBs and open return claims, failed closed when reverse storage was absent, and kept concurrent return quantities within delivered stock. Reverse execution remains default OFF. No production deployment, migration, provider execution, refund, stock restoration, or test production return was performed. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and notifications, measurements, checkout shipping, and Android remain on HOLD.

Files: `backend/services/delhivery-returns.js`, `backend/services/delhivery-reverse-booking.js`, `backend/services/delhivery-tracking-repository.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/routes/admin.routes.js`, `backend/scripts/delhivery-reverse-booking-migration.sql`, `backend/test/delhivery-reverse-booking.test.js`, `backend/test/delhivery-reverse-booking-isolated.test.js`, `saas-panel/src/lib/adminApi.js`, `saas-panel/src/lib/delhiveryAdminUi.js`, `saas-panel/src/lib/delhiveryAdminUi.test.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `CHANGELOG.md`, `outputs/delhivery-reverse-pickup/REVERSE-PICKUP-COMPLETION-REPORT.md`.

Tests: focused reverse/returns/sandbox/tracking 52/52 PASS, including isolated MariaDB and MySQL migration, duplicate, fail-closed, authorization, and concurrency checks. Admin helper tests 133/133 PASS. Storefront tests 54/54 PASS. Admin lint 0 errors, 31 existing warnings. Storefront lint 0 errors, 1 existing warning. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend MySQL/MariaDB regression is GitHub CI.

Prior behavior verified: reverse preview remains available; reverse execution gate stays closed; inspection still requires physical receipt; refund and stock writes stay OFF; order 108 HOLD and order 106 block remain in force.

Remaining risks: additive reverse booking migration unapplied on production; reverse execution gate OFF; physical receipt unverified; authenticated admin click-through not completed without an owner session.

Deployment status: prepared for commit and CI. Not deployed. Production migration not applied. Reverse execution remains OFF.

## [Dev] Delhivery sandbox contract implementation

30 December 2026. Applied authenticated staging response evidence to pickup, cancellation, NDR, reverse booking, tracking, and forward booking classifiers. Duplicate pickup responses that still include `pickup_id` are no longer treated as newly created pickups. Cancellation acknowledgement is distinct from Manifested/UD tracking. NDR `request_id` is acknowledgement only and requires UPL status reconciliation. Reverse and forward booking keep a created AWB when `serviceable` is false. Staging IDs were not copied into production configuration. Pickup, cancellation, NDR, and reverse execution remain OFF. Automatic pickup remains OFF. Order 108 remains on HOLD, order 106 remains blocked, and notifications, measurements, checkout shipping, and Android remain on HOLD. No production migration, gate activation, provider mutation, refund, stock change, or deployment.

Files: `backend/services/delhivery-pickup.js`, `backend/services/delhivery-admin-pickup-flow.js`, `backend/services/delhivery-booking.js`, `backend/services/delhivery-returns.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/services/delhivery-shipment-lifecycle.js`, `backend/services/delhivery-tracking-classification.js`, `backend/test/delhivery-sandbox-contract.test.js`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-pickup-claim-scope.test.js`, `CHANGELOG.md`, `outputs/delhivery-sandbox-verification/SANDBOX-CONTRACT-IMPLEMENTATION-REPORT.md`.

Tests: focused Delhivery contract/regression 141 tests, 135 pass, 0 fail, 6 skipped before isolated databases were started. After starting isolated MariaDB 10.11.14 on 127.0.0.1:3312 and MySQL 8.0.46 on 127.0.0.1:3308, pickup claim-scope tests 11/11 PASS, including all 6 previously skipped isolated tests. Booking-adapter and operational-closure tests 48/48 PASS. Storefront lint 0 errors, 1 existing warning; storefront tests 54/54 PASS. Admin lint 0 errors, 31 existing warnings; admin helper tests 132/132 PASS. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Reverse preview note now says the AWB contract is verified while execution, physical receipt, and financial posting stay separately gated. Full backend MySQL/MariaDB regression is GitHub CI.

Prior behavior verified: order 108 HOLD, order 106 block, pickup/cancellation/NDR/reverse execution OFF, no refund or stock restoration from cancel/NDR/reverse classification.

Remaining risks: eligible NDR success unverified; cancellation terminal tracking unverified; reverse physical receipt unverified; pickup claim-scope migration unapplied; production pickup remains gated.

Deployment status: committed and pushed for GitHub CI. Not deployed. Pickup claim-scope migration remains unapplied.

## [Verify] Delhivery official sandbox verification

29 December 2026. Inspected official Client Developer Portal request contracts for pickup, cancellation, NDR, reverse shipment, and tracking. Sandbox execute redirected to Delhivery One login, so no staging API call was sent and no synthetic shipment was created. Local and production `DELHIVERY_STAGING_API_TOKEN` are unset. The production token was not used on staging and was not printed or regenerated. Request schemas match the current implementation. Response JSON schemas remain unpublished on the docs pages, so no genuine contract mismatch was proven and no code was changed. Pickup, cancellation, NDR, and reverse execution remain OFF. Tracking scheduler remains ARMED from the prior deploy. Order 108 remains on HOLD, order 106 remains blocked, and notifications, measurements, and Android remain on HOLD. No production migration, gate change, refund, stock change, deploy, commit, or push.

Files: `CHANGELOG.md`, `outputs/delhivery-sandbox-verification/SANDBOX-VERIFICATION-REPORT.md`.

Tests: not run; no code change.

Prior behavior verified: production health ok on `/opt/goldencreation/releases/20261229T070445Z`; pickup gate closed; tracking enabled.

Remaining risks: owner portal login; sandbox JSON for success/failure/invalid/duplicate/tracking; unpublished response schemas; later-date pickup while request 1 is unresolved.

Deployment status: not deployed.

## [Release] Delhivery logistics and finance code deployment

29 December 2026. Owner-approved SHA-direct production deployment of `104cec4759fb737bccb5b114bdd2aca7d9878cde` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. The pickup claim-scope migration was not applied. Pickup, cancellation, NDR, reverse booking, finance persist, refunds, accounts posting, notifications, live checkout shipping, and Android remain gated or on HOLD. Order 108 remains on HOLD, order 106 remains blocked, and all eight inventory gates remain ON. No live OTP, payment, shipment, refund, or production catalog/stock/order mutation was performed.

Live release: `/opt/goldencreation/releases/20261229T070445Z`. Rollback release: `/opt/goldencreation/releases/20261229T054037Z` (`eba5ae0401707c029d1917891cec7ae0bf93f318`). Pre-deploy backup: `/opt/goldencreation/backups/db/goldencreation_db-20261229T070418Z-pre-104cec4.sql`, SHA-256 `bae8aa61f94b0398e4a7635b510fdd10ce68ab4abb72c2430b6143d5c8e422d5`. Deploy backup: `/opt/goldencreation/backups/db/goldencreation_db-20261229T070445Z.sql`, SHA-256 `52eb6000495d6d11c35e665b8b89b69b3344eb20c2b6eb9d38df595e835b85ad`. Deploy log: `/opt/goldencreation/logs/deploy-20261229T070445Z.log`. Isolated deploy tests 1471, pass 1422, fail 0, skipped 49. Production database import: no. Automatic database restore: no.

Live verification: API health ok; website and admin login loaded; Delhivery preview APIs remained authentication-gated. Tracking scheduler remained ARMED; after the first post-deploy interval the scheduler lock owner became the new process `617923`. Existing tracking events remained 99. Booked shipments kept order-status sync: orders 118/119/121 Delivered with provider `DL`, order 108 Dispatched with provider `UD`. Deployed cancellation, NDR, reverse, invoice, wallet, and COD previews succeeded with execution/persist/posting OFF. Permission columns remain present. Pickup uniqueness remains `uq_delhivery_pickup_active_location`. Authenticated Delhivery Management click-through was not completed without an owner admin session. Remaining provider dependencies: later-date pickup while request 1 is unresolved; cancellation/NDR/reverse response contracts; finance provider file formats; unapplied pickup claim-scope migration; staff measurements; verified packaging; MailerCloud quota; Nimbus shipment DLT template.

## [Release] Delhivery logistics and finance release closure

29 December 2026. Reviewed the completed logistics and finance source, corrected invoice validation, and prepared the release candidate. No deployment, production migration, provider activation, live message, refund, or production stock write. Order 108 / pickup `PU-1797419946890-1` remains on HOLD. Order 106 remains blocked. All eight inventory gates remain ON. Notifications, staff measurement completion, live checkout shipping, and Android remain on HOLD.

Requirement: a genuine verified invoice charge may equal an estimated charge. An estimate is still never recorded as an actual charge without invoice evidence or when `treatEstimateAsActual` is set. Finance persist, automatic settlement, and accounts posting stay OFF.

Production read-only check: live release `/opt/goldencreation/releases/20261229T054037Z`, SHA `eba5ae0401707c029d1917891cec7ae0bf93f318`, health `{"status":"ok"}`. Process `DELHIVERY_TRACKING_ENABLED=true`, kill-switch `DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED=false`, interval `1800000`. Effective tracking scheduler is ARMED on that deployed SHA. `DELHIVERY_PICKUP_GATE_CLOSED=true`. Public `https://goldencreation.in/api/health` returned ok.

Contract evidence: pickup request fields and `pickup_id` success remain verified; later-date pickup while request 1 is unresolved remains unverified. Cancellation request `POST /api/p/edit` remains verified; JSON response schema remains unverified, so execution stays Manifested-preview/OFF. NDR request `POST /api/p/update` with `RE-ATTEMPT` and `PICKUP_RESCHEDULE` remains verified; update response success schema remains unverified and execution stays OFF. Reverse request `POST /api/cmu/create.json` with `payment_mode: Pickup` remains documented; AWB/response contract remains unverified and execution stays OFF. Finance provider file formats remain unverified.

Files: `backend/services/courier-expenses.js`, `backend/services/delhivery-invoice-import.js`, `backend/services/delhivery-pickup.js`, `backend/services/delhivery-pickup-scheduler.js`, `backend/services/delhivery-admin-pickup-flow.js`, `backend/services/delhivery-returns.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/services/delhivery-shipment-lifecycle.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/server.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, focused backend tests listed in the logistics entry, `CHANGELOG.md`.

Tests: focused finance correction 18/18 PASS; operational completion and tracking gate 7/7 PASS. Storefront helper tests 27/27 PASS. Admin helper tests 132/132 PASS. Storefront lint 0 errors, 1 existing warning. Admin lint 0 errors, 31 existing warnings. Storefront and admin production builds PASS. Bundles contain no loopback API URL. Full backend regression is GitHub CI.

Prior behavior verified: order 108 HOLD, order 106 block, invoice required for any non-zero actual, estimate-without-evidence rejected, shipping policy ₹99 / free from ₹1000.

Remaining risks: later-date pickup while request 1 is unresolved; cancellation, NDR, and reverse response contracts; finance provider formats; unapplied pickup claim-scope migration; staff measurements; verified packaging; MailerCloud quota; Nimbus shipment DLT template. Tracking scheduler is already armed on the currently deployed SHA.

Deployment status: committed and pushed for GitHub CI. Not deployed. Pickup claim-scope migration remains unapplied.

## [Dev] Delhivery complete logistics and finance

29 December 2026. Completed remaining Delhivery operational modules on top of deployed SHA `eba5ae0401707c029d1917891cec7ae0bf93f318` without commit, push, deploy, production migration, live provider mutation, refund, or stock write. Customer SMS/Email/WhatsApp, staff measurement completion, live checkout shipping, and Android remain on HOLD. Pickup execution, automatic pickup, cancellation, NDR, reverse booking, finance persist, notifications, and checkout shipping stay gated. Order 108 / pickup `PU-1797419946890-1` remains on HOLD. Order 106 remains blocked. All eight inventory gates remain ON. Existing checkout, authentication, orders, payments, ₹99 / free-from-₹1000 shipping, COD, Partial COD, Porter, and Razorpay rules were preserved.

Requirement: finish automatic pickup scheduling, tracking/status sync, cancellation, NDR, RTO/returns, courier finance, and admin operational UI using existing modules and official provider contracts. Unverified provider operations stay gated.

Files: `backend/services/delhivery-pickup.js`, `backend/services/delhivery-pickup-scheduler.js`, `backend/services/delhivery-admin-pickup-flow.js`, `backend/services/delhivery-returns.js`, `backend/services/delhivery-returns-operations-f80.js`, `backend/services/delhivery-shipment-lifecycle.js`, `backend/services/courier-expenses.js`, `backend/services/delhivery-invoice-import.js`, `backend/controllers/delhivery-admin.controller.js`, `backend/server.js`, `saas-panel/src/pages/DelhiveryManagement.jsx`, `backend/test/delhivery-logistics-finance-completion.test.js`, `backend/test/delhivery-pickup-claim-scope.test.js`, `backend/test/delhivery-returns.test.js`, `backend/test/delhivery-returns-lifecycle-f80.test.js`, `backend/test/delhivery-controlled-pickup-activation-f61.test.js`, `backend/test/delhivery-pickup-tracking-f55.test.js`, `backend/test/delhivery-tracking.test.js`, `backend/test/delhivery-api-contract.test.js`, `backend/test/delhivery-release-candidate-b108-b112.test.js`, `backend/test/delhivery-operational-closure-b108-b112.test.js`, `backend/test/courier-expenses.test.js`, `backend/test/delhivery-finance-reconciliation-f78.test.js`, `CHANGELOG.md`.

Tests: focused backend logistics/finance 366 tests, 363 pass, 0 fail, 3 skipped while isolated MySQL 3308 was down; claim-scope re-run after starting isolated MySQL 11/11 PASS including MariaDB 3312 and MySQL 3308. Admin UI helper tests 57/57 PASS. Isolated admin click-through on `127.0.0.1:5173` verified gate indicators, returns/NDR preview, invoice preview, COD accounts preview, mock tracking, surface policy preview, shipment search, and audit filter. Full backend MySQL/MariaDB regression, frontend suite, lint, and production builds were not repeated.

Prior behavior verified: order 108 HOLD, order 106 block, pickup duplicate/concurrency protection, tracking duplicate/older-event ignore, delivered-status non-regression, cancellation Manifested-only live eligibility, NDR official actions, reverse/returns preview without stock or refund writes, estimate-as-actual rejection, shipping policy ₹99 / free from ₹1000.

Remaining risks: later-date pickup while historical request 1 is unresolved is unverified; cancellation JSON response contract unverified; reverse create AWB/response contract unverified; finance provider file formats unverified; pickup claim-scope migration unapplied; staff measurements and verified packaging incomplete; MailerCloud quota; Nimbus shipment DLT template unset. Production tracking runtime env was not re-read this step.

Deployment status: not committed, not pushed, not deployed. Pickup claim-scope migration remains unapplied.

## [Ops] Delhivery final pending operational checks

29 December 2026. Read-only operational checks on deployed SHA `eba5ae0401707c029d1917891cec7ae0bf93f318`. No rebuild, deploy, migration, regression rerun, template registration, live message, catalog import, payment, or production setting change. Pickup, notification, and live checkout gates remain OFF. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD.

Reconciled the earlier 121 incomplete variants against the exported workbook: 121 active variants on active parents had incomplete own measurements; 119 inherit complete product measurements; 2 remain because stored variant dimensions are invalid (`8940-GOLD` / `8940-SILVER`). Prepared separate Prepaid and COD Nimbus DLT drafts in `outputs/delhivery-operational-setup/NIMBUS-SHIPMENT-DLT-TEMPLATE.md`. MailerCloud SMTP verify without sending still fails with `451 4.3.0 plan maximum sending limit exceeded`; shipment email/SMS/enqueue/worker gates remain false. Wrote owner checkout inspection steps and staff measurement import instructions. `NIMBUS_SMS_SHIPMENT_TEMPLATE_ID` remains unset.

## [Ops] Delhivery operational setup


29 December 2026. Operational setup only on deployed SHA `eba5ae0401707c029d1917891cec7ae0bf93f318`. No code change, migration, deployment, production stock change, test order, payment, or live notification. Pickup, notification, and live checkout gates remain OFF. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD.

Generated the staff measurement workbook with the deployed read-only export: `/opt/goldencreation/outputs/delhivery-staff-measurements/staff-measurement-workbook.xlsx`, local copy `outputs/delhivery-operational-setup/staff-measurement-workbook.xlsx`, SHA-256 `fae02ad067b19ecb165f0b463a2830f046ca28a447c35e7208268f647405161e`. 356 rows, 354 products, 2 variants, staff cells blank, catalog writes false. Packaging readiness: 356 missing measurements, 3868 missing assignments, 0 verified packaging, 0 fit-gated bulk candidates. Only packaging row is inactive unverified `TEST-BOX-001`. Prepared `outputs/delhivery-operational-setup/PACKAGING-SETUP-AND-SKU-ELIGIBILITY.md` and `outputs/delhivery-operational-setup/NIMBUS-SHIPMENT-DLT-TEMPLATE.md`. MailerCloud SMTP verify without sending still fails with `451 4.3.0 plan maximum sending limit exceeded`. `NIMBUS_SMS_SHIPMENT_TEMPLATE_ID` remains unset. Production checkout redirected to login because no owner customer session was present; live OTP was not sent, so checkbox click-through remains pending owner sign-in.

## [Migration] Shipment-update permission columns

29 December 2026. Owner-approved production apply of `backend/scripts/shipment-update-permission-migration.sql` only, on deployed SHA `eba5ae0401707c029d1917891cec7ae0bf93f318`. The pickup claim-scope migration was not applied. No redeployment, live OTP, live message, payment, or production test order was performed. Notification worker and the other pending Delhivery execution gates remain OFF. All eight inventory gates remain ON. Order 108 remains on HOLD, order 106 remains blocked, and Android remains on HOLD.

Reviewed SQL SHA-256 (LF): `63bbd63e6e6fdf9a836f27ade292c79a816642440cb400cd48067f65dcf41236`. Isolated MariaDB 10.11.14 rehearsal on `127.0.0.1:3312` added the three columns, defaulted existing synthetic orders to `0/0/NULL`, and the second apply was a no-op. Fresh production backup: `/opt/goldencreation/backups/db/goldencreation_db-20261229T055031Z-pre-permission.sql`, SHA-256 `4f10e4cb3ed949df3c09756f927536778f4c04aa7de582a118b9db6f3101937c`. Production apply used session lock waits of 15 seconds and added `shipment_email_updates TINYINT(1) NOT NULL DEFAULT 0`, `shipment_sms_updates TINYINT(1) NOT NULL DEFAULT 0`, and `shipment_updates_captured_at TIMESTAMP NULL DEFAULT NULL`.

Postflight: 116 orders kept the same IDs, amounts, payment statuses and order statuses. All 116 existing orders have email/SMS permission `0` and captured-at `NULL`. Pickup uniqueness remains `uq_delhivery_pickup_active_location`. Production column detection now returns `shipmentUpdatePermissionAvailable=true`. Isolated checkout quote returned the flag false before the columns existed and true after they existed; payment preview remained compatible. Authenticated production checkout click-through was not completed because live OTP was not allowed. Remaining: unapplied pickup migration, staff-measured workbook rows, dedicated Nimbus shipment DLT template, MailerCloud quota, verified packaging, and later activation approvals.

## [Release] Delhivery final code deployment

29 December 2026. Owner-approved SHA-direct production deployment of `eba5ae0401707c029d1917891cec7ae0bf93f318` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. Neither the shipment-permission migration nor the pickup claim-scope migration was applied. Pickup, notifications, live checkout shipping and the notification worker remain OFF. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD. Existing ₹99 / free-from-₹1000 shipping and COD / Partial COD / Porter policies were preserved. No live OTP, payment, shipment, or production catalog/stock/order mutation was performed.

Live release: `/opt/goldencreation/releases/20261229T054037Z`. Rollback release: `/opt/goldencreation/releases/20261228T165336Z` (`e73ca305d6a040d3b962dc88f14083b534c62c00`). Verified backup: `/opt/goldencreation/backups/db/goldencreation_db-20261229T054037Z.sql`, SHA-256 `b08c9abacd4eb8577c5c8398460c6d4177ae73f9eef68fd379c7757472b5798a`. Deploy log: `/opt/goldencreation/logs/deploy-20261229T054037Z.log`. Isolated deploy tests 1465, pass 1416, fail 0, skipped 49. Production database import: no. Automatic database restore: no.

Live verification: API health ok; website, catalog, product, OTP login and admin login loaded; checkout redirected unauthenticated users to login; Razorpay order/verify and checkout quote remained authentication-gated. Permission columns remain absent, so quote `shipmentUpdatePermissionAvailable` stays false and checkout checkboxes stay hidden. Packaging Master and measurement workbook export remain admin-authenticated. Authenticated Packaging Master click-through and authenticated checkout checkbox inspection were not completed without owner customer/admin sessions. Remaining: unapplied permission and pickup migrations, staff-measured workbook rows, dedicated Nimbus shipment DLT template, MailerCloud quota, verified packaging, and later activation approvals.

## [Release] Delhivery final release commit and CI

29 December 2026. Prepared the Delhivery release candidate for commit, push and GitHub CI. Shipment permission checkboxes stay hidden until the additive permission columns exist, so production checkout cannot collect consent that cannot yet be stored. Quote responses now report `shipmentUpdatePermissionAvailable`. Missing columns keep the flag false and omit permission fields from the order payload. Pickup, notification and live checkout gates remain OFF. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD. Neither production migration is applied. Deployment status: later deployed as `eba5ae0401707c029d1917891cec7ae0bf93f318`.

Files: backend/controllers/checkout.controller.js, backend/services/shipment-update-permission.js, backend/scripts/shipment-update-permission-migration.sql, backend/scripts/delhivery-pickup-claim-scope-migration.sql, backend/services/commerce.service.js, backend/services/checkout-attempt.js, backend/services/delhivery-notification-recipient.js, backend/services/delhivery-notification-worker-startup.js, backend/services/delhivery-notification-outbox.js, backend/services/delhivery-notification-adapters.js, backend/services/delhivery-lifecycle.js, backend/services/checkout-delhivery-fetch.js, backend/services/packaging-measurement-workbook.js, backend/controllers/packaging-master.controller.js, backend/routes/admin.routes.js, backend/server.js, backend/scripts/export-staff-measurement-workbook.mjs, backend/test/shipment-update-permission.test.js, backend/test/delhivery-code-blocker-closure.test.js, frontend/src/lib/shipmentUpdatePermission.js, frontend/src/pages/ConnectedCheckout.jsx, frontend/test/shipment-update-permission.test.js, saas-panel/src/components/packaging/PackagingReadinessPanel.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/packagingMasterUi.test.js, CHANGELOG.md.

Tests: focused backend permission/insert/attempt 25/25 PASS; storefront permission gate 2/2 PASS. Prior release-closure suites were not repeated. Full MySQL, MariaDB, storefront and admin regression is GitHub CI on the release SHA.

## [Release] Delhivery release closure

29 December 2026. Completed genuine checkout capture of shipment-update permission, separate from marketing consent. Checkout checkboxes start unchecked and optional. Missing or old-client payloads are not treated as granted, and existing customers are not assumed to have consented. After the additive permission columns exist, each new order stores only that checkout's explicit email/SMS choice. Until the migration is applied, checkout still inserts the order and skips the permission write. Notification hydration reads the stored order flags; a stored 0 is present and not granted. Quote requests stay independent of the permission checkboxes. Pickup, notification and live checkout gates remain OFF. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD. No commit, push, migration apply, production catalog write, live message, or deployment.

Files: backend/services/shipment-update-permission.js, backend/scripts/shipment-update-permission-migration.sql, backend/services/commerce.service.js, backend/services/checkout-attempt.js, backend/services/delhivery-notification-recipient.js, backend/test/shipment-update-permission.test.js, frontend/src/lib/shipmentUpdatePermission.js, frontend/src/pages/ConnectedCheckout.jsx, frontend/test/shipment-update-permission.test.js, CHANGELOG.md. Prior uncommitted code-blocker files remain part of this release candidate: backend/services/delhivery-notification-worker-startup.js, backend/services/delhivery-notification-outbox.js, backend/services/delhivery-notification-adapters.js, backend/services/delhivery-lifecycle.js, backend/services/checkout-delhivery-fetch.js, backend/services/packaging-measurement-workbook.js, backend/controllers/packaging-master.controller.js, backend/routes/admin.routes.js, backend/server.js, backend/scripts/export-staff-measurement-workbook.mjs, backend/test/delhivery-code-blocker-closure.test.js, saas-panel/src/components/packaging/PackagingReadinessPanel.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/packagingMasterUi.test.js.

Tests: focused backend consent/insert/attempt 24/24 PASS; notification, workbook, SMS template and checkout timeout 28/28 PASS; storefront helper tests 26/26 PASS; admin helper tests 132/132 PASS. Storefront lint 0 errors and 1 existing warning. Admin lint 0 errors and 31 existing warnings. Storefront and admin production builds PASS. Prior checkout ₹99 / free-from-₹1000 copy remained on the local storefront preview. Checkout and admin packaging screens stayed login-gated, so checkbox and workbook click-through were not completed without a customer or admin session. Full isolated MySQL/MariaDB backend suite is reserved for GitHub CI after commit approval. Remaining: owner approval to commit, unapplied permission and pickup migrations, staff-measured workbook rows, dedicated Nimbus shipment DLT template, MailerCloud quota, verified packaging, and production SSH. Deployment status: not deployed; migrations not applied.

## [Fix] Delhivery final code blocker closure

29 December 2026. Closed remaining Delhivery code blockers on the existing modules without enabling pickup, notifications, or live checkout. The notification worker now hydrates stored recipient, name, order number, AWB and tracking URL, loads communication permission only from stored verified fields, and is mounted at server startup default OFF. Shipment SMS no longer falls back to the order DLT template. Checkout Delhivery requests now time out instead of hanging. Packaging readiness can export and preview-import a staff measurement workbook through the existing Excel helpers. Customer consent and catalog measurements were not invented. Historical shipment notifications stay suppressed. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD. No commit, push, migration, production catalog write, live message, or deployment.

Files: backend/services/delhivery-notification-recipient.js, backend/services/delhivery-notification-worker-startup.js, backend/services/delhivery-notification-outbox.js, backend/services/delhivery-notification-adapters.js, backend/services/delhivery-lifecycle.js, backend/services/checkout-delhivery-fetch.js, backend/services/packaging-measurement-workbook.js, backend/controllers/packaging-master.controller.js, backend/routes/admin.routes.js, backend/server.js, backend/scripts/export-staff-measurement-workbook.mjs, backend/test/delhivery-code-blocker-closure.test.js, saas-panel/src/components/packaging/PackagingReadinessPanel.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/packagingMasterUi.test.js, CHANGELOG.md.

Tests: focused backend 40/40 PASS, including F76, F81, checkout fetch, packaging readiness, shipping import and operational completion; packaging HTTP/readiness 28/28 PASS; admin packaging UI helpers 20/20 PASS. Prior checkout ₹99 / free-from-₹1000 behavior verified. Remaining external dependencies: production SSH key currently rejected after accept, owner admin session, stored communication-permission capture, dedicated Nimbus shipment DLT template, MailerCloud quota, verified packaging, and staff-measured workbook rows. Deployment status: not deployed.

## [Review] Delhivery checkout and notification readiness

28 December 2026. Read-only readiness review on deployed SHA `e73ca305d6a040d3b962dc88f14083b534c62c00`. No source, catalog, stock, order, payment, production configuration, live message, provider mutation, pickup migration, or deployment change. Live checkout shipping remains off, so existing purchases keep ₹99 below ₹1000 and free standard shipping from ₹1000. Notification enqueue, worker, email, SMS and WhatsApp remain off. Authenticated Delhivery admin click-through is still blocked without an owner-authorized session. Order 108 remains on HOLD, order 106 remains blocked, all eight inventory gates remain ON, and Android remains on HOLD.

Files: CHANGELOG.md.

Tests: none; no code change. Remaining activation: owner admin session, staff measurements, verified packaging, MailerCloud quota and recipient/consent wiring, dedicated Nimbus DLT shipment template, WhatsApp provider verification, and owner approval.

## [Release] Delhivery production code deployment

28 December 2026. Owner-approved SHA-direct production deployment of `e73ca305d6a040d3b962dc88f14083b534c62c00` using the existing `/opt/goldencreation/deploy.sh` workflow. PR #8 was not merged. The pickup claim-scope migration was not applied. Order 108 remains on HOLD, order 106 remains blocked, and automatic pickup, cancellation, notifications, reverse pickup, finance posting and live checkout shipping stay off. All eight internal inventory gates remain ON. Website stock sync, BUSY and Google Sheets remain OFF. Android remains on HOLD.

Live release: `/opt/goldencreation/releases/20261228T165336Z`. Rollback release: `/opt/goldencreation/releases/20261228T150608Z` (`9e6554eca90ef55a76e818a466ca6dc0c69dfe77`). Verified backup: `/opt/goldencreation/backups/db/goldencreation_db-20261228T165336Z.sql`, SHA-256 `f60f6ce0687ecc0cf935cd3102639b689f0f488218b1f8d144dd425d2836f9d7`. Deploy log: `/opt/goldencreation/logs/deploy-20261228T165336Z.log`. Isolated deploy tests 1448, pass 1399, fail 0, skipped 49. No database restore was performed.

Live verification: API health ok; website, catalog, product, cart-login and admin login loaded; existing booked AWBs, manifest `GC-MF-20261216T09250` and tracking rows remained present; unauthenticated Delhivery admin APIs returned 401. Authenticated Delhivery screen click-through was not completed without a production admin password. Remaining activation: pickup migration approval, provider confirmation for later-date pickup while request 1 remains unresolved, cancellation response contract, DLT SMS, WhatsApp, finance persist/posting, checkout shipping activation, and Android.

## [Fix] Delhivery B75 cancel-gate CI assertion

28 December 2026. GitHub CI on `768b388a5619605fbdeae5889c61febdc0274874` failed one backend source assertion on both MySQL 8.0 and MariaDB 10.11: B75 still required a permanently disabled Cancel shipment button. The operational completion already replaced that dead button with a gated cancel request that the server still refuses while cancellation execution stays off. The B75 assertion now checks the gated cancel wiring and the closed-gate copy. Order 108 remains on HOLD, order 106 remains blocked, and automatic pickup plus unverified provider operations stay off. The pickup migration is still unapplied. Deployment status: not deployed.

Files: backend/test/delhivery-admin-workflow-b75.test.js, CHANGELOG.md.

Tests: B75 workflow suite 4/4 PASS locally. Full MySQL, MariaDB, storefront and admin regression is GitHub CI on the follow-up SHA.

## [Release] Delhivery final release preparation

28 December 2026. Prepared the completed Delhivery source, tests, unapplied pickup claim-scope migration and changelog for commit and push. Order 108 remains on HOLD, order 106 remains blocked, and automatic pickup plus unverified provider operations stay off. The pickup migration is included as source only and is not applied. Generated admin/storefront bundles, isolated env files, synthetic fixtures and local outputs are excluded.

Files: CHANGELOG.md and the reviewed Delhivery source, tests and migration listed in the operational-completion and pickup-claim entries.

Tests: storefront helper tests 25/25 PASS; storefront lint 0 errors and 1 warning; storefront production build PASS. Admin helper tests 131/131 PASS; admin lint 0 errors and 31 warnings; admin production build PASS. Full MySQL, MariaDB, storefront and admin regression is GitHub CI on the release SHA. Deployment status: not deployed; pickup migration not applied; Android remains on HOLD.

## [Fix] Delhivery final operational completion

28 December 2026. Completed the remaining Delhivery operational modules on the existing implementation without enabling provider execution. Cancellation and new handover manifests now refuse order 106 and held order 108 / AWB 48351010003194, while existing label download for a held shipment stays available. Pickup admin UI accepts one or more booked shipments from the same facility, still keeps pickup execution off, and surfaces facility-plus-IST-date claim uniqueness plus the held request `PU-1797419946890-1`. Cancel shipment now calls the existing gated cancel endpoint so staff see the closed-gate response instead of a permanently dead button. Protected live courier expense rejects estimate-equals-actual and requires an invoice reference. Checkout policy remains ₹99 below ₹1000 and free standard shipping from ₹1000, with live checkout shipping still off. Notification adapters remain Nimbus SMS and MailerCloud with WhatsApp unverified. Shipping staff keep shipping operations; courier expense and COD reconciliation stay behind the reports permission. Pickup claim-scope migration and the prior 63 focused pickup tests are preserved. No production mutation, migration apply, commit, push, deployment, or provider execution.

Files: backend/services/delhivery-finance-guards.js, backend/services/delhivery-shipment-lifecycle.js, backend/services/delhivery-label.js, backend/services/delhivery-manifest.js, backend/services/courier-expenses.js, backend/controllers/delhivery-admin.controller.js, backend/test/delhivery-operational-completion.test.js, backend/test/delhivery-label.test.js, backend/test/courier-expenses.test.js, backend/test/delhivery-admin-booking-b2.test.js, saas-panel/src/lib/delhiveryAdminUi.js, saas-panel/src/lib/delhiveryAdminUi.test.js, saas-panel/src/pages/DelhiveryManagement.jsx, CHANGELOG.md.

Tests: focused backend operational suites 116/116 PASS, including claim-scope 11/11 on isolated MariaDB 10.11 and MySQL 8; admin Delhivery UI helpers 54/54 PASS; B2 cancellation UI protection 1/1 PASS. Admin lint 0 errors and 31 warnings, unchanged from baseline. F77 isolated MariaDB apply was skipped because the MariaDB client requirement was not met in that run. Isolated admin browser login clicks did not leave the login page, so Delhivery screen verification used source tests. Remaining go-live items are provider confirmation, production claim-scope migration approval, DLT SMS template, WhatsApp provider, cancellation response contract, finance persist/posting, checkout shipping activation, and owner approval. Deployment status: not deployed.

## [Fix] Delhivery pickup claim uniqueness by facility and IST date

28 December 2026. Prepared a local, unapplied pickup claim-scope migration so a held historical pickup no longer has to occupy facility-wide uniqueness. Official Delhivery pickup creation is scoped to warehouse plus pickup date; pickup time remains a required request field and is not the uniqueness key. The migration preserves every pickup request, attempt, shipment link and held request `PU-1797419946890-1`, detects unknown statuses and overlapping facility/date claims, adds generated `active_facility_date_key`, and replaces the old facility-only unique index. Application claims now fail closed until that schema is present, reject same facility/date duplicates including different times, keep order 108 and order 106 blocked, and still refuse provider pickup while `DELHIVERY_PICKUP_EXECUTION_ENABLED` remains false.

Files: backend/scripts/delhivery-pickup-claim-scope-migration.sql, backend/services/delhivery-pickup.js, backend/services/delhivery-admin-pickup-flow.js, backend/test/delhivery-controlled-pickup-activation-f61.test.js, backend/test/delhivery-pickup-tracking-f55.test.js, backend/test/delhivery-pickup-claim-scope.test.js, CHANGELOG.md.

Tests: focused claim-scope regressions 11/11 PASS, including isolated MariaDB 10.11 and MySQL 8 migration, conflict, hold, duplicate, concurrency and ambiguous-failure checks; prior focused Delhivery pickup/tracking/reconciliation/returns/finance/checkout suites 52/52 PASS. Remaining provider prerequisite: Delhivery FAQ text still says a second pickup cannot be raised for a location until the previous pickup request is completed, while the pickup-creation page says a second request for a warehouse on a given day is allowed only after the existing request is closed. Pickup execution stays off until owner approval, production migration approval, and provider confirmation that a later-date pickup is accepted while request 1 remains unresolved. Deployment status: not deployed; no production migration, gate activation, commit, push, or provider mutation.

## [Fix] Delhivery future-order readiness and historical pickup hold

28 December 2026. Continued Delhivery integration after the STEP47-A3/F81 checkpoint without changing production data, gates, inventory, BUSY, Google Sheets, Android, migrations, commits, pushes, or deployments. Order 108 and pickup request `PU-1797419946890-1` are now explicit source-level holds: pickup scheduling and reconciliation refuse retry, release, rebook, cancellation-style mutation, or status resolution for that historical claim, while order 106 remains independently blocked. The old one-order/date pickup activation constants no longer define the happy path; future eligible booked shipments with saved manifests, valid pickup windows and real AWBs can pass reusable readiness validation while provider pickup execution remains source-gated off.

Files: backend/services/delhivery-pickup.js, backend/services/delhivery-admin-pickup-flow.js, backend/services/delhivery-pickup-reconciliation.js, backend/test/delhivery-controlled-pickup-activation-f61.test.js, backend/test/delhivery-pickup-tracking-f55.test.js, backend/test/delhivery-pickup-reconciliation-f79.test.js, CHANGELOG.md.

Tests: focused pickup/tracking/reconciliation regressions 24/24 PASS, including the isolated MariaDB F79 migration check; focused returns, finance and checkout readiness regressions 28/28 PASS, including the isolated MariaDB F78 migration check. Remaining activation blocker: production still has an active pickup location uniqueness claim occupied by held request 1, so future pickups from the same facility require a reviewed claim-key migration or equivalent owner-approved data strategy before provider execution can be enabled. Deployment status: not deployed; provider calls, live notifications, migrations and production mutations remain off.

## [Fix] Consolidated audit bug fixes

28 December 2026. Fixed the confirmed read-only audit findings without changing production data, inventory gates, website stock sync, BUSY, Google Sheets, Android, deployment state, or the pending inventory transfer status correction. Customer refresh-token rotation now uses a compare-and-swap update against the old refresh hash, active expiry and revocation state, and returns a stale-refresh code when another tab wins the race; the storefront no longer clears a still-unexpired session for that race. Physical stock writes now fail closed on durable-ledger metadata failures before stock or audit rows are written, while legacy in-memory isolated fixtures still work when no durable ledger table exists. Direct production website stock writes are blocked even if schema detection fails or is unsafe. Product reviews now reject non-integer or out-of-range ratings instead of clamping them, and authenticated customer review submissions now use the same product-review reCAPTCHA action while preserving the mobile-app integrity allowance. Production JWT signing and verification paths now require configured secrets instead of falling back to the development secret. Storefront catalog and product pages update `document.title` after client-side navigation. CI now runs the full admin helper suite instead of only `productImageBatch.test.js`; the storefront helper suite remains fully included.

Files: .github/workflows/ci.yml, backend/config/runtime-safety.js, backend/controllers/admin.controller.js, backend/controllers/auth.fallback.controller.js, backend/controllers/customer.controller.js, backend/controllers/expansion.controller.js, backend/controllers/product.fallback.controller.js, backend/controllers/removal-requests.controller.js, backend/controllers/review.controller.js, backend/routes/admin.routes.js, backend/routes/customer.routes.js, backend/services/customer-otp.js, backend/services/customer-session.service.js, backend/services/free-pen.service.js, backend/services/import-preview-guard.js, backend/services/inventory-ledger.service.js, backend/services/inventory-stock-write.js, backend/services/referral-affiliate.service.js, backend/test/customer-otp-flow-runner.js, backend/test/final-audit-regressions.test.js, frontend/src/lib/api.js, frontend/src/pages/ProductDetail.jsx, frontend/src/pages/WritingEssentials.jsx, frontend/test/customer-session.test.js, CHANGELOG.md.

Tests: focused backend safety tests 21/21 PASS; mocked customer OTP/session/cart/address/logout flow 1/1 PASS; focused inventory tests 15/15 PASS; targeted backend commerce/security/order/invoice/returns/Razorpay/admin permission/product atomic tests 73/73 PASS; storefront helper tests 24/24 PASS; admin helper tests 130/130 PASS; storefront lint PASS with the existing 1 warning; admin lint PASS with the existing 31 warnings; storefront production build PASS; admin production build PASS. One broad `npm test` backend attempt on local MySQL was stopped after isolated STEP49 fixture setup failures unrelated to these changes (`product_images` missing / duplicate fixture columns / local root access), while the targeted affected suites passed.

Prior behavior verified: inventory gates remain code-disabled for website stock sync, BUSY and Google Sheets; approval workflow posting gates remain off; isolated legacy stock fixtures still write without a durable ledger table; checkout, coupons, COD/Partial COD, mocked Razorpay verify, GST, returns, order ownership, admin logout revocation, catalog atomic save, OTP and session logout flows remain covered by passing tests. Variant stock mismatch was investigated and not changed: public listings intentionally exclude hidden variants from `variant_stock`, while the variant detail endpoint can expose a hidden default variant for product detail/cart compatibility.

Remaining risks: full backend CI should be run in GitHub because the local broad backend run was blocked by isolated fixture setup state. Browser checks were not repeated against a local candidate server after these fixes; source tests, production builds, and earlier browser evidence cover the touched UI surfaces. Deployment status: not deployed; pending owner approval, GitHub CI, and release decision.

## [Fix] Inventory gate status messages

28 December 2026. After all eight internal inventory gates were enabled, the Stock Transfer preview still said "production posting OFF · isolated preview only", and the inventory banner, transfer header and Stock Movement History described internal stock writes and transfers with wording that no longer matched the server. The transfer preview now reads the backend gate status for the selected direction and says whether stock will move when the transfer is received. The inventory banner, transfer header and movement history show the server gate status, including when only one transfer direction is enabled, and show "checking" or "unavailable" until the status loads. The approval-workflow entry grids describe their own posting state, which stays off, and point to the live transfer form or Inventory tab actions. Layout, colors, icons, stock actions, transfer steps and API responses are unchanged.

Files: saas-panel/src/lib/inventoryGateStatus.js, saas-panel/src/lib/inventoryGateStatus.test.js, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/components/InventoryManualEntryGrid.jsx, CHANGELOG.md.

Tests: Admin tests 130/130 PASS, including 5 new gate status tests. Admin lint 0 errors and 31 warnings, unchanged from baseline. Admin production build PASS. Focused backend inventory gate, operations and UOM tests 6/6 PASS on isolated MySQL. On the isolated fixture with all eight gates on, the UI gate logic matched the backend gate logic for all 256 gate combinations. Both transfer directions completed Save draft, Submit, Approve, Mark in transit and Receive with conserved combined stock, two audit rows per transfer, and duplicate draft, step and concurrent receive requests rejected. Adjustment, bulk and Excel writes replayed as duplicates and rejected stale balances. Website stock was unchanged. Browser checks on the isolated fixture confirmed the banner, transfer header, both preview directions and movement history text, with the dashboard controls unchanged.

Remaining risks: the Shop Stock, Warehouse Stock, physical count and BUSY adjustment screens still say their own workflows keep operational stock writes off, which remains true for those workflows. Stock Movement History shows received transfers as applied stock audit rows. Deployment status: not deployed; pending GitHub CI and owner approval.

## [Fix] Customer profile dropdown overlap

28 December 2026. The customer profile dropdown sat inside a header layer stacked below the category navigation bar, so Profile Dashboard was covered. While the profile dropdown is open, that layer is raised above the category bar. The dropdown keeps its position below the profile icon, closes on outside clicks and Escape, and keeps Profile Dashboard and secure logout. The category navigation, header layout, logo, search box, cart and wishlist are unchanged.

Files: frontend/src/components/Navbar.jsx, frontend/test/header-dropdowns.test.js, CHANGELOG.md.

Tests: Storefront tests 23/23 and 27/27 PASS. Storefront lint 0 errors and 1 warning, unchanged from baseline. Storefront production build PASS. Browser checks covered desktop and tablet layouts, outside-click closing, Escape, Profile Dashboard navigation and customer logout revocation.

Remaining risks: the profile icon is not shown below 768px, where mobile customers use the existing Profile menu entry. Between 768px and about 900px the existing header layout extends past the viewport. Deployment status: not deployed; pending GitHub CI and owner approval.

## [Fix] Admin sidebar Logout button

28 December 2026. The admin sidebar had no Logout control. A Logout button with a red icon now sits in a fixed footer below the scrollable navigation for every admin role, on desktop and in the mobile drawer. It uses the existing `/admin/logout` session revocation handler, clears the local admin session and replaces the current history entry with the admin login page. Existing menu items, permissions, icons and styling are unchanged. The admin panel has no collapsed sidebar layout, so none was added.

Files: saas-panel/src/App.jsx, saas-panel/src/components/Sidebar.jsx, saas-panel/src/lib/sidebarLogout.test.js, CHANGELOG.md.

Tests: Admin tests 125/125 PASS, including 7 new sidebar logout tests. Focused backend authentication and admin tests 12/12 PASS on isolated MySQL. Admin lint 0 errors and 31 warnings, unchanged from baseline. Admin production build PASS. Isolated Super Admin, Staff and Technical Developer sessions were revoked on logout and then received 401 from protected APIs. Desktop and mobile browser checks confirmed the fixed footer, logout for each role and that browser Back stays on the login page.

Remaining risks: none known beyond the existing release risks. No database migration or inventory change. Deployment status: not deployed; pending GitHub CI and owner approval.

## [Release] Final release closure for stock-save performance and authentication security

28 December 2026. Release candidate on top of `404c4ae5c53652f704cfdf1be70a60cace1ef2b8`. The completed UOM, inventory, breadcrumb, catalog, image and authentication corrections are preserved.

Inventory performance: each stock save previously refreshed low-stock alerts for the whole catalog and repeated schema detection and full unit-configuration loads. Single-product stock changes now refresh only that product's alerts. The full refresh reads stock and alert state in two queries, skips unchanged rows, and claims each low-stock transition atomically before creating one notification. A failed notification insert releases the claim so the next refresh retries it. Schema probes are reused within one stock-save request, unit configuration is loaded for the adjusted product only, and the foreign-key schema probe uses a scoped subquery. Stock writes, audit history and transactions are unchanged. On the 6,003-product isolated fixture, stock save fell from an average of 20,876 ms to 254 ms.

Customer authentication: OTPs are stored as keyed digests in the existing `users.otp` column. Each OTP allows 5 attempts and a 30-second server-side resend cooldown, with additional 15-minute per-contact limits. Development OTPs are returned only in development or test when explicitly enabled. Changing or removing a mobile number or email requires a one-time code. The storefront clears signed-in state when a session expires or is revoked, and customer logout revokes the authenticated session. Nimbus delivery is unchanged.

Orders and checkout: order, invoice, payment status, payment verification, return and review submission endpoints require the authenticated customer, and lookups are limited to that customer's orders. Checkout quote, Razorpay order and order creation bind the authenticated customer. The read-only payment preview stays public. The storefront continues to use the existing `/customer` checkout routes.

Admin authentication: logout revokes the admin token by recording its SHA-256 hash in the existing `admin_auth_otps` table. Admin OTPs use a cryptographic random source, a 30-second resend cooldown and atomic attempt counting. Technical Developer accounts keep their module access. Only a Super Admin can change Super Admin accounts, assign the Technical Developer role, or remove a Technical Developer.

No database migration or dependency was added. The three enabled internal adjustment gates stay on and the bulk, Excel and transfer gates stay OFF. Website stock synchronization, BUSY API and Google Sheets synchronization remain OFF. Android remains on HOLD.

Files: backend/controllers/admin.controller.js, backend/controllers/admin-modules.controller.js, backend/controllers/auth.fallback.controller.js, backend/controllers/checkout.controller.js, backend/controllers/customer.controller.js, backend/controllers/expansion.controller.js, backend/controllers/order.controller.js, backend/controllers/product.fallback.controller.js, backend/controllers/removal-requests.controller.js, backend/middleware/customer-auth.middleware.js, backend/routes/admin.routes.js, backend/routes/auth.routes.js, backend/routes/checkout.routes.js, backend/routes/expansion.routes.js, backend/routes/order.routes.js, backend/routes/product.routes.js, backend/scripts/ensure-admin-modules-schema.js, backend/services/admin-session.js, backend/services/customer-otp.js, backend/services/inventory-schema-compat.js, backend/services/inventory-unit-config.js, backend/services/inventory-uom-conversion.service.js, backend/services/schema-probe-cache.js, backend/services/staff-role-guard.js, backend/test/customer-otp-flow-runner.js, backend/test/otp-exposure.test.js, backend/test/release-closure-security.test.js, backend/test/release-closure-security-runner.js, backend/test/step49b-posting-isolated.test.js, frontend/src/context/AppContext.jsx, frontend/src/lib/api.js, frontend/src/lib/customerCart.js, frontend/src/pages/Login.jsx, frontend/src/pages/Profile.jsx, frontend/test/customer-session.test.js, CHANGELOG.md.

Tests: Isolated MySQL 8.0 backend suite 1427 tests, pass 1412, fail 0, skipped 15. Isolated MariaDB 10.11 backend suite 1427 tests, pass 1414, fail 0, skipped 13. The earlier STEP49-B MySQL timeouts coincided with host standby; the HTTP test now seeds its own fixture when needed, and both STEP49-B tests passed on both engines. The MariaDB UOM adjustment test fell from about 155 seconds to 13 seconds after the foreign-key probe change. STEP51 isolated inventory test PASS on `gc_51_itest`. Storefront tests 20/20 and 27/27 PASS, lint 0 errors and 1 warning, production build PASS. Admin tests 118/118 PASS, lint 0 errors and 31 warnings, production build PASS. Desktop and mobile browser checks covered OTP login and cooldown, profile contact verification, cart, checkout quote, session revocation, logout, admin stock adjustment and admin logout revocation. Prior checkout, Razorpay, Excel import, RBAC, idempotency and stock conservation behavior were preserved.

Remaining risks: 535 production products still need explicit Super Admin unit confirmation, and the catalog correction workbook lists the remaining data gaps. Real Nimbus OTP delivery needs owner approval after deployment. Contact-change codes and the 15-minute OTP limits are held in process memory and reset on restart. One production order has no linked customer and is not visible through customer lookup. Deployment status: not deployed; pending GitHub CI on the release SHA and owner approval.

## [Release] Consolidated inventory UOM, catalog and authentication

28 December 2026. Consolidated release candidate on top of production SHA `00560abecc9c48c34009aedaa271400f896a35d1`.

Inventory UOM: the `Pcs.` to PCS alias correction is kept. Add, Edit, Remove, bulk entry, Excel import and transfers use each product's verified units and stored conversion factors, including PCS, SET, PKT, GRO, BOX and PACK. A blank bulk or Excel UOM uses the product's verified unit. Transfers convert into the base stock unit and post the already converted quantity on receipt. Super Admin can confirm one missing stock unit or up to 100 explicitly selected products at a time, with a reason and confirmation. No unit is preselected, existing configurations are not overwritten, and stock quantities are not changed. Failed stock saves show the reason in the adjustment form or in a list of unsaved rows.

Breadcrumbs: the product page had a hardcoded `Home > Writing Essentials > Product` trail. The product API now returns the stored category hierarchy for the primary `products.category_id`, falling back to the primary or lowest membership. Inactive or missing levels are skipped. Visible breadcrumbs and the SEO BreadcrumbList use the same trail. Category assignments were not changed.

Images: pipe-joined gallery URLs are split on the storefront and during product import. Failed product images show a neutral placeholder, and the listing page no longer substitutes unrelated sample images. No image rows were changed in the database.

Customer authentication: OTP generation uses a cryptographic random source. Concurrent duplicate OTP requests update the existing customer instead of falling back to the mock store, which could expose the OTP. Production now fails closed when the OTP store is unavailable. The storefront shares one session refresh across concurrent requests, revokes the current refresh token on logout after access expiry, restores cart images and variant details, keeps addresses loading when a cart sync fails, clears addresses and orders on logout, and adds a 30-second resend countdown.

No database migration or dependency was added. The three enabled internal adjustment gates stay on and the remaining inventory gates stay OFF. Website stock synchronization, BUSY API, Google Sheets synchronization and unrelated historical posting remain OFF. `GC_ISOLATED_TEST` remains unset on production. Android remains on HOLD.

Files: backend/controllers/admin-modules.controller.js, backend/controllers/auth.fallback.controller.js, backend/controllers/expansion.controller.js, backend/controllers/product.fallback.controller.js, backend/routes/admin.routes.js, backend/services/inventory-movement-engine.js, backend/services/inventory-movement-workflow.service.js, backend/services/inventory-product-uom.service.js, backend/services/inventory-stock-write.js, backend/services/inventory-unit-config.js, backend/services/inventory-uom-conversion.service.js, backend/services/product-breadcrumb.js, backend/services/product-image-refs.js, backend/services/seo.service.js, backend/services/stock-detail.js, backend/test/customer-otp-flow-runner.js, backend/test/customer-otp-flow.test.js, backend/test/internal-inventory-operations-isolated.test.js, backend/test/product-breadcrumb.test.js, backend/test/step53-uom-adjustment.test.js, frontend/src/context/AppContext.jsx, frontend/src/lib/api.js, frontend/src/lib/customerCart.js, frontend/src/lib/productBreadcrumb.js, frontend/src/lib/productImages.js, frontend/src/main.jsx, frontend/src/pages/ConnectedProductDetail.jsx, frontend/src/pages/Login.jsx, frontend/src/pages/WritingEssentials.jsx, frontend/test/customer-cart.test.js, frontend/test/product-breadcrumb.test.js, frontend/test/product-images.test.js, saas-panel/src/components/BulkUnitConfigPanel.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryDashboardUi.js, saas-panel/src/lib/inventoryDashboardUi.test.js, saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/pages/StockTransferWorkspace.jsx, CHANGELOG.md.

Tests: Isolated MariaDB 10.11 backend suite 1420 tests, pass 1407, fail 0, skipped 13. Isolated MySQL 8.0 backend suite 1420 tests, pass 1403, fail 2, skipped 15. Both MySQL failures came from a STEP49-B schema initialization timeout in unchanged setup code; the same file passed 2/2 on a fresh isolated database. STEP51 isolated inventory test PASS on `gc_51_itest`. Isolated API checks 56/56 PASS, plus bulk and Excel stock writes with gates enabled only on the isolated fixture. Storefront tests 18/18 and 27/27 PASS, lint 0 errors and 1 warning, production build PASS. Admin tests 118/118 PASS, lint 0 errors and 31 warnings, production build PASS. Desktop and mobile browser checks covered breadcrumbs, catalog, images, mocked customer OTP, cart, checkout quote, logout, admin UOM configuration and stock adjustment. Prior checkout, Razorpay, Excel import, RBAC, idempotency and stock conservation behavior were preserved.

Remaining risks: 535 production products still need explicit Super Admin unit confirmation. Real OTP delivery has not been verified and needs owner approval. Catalog data gaps and 22 invalid stored image references remain in production data. Existing security limitations remain, including plaintext OTP storage, no per-OTP attempt limit, UI-only resend cooldown, and an Admin JWT that stays valid after logout. Deployment status: not deployed; pending GitHub CI on the release SHA and owner approval.

## [Local] Live inventory UOM adjustment blocker

28 December 2026. Super Admin stock adjustment on the live dashboard failed with “Verified UOM conversion is missing” after the first three internal gates were enabled. The dashboard always sent `Pcs.`, while production PCS is stored as alias `pcs` and unit print name `Pcs.`. Alias lookup did not match `Pcs.`, so verified conversion failed. Configured PCS products could still pass through a piece fallback, but 535 products have no active unit configuration and 695 configured products use a non-PCS main unit, so the default form cannot save those 1,230 products. Existing admin screens can display historical UOM, but they do not provide a single-product or bulk UOM write path. Alias lookup now accepts a unique punctuation-insensitive match and the verified unit print name, so `Pcs.`, Box, Pack, Set, Dozen and the other stored units resolve without assigning Pieces to every product. Historical adjustment writes no longer invent factor 1 when a verified conversion is missing. The adjustment form defaults to the product’s verified unit, lists only units with a stored conversion, and lets Super Admin confirm a missing base unit with an explicit 1:1 identity conversion. Confirmation does not change stock quantities. Production gates, website stock, BUSY, Google Sheets and Android were not changed. This correction is local only and is not deployed.

Files: backend/services/inventory-unit-config.js, backend/services/inventory-uom-conversion.service.js, backend/services/inventory-stock-write.js, backend/services/inventory-product-uom.service.js, backend/services/stock-detail.js, backend/controllers/expansion.controller.js, backend/routes/admin.routes.js, backend/test/step53-uom-adjustment.test.js, saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryDashboardUi.js, saas-panel/src/lib/inventoryDashboardUi.test.js, CHANGELOG.md.

Tests: Alias and dashboard helper tests PASS. Isolated historical adjustment tests PASS on MySQL 8.0 3308 and MariaDB 10.11 3312, covering `Pcs.` to PCS, SET identity, Box factor 12, missing-config rejection, confirmed 1:1 base conversion without changing website stock, duplicate unit confirmation, and durable ledger posting with the verified config id. Q4-B conversion compatibility PASS on both engines. Step 51 piece fallback remains available only when conversion tables are absent. Local admin UI on an isolated historical catalog defaulted a PCS product to Pcs, a SET product to SET, and blocked an unconfigured product until Super Admin confirmed SET with a 1:1 conversion; website stock stayed 7. Prior stock quantities, audit history, permissions, decimal conversion and duplicate request protection stayed unchanged. Remaining risk: live production still runs the previous release until an owner-approved deploy. The 535 unconfigured products still need Super Admin unit confirmation after that deploy. Remaining posting gates stay OFF. Deployment status: not deployed.

## [Production] Internal inventory first-gate activation

28 December 2026. Production remains on SHA `00560abecc9c48c34009aedaa271400f896a35d1` at `/opt/goldencreation/releases/20261228T043528Z`. Shared and release environment files were backed up, then `INTERNAL_PHYSICAL_INVENTORY_ENABLED`, `INTERNAL_STOCK_HISTORY_WRITES_ENABLED`, and `INTERNAL_STOCK_ADJUSTMENT_ENABLED` were set true. `goldencreation-api` was restarted with the updated environment. Effective single-adjustment and history writes are on. Bulk, Excel import, transfer, and transfer-completion gates remain OFF. `GC_ISOLATED_TEST` remains unset. Website stock writes, BUSY API, Google Sheets sync, and unrelated historical posting remain disabled. Android remains on HOLD. No deployment, migration, restore, or direct SQL stock adjustment was performed. The designated Super Admin stock adjustment has not yet been verified, so the remaining internal gates stay OFF.

Files: production `/opt/goldencreation/shared/.env` and `/opt/goldencreation/current/.env` only. CHANGELOG.md records the activation.

Tests: Production preflight confirmed SHA, health, gates previously OFF, and physical stock digest `ba1e6242e950d2032c5ca22c361c77146e8dd150ab1a3be9bfe1c26d91b55062`. After restart, PM2 online, API health OK, adjustment write allowed, bulk/Excel writes refused, website/catalog/admin HTTP 200, stock digest and audit row count unchanged. Remaining risk: remaining gates stay OFF until the designated Super Admin adjustment is verified. Deployment status: no new deployment; first three gates enabled on the existing release.

## [Release] Internal inventory operational gates and dashboard table

26 December 2026. Owner-approved internal inventory release on top of deployed SHA `4c446452ce384126a98c6990fb8819156e859dc7`. Dedicated default-OFF internal physical inventory gates now cover single Shop/Warehouse Add/Edit/Remove, bulk stock entry, Excel stock import, Shop-to-Warehouse transfer, Warehouse-to-Shop transfer, approved transfer completion, and stock history writes. Isolated synthetic databases keep the existing isolated posting behavior. Production `goldencreation_db` does not become writable because `GC_ISOLATED_TEST` is set. `POSTING_GATES.productionPostingEnabled` stays false. Count, purchase, sales, BTC, BUSY, website, and Google Sheets posting paths stay OFF. Dashboard writes now send an explicit source so bulk and Excel use their own gates. Transfer receipt posts stock only when the matching internal direction and completion gates are on, or when isolated posting is enabled. Direct `/inventory/posting/transfers` remains isolated-only. The inventory table is taller and the Actions column stays sticky on the right. No database migration was added. Production env currently has no `INTERNAL_*` flags and no `GC_ISOLATED_TEST`. Inventory posting remains OFF. Android remains on HOLD.

The SHA-direct deploys of `9a4ef95ef677d08d191e3bf72afe6f3e5c0ffefa`, `42da3012ab2654817ee4115042ac3fc55f3a86b6`, and `c751d318bfcff9380a99b0199458b639eb04539d` stopped before switching production. Isolated tests run with a temporary `HOME`, so the MariaDB client could not read `/root/.my.cnf`. Production stayed on `/opt/goldencreation/releases/20261226T125135Z`. The isolated test now keeps the GitHub CI and local root TCP path. On a VPS port-3306 root denial it uses an explicit MariaDB client defaults file, creating only a uniquely named `gc_internal_<pid>_<time>_itest` schema and granting `gc_ci_user` access to that schema on the account hosts that actually exist. Production database names are refused. Cleanup drops only the schema created by that test process.

Files: backend/services/inventory-internal-gates.js, backend/services/inventory-posting-engine.js, backend/services/inventory-posting.service.js, backend/services/inventory-movement-workflow.service.js, backend/controllers/expansion.controller.js, backend/controllers/inventory-klm.controller.js, backend/test/internal-inventory-gates.test.js, backend/test/internal-inventory-operations-isolated.test.js, backend/test/internal-inventory-schema-guard.js, backend/test/internal-inventory-schema-guard.test.js, saas-panel/src/index.css, saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/StockTransferWorkspace.jsx, CHANGELOG.md.

Tests: Internal gate unit tests 3/3 PASS. Isolated schema-guard tests PASS. Isolated internal operations PASS on MySQL 8.0 3308 and MariaDB 10.11 3312, covering default-OFF, gated Add/Edit/Remove, duplicate request identity, concurrent expected-balance protection, negative stock rejection, variant posting block, Shop-to-Warehouse and Warehouse-to-Shop conservation, staff receipt rejection, audit previous/new quantity, and unchanged website stock. VPS focused authentication probe PASS with temporary `HOME` and `--defaults-extra-file=/root/.my.cnf`: disposable `gc_internal_<pid>_<time>_itest` schema created and dropped, production stock digest `ba1e6242e950d2032c5ca22c361c77146e8dd150ab1a3be9bfe1c26d91b55062` and orders unchanged. A later focused VPS run of `4cdd87a830ba3560770b37d881d325f3bffde167` authenticated successfully, then stopped because `gc_ci_user` exists only as `@localhost` and the test granted `@127.0.0.1`. After granting the existing isolated account hosts, the focused VPS isolated operations test PASS with default-OFF gates, enabled isolated operations, duplicate posting protection, transfers, and stock conservation. Production stock digest and orders stayed unchanged. GitHub CI on `9a4ef95ef677d08d191e3bf72afe6f3e5c0ffefa`, `42da3012ab2654817ee4115042ac3fc55f3a86b6`, `c751d318bfcff9380a99b0199458b639eb04539d`, and `4cdd87a830ba3560770b37d881d325f3bffde167` passed backend MySQL 8.0, MariaDB 10.11, storefront, and admin. Production remained `/opt/goldencreation/releases/20261226T125135Z`, SHA `4c446452ce384126a98c6990fb8819156e859dc7`. Prior checkout, Razorpay, Excel import, and isolated posting behavior were preserved. Remaining risks: GitHub CI must pass on the isolated-test authentication commit before the next SHA-direct deploy; production posting stays OFF until a later owner-approved env activation with a designated SKU and quantity. Deployment status: deploys of `9a4ef95`, `42da301`, and `c751d31` stopped during VPS isolated tests; production was not switched. The focused VPS isolated operations check of `4cdd87a` also stopped before release switch.

## [Release] Inventory dashboard UI, Staff Excel export, and mysql2 3.27.0

26 December 2026. Approved application release on top of deployed inventory commit `3e08e7ba3a9b49c631feb11a36a5341bda9020a7`. The inventory dashboard now uses colored summary cards, filter chips, stock badges, and a status legend. Listed products are blue, not recorded is grey, unverified is purple, low stock is amber, verified in stock is green, and verified out of stock is red. Row actions are compact 16px icons with tooltips and accessible labels. The inventory table keeps sticky headers, sticky Image and Product columns, and horizontal and vertical scrollbars. Staff website-product Excel export permission checks now receive arrays, so authorized Staff export succeeds and inventory-only Staff remains rejected. Backend `mysql2` is pinned to patched `3.27.0`. Local database connections keep the previous MySQL 8 authentication behaviour by explicitly allowing public-key retrieval on the trusted local path, because `3.27.0` disables that retrieval by default. GitHub MySQL CI and isolated tests use that same local connection setting. Production schema, posting, website/BUSY/Google Sheets stock synchronization, Android, and Admin JWT logout were not changed. PR #8 is not merged by this release.

Files: saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/lib/inventoryDashboardUi.js, saas-panel/src/lib/inventoryDashboardUi.test.js, saas-panel/src/index.css, backend/routes/admin.routes.js, backend/test/admin-export-permissions.test.js, backend/package.json, backend/package-lock.json, backend/config/db.js, backend/test/order-number-safety.test.js, .github/workflows/ci.yml, CHANGELOG.md, and the backend MySQL connection sites that keep the previous local authentication behaviour under mysql2 3.27.0.

Tests: Isolated MariaDB 10.11 backend suite 1407 tests, pass 1394, fail 0, skipped 13. Isolated MySQL 8.0 backend suite 1407 tests, pass 1392, fail 0, skipped 15. Storefront lint 0 errors, 1 pre-existing warning; storefront tests 11/11 PASS; storefront production build PASS; storefront audit 0. Admin lint 0 errors, 31 pre-existing warnings; admin inventory and image tests 14/14 PASS; admin production build PASS; admin audit 0. Backend `npm audit --omit=dev` 0; installed `mysql2` 3.27.0. GitHub CI is required on the release SHA before deploy. Prior Razorpay, checkout, Excel import, inventory write, and currently deployed production functionality remain in the base commit `3e08e7ba3a9b49c631feb11a36a5341bda9020a7`. Remaining risks: Admin JWT logout still does not revoke the 8-hour token; inventory posting remains OFF; Android remains on HOLD. Deployment status: pending SHA-direct deploy after CI.

## [Local] Inventory UI, catalog, and authentication closure

26 December 2026. Closed the remaining local inventory UI, catalog, Staff Excel export, customer authentication, mysql2, and admin logout review items without redesigning the inventory dashboard. Staff website-product export failed because export permission rules returned a string and `requireModulePermission` called `permissions.some`. Export permission rules now return arrays, and the permission checker normalizes any remaining scalar rule to an array. Existing role restrictions were preserved: Staff with `products` can export, Staff with only `inventory` is rejected, and Super Admin export still succeeds. Isolated `gc_ci` received the canonical `customer_sessions` table. Isolated `gc_51_itest` received the missing canonical catalog columns required by public listing, details, variants, and website export. Local `mysql2` was pinned to patched `3.27.0`. Production schema, production `mysql2`, production customer data, posting, and Android were not changed. No commit, push, or deployment was performed. Inventory posting remains OFF. Android remains on HOLD.

Files: backend/routes/admin.routes.js, backend/test/admin-export-permissions.test.js, backend/package.json, backend/package-lock.json, CHANGELOG.md.

Tests: Focused backend export, catalog, import, OTP, inventory, and mysql2 helper tests 43/43 PASS. Admin inventory UI helper tests 12/12 PASS. Storefront catalog tests 19/19 PASS. Isolated customer OTP request, invalid OTP, expired OTP, valid login, session create, refresh, profile, and logout PASS. Isolated authorized Staff export 200, inventory-only Staff export 403, Super Admin export 200 with unchanged 57-column workbook headers. Public catalog listing, details, variants, and SKU/barcode search PASS on the complete isolated catalog database and, after isolated column repair, on the inventory fixture. Local inventory UI still showed 6003 listed products, compact action icons, colored summary cards, Import Excel, Download stock template, and Export XLSX. Super Admin website-product export from the catalog admin UI downloaded an 8345-byte workbook. Admin and storefront production builds succeeded. Backend, admin, and storefront `npm audit --omit=dev` reported 0 vulnerabilities. Production read-only checks confirmed `customer_sessions` exists with canonical columns, unique refresh hash, user/session index, users foreign key, and 240 rows; production health 200; production `mysql2` 3.24.3; production lockfile `mysql2` 3.24.3; production global and application session SQL modes do not include `NO_BACKSLASH_ESCAPES`; sanitized authentication logs showed no recent `customer_sessions` or login-session table errors. Prior checkout, Razorpay, Excel import, and inventory write behavior were not modified. Remaining risks: production still runs `mysql2` 3.24.3 until a separately approved deploy of the local 3.27.0 pin; admin JWT logout still only logs activity and does not revoke the 8-hour token; production authenticated customer click-through was not completed without owner login. Deployment status: not deployed.

## [Local] Inventory UI colors and catalog/auth compatibility verification

26 December 2026. Local inventory dashboard colors were applied without changing stock-status business logic or labels. Listed products are blue, not recorded is grey, unverified is purple, low stock is amber, verified in stock is green, and verified out of stock is red. Summary cards, filter chips, Shop/Warehouse cells, and the status legend use subtle backgrounds, readable values, and status icons. Compact action icons, tooltips, sticky columns, and table scrollbars were kept. Catalog mutations were limited to the isolated local `gc_ci` database. Customer and admin mutation checks used isolated accounts and mocked OTP/email delivery. No production database write, migration, backup restore, commit, push, or deployment was performed. Inventory posting remains OFF. Android remains on HOLD.

Files: saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/lib/inventoryDashboardUi.js, saas-panel/src/lib/inventoryDashboardUi.test.js, CHANGELOG.md, outputs/step53-inventory/inventory-dashboard-colors-local.png, outputs/step53-inventory/inventory-verified-instock-local.png.

Tests: Inventory and catalog admin helper tests 14/14 PASS. Storefront catalog tests 27/27 PASS. Focused backend inventory, catalog, import, and OTP tests 31/31 PASS. Admin lint 0 errors, 31 pre-existing warnings. Storefront lint 0 errors, 1 pre-existing warning. Admin and storefront production builds succeeded. Local browser verification covered colored inventory cards, chips, Shop/Warehouse badges, verified in-stock green, compact icons, and table scroll. Isolated catalog listing, SKU/barcode search, filters, edit form, variants controls, image upload, inactive storefront hide, Super Admin Excel export, and existing stock display passed. Production read-only checks covered health, product listing, Parker search, SKU/barcode search, category and brand filters, pagination, product details, variants, website stock display, unauthenticated admin/customer 401, and cart/checkout/profile login redirects. Prior checkout, Razorpay, Excel import, and inventory write behavior were not modified. Remaining risks: Staff Excel export still returns `permissions.some is not a function`; isolated databases lack `customer_sessions`, so customer login cannot create a session; authenticated production admin and customer click-through was not completed without owner login; lockfile `mysql2` 3.24.3 remains the high npm audit finding and was not force-fixed. Deployment status: not deployed.

## [Local] Inventory dashboard compact action icons and table scrollbars

26 December 2026. Local frontend UI only. The `/inventory` dashboard row actions are icon-only: green PlusCircle for Add Stock, blue Pencil for Edit Stock, red MinusCircle for Remove Stock, purple History for Stock History, and teal ArrowLeftRight for Transfer Stock. Each action is a 32px control with a 16px icon, 6px gap, hover tooltip, accessible label, and keyboard focus ring. The inventory table uses a viewport-responsive height with sticky headers, sticky Image and Product columns, wrapping product names, a 10px grey horizontal scrollbar, and a 10px grey vertical scrollbar inside the table container. Existing filters, summary cards, stock labels, bulk entry, Excel import, export, and stock modals were preserved. No backend change, database migration, stock write, posting activation, commit, push, or deployment was performed.

Files: saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/index.css, CHANGELOG.md, outputs/step53-inventory/inventory-dashboard-ui-local.png.

Tests: Inventory UI helper tests 9/9 PASS. Admin lint 0 errors, 31 pre-existing warnings. Local browser verification on `http://127.0.0.1:5174/inventory` covered icon-only actions, Add Stock tooltip, Stock History modal open/close, sticky headers after vertical scroll, sticky Product column after horizontal scroll at 1280px, Shop not counted filter, and no full-page horizontal overflow. Full backend, frontend storefront, and production builds were not run. Prior checkout, Razorpay, Excel import, and inventory write behavior were not modified. Remaining risks: summary cards remain the existing white cards with the Low stock value in yellow, because colored summary-card styling was not present in the current dashboard source; production deployment of this UI is not approved. Deployment status: not deployed.

## [Production] STEP53 F7, STEP52, and inventory release deployed with posting OFF

26 December 2026. Owner-approved production F7 and STEP52 migrations were applied to `goldencreation_db` after F5 preflight, a short write freeze, and a fresh verified backup. F7 added nullable `posting_identity` and the Active Warehouse location. STEP52 widened all five audit quantity columns to `DECIMAL(20,6)`. Audit rows, IDs, historical values, Shop/Warehouse stock, website stock, and order identity remained unchanged. PR #8 was not merged. The existing `deploy.sh` process deployed candidate `3e08e7ba3a9b49c631feb11a36a5341bda9020a7` directly by SHA. Inventory posting, website stock writes, BUSY API, and Google Sheets sync remain OFF. Android remains on HOLD.

Files: CHANGELOG.md, D:\gc-step53-work\STEP53-prod-migrate.sh, D:\gc-step53-work\logs\step53-prod-migrate-20261226.log, D:\gc-step53-work\logs\step53-prod-f7-verify-20261226.txt, D:\gc-step53-work\logs\step53-prod-deploy-20261226.log, D:\gc-step53-work\logs\step53-prod-release-complete.txt.

Tests: F5 32 PASS and the expected Warehouse uniqueness FAIL before F7. F7 verification PASS. STEP52 decimal and conservation checks PASS. Deploy isolated tests pass 1366, fail 0, skipped 40. Live website, catalog, product, cart-login, admin login, API health, and inventory auth gate verified. Authenticated inventory dashboard click-through was not completed without a production admin password. Remaining risks: inventory posting activation is not approved; PR #8 remains unmerged; deploy reported 1 high npm audit finding. Deployment status: deployed SHA `3e08e7ba3a9b49c631feb11a36a5341bda9020a7` at `/opt/goldencreation/releases/20261226T080803Z`.

## [Local] STEP53 isolated restore, F7 rehearsal, and STEP52 rehearsal passed

26 December 2026. The G7L grant check failed closed because `mariadb --batch` doubled backslashes in the stored schema pattern. Successor `STEP49G7M-isolated-restore-command.sh` compares the stored grant on the server and reads `SHOW GRANTS` in raw mode. The failed schema `gc_49g7_restore_20261226T070215Z` and user `g7r_20261226T070215Z` were preserved. G7M inspection passed. Isolated restore and both F7 passes succeeded on `gc_49g7_restore_20261226T073912Z`. The corrected STEP52 helper widened the five isolated audit quantity columns to `DECIMAL(20,6)` twice, with audit rows, IDs, historical values, and stock aggregates unchanged. Production `goldencreation_db` was not migrated. Production audit reorder columns remain `int(11)`. Backup checksum, PM2, and API health remained unchanged. Android remains on HOLD. Production remains NO-GO pending separate owner approval.

Files: CHANGELOG.md, D:\GoldenCreation-Release\STEP49G7M-isolated-restore-command.sh, D:\GoldenCreation-Release\STEP49G7M-offline-inspect-tests.py, D:\GoldenCreation-Release\STEP49G7L2-step52-isolated-rehearsal.sh, D:\gc-step53-work\logs\step53-isolated-rehearsals-complete.txt.

Tests: G7L offline tests 72/72 PASS. G7M offline tests 78/78 PASS. G7M inspection exit code 0. Isolated restore exit code 0. STEP52 helper exit code 0. Remaining risks: production F7, production STEP52, PR merge, deployment, and inventory posting are not approved. Deployment status: not deployed.

## [Local] STEP53 isolated restore stopped on grant verification

26 December 2026. Owner-approved isolated G7L restore and F7 rehearsal were started against the verified production backup. Dump inspection and adjusted-copy verification passed. G7L created isolated schema `gc_49g7_restore_20261226T070215Z` and restricted user `g7r_20261226T070215Z`, then stopped because the stored schema grant check failed. SQL import, F7 rehearsal, and STEP52 rehearsal were not executed. The grant itself is limited to the isolated schema. The check failed because `mariadb --batch` returns the escaped `mysql.db` pattern with doubled backslashes and G7L escapes that pattern again before `LIKE`. The guard was not bypassed. Production schema, backup checksum, PM2, and API health remained unchanged. A corrected local STEP52 helper was prepared and not transferred. Android remains on HOLD. Production remains NO-GO.

Files: CHANGELOG.md, D:\gc-step53-work\logs\step53-isolated-restore-f7-step52-rehearsal.txt, D:\GoldenCreation-Release\STEP49G7L2-step52-isolated-rehearsal.sh.

Tests: Pre-restore safety checks PASS. Isolated restore stopped at grant verification. Isolated table count 0. Production posting_identity column count 0. Backup SHA-256 `cd4cebb672ca697e6814f409864b23f638c09320e743b2f31fe97d190b0d80fd`. API health OK. Remaining risks: isolated restore is incomplete; F7 and STEP52 rehearsals have not run; production remains NO-GO. Deployment status: not deployed.

## [Local] STEP53-C2B G7L secure transfer and VPS inspection-only

26 December 2026. G7L and the STEP52 isolated rehearsal helper were transferred to `srv1675756.hstgr.cloud` with a no-overwrite procedure and verified. G7K remained unchanged. G7L inspection-only was executed against `/opt/goldencreation/backups/db/pre-step53-inventory-20261226T054834Z.sql`. The completed inspection exited 0 with `STEP49_G7_INSPECT_RESULT=PASS`, `database_write=no`, `unsupported=0`, `sandbox_header=1`, and `expected_base_table=166`. No restore database, restore user, GRANT, SQL import, STEP52 rehearsal, production migration, deployment, PM2 restart, commit, push, or PR merge was performed. The original backup checksum remained `cd4cebb672ca697e6814f409864b23f638c09320e743b2f31fe97d190b0d80fd`. Android remains on HOLD. Production remains NO-GO.

Files: CHANGELOG.md, D:\gc-step53-work\logs\step53-c2b-g7l-inspection.txt. Remote files created: `/root/STEP49G7L-isolated-restore-command.sh`, `/root/STEP49G7L-step52-isolated-rehearsal.sh`. Preserved: `/root/STEP49G7K-isolated-restore-command.sh`, C2 evidence, and inspection workdirs.

Tests: Local and remote G7L size 76686 SHA-256 `0906778474ba0b0934ad625e32e09b48c6e71cb2d76c3ffe778d00e9d9013f73`; STEP52 helper size 12515 SHA-256 `48d232486f487a94dedab95f5ade901f59c3385d9920f4b31e74d99e5b1ca071`; both mode 700 root:root; remote `bash -n` PASS. Preflight and postflight PASS for backup, sidecar, clean candidate checkout, three migration checksums, current release, PM2 online, API health, and zero isolated restore schemas/users. Inspection exit code 0. Remaining risks: isolated restore and STEP52 rehearsal have not been executed; the prepared STEP52 helper expects a `database=` line that the G7L restore defaults file does not currently write, so the helper would fail closed before ALTER; production remains NO-GO. Deployment status: not deployed.

## [Local] STEP53-C2A G7L sandbox-header compatibility and STEP52 rehearsal preparation

26 December 2026. Local preparation only. Created `D:\GoldenCreation-Release\STEP49G7L-isolated-restore-command.sh` as a successor to the preserved G7K script. G7K was not edited. The G7L SQL guard recognizes only the exact MariaDB 10.11.16 sandbox header `/*M!999999\- enable the sandbox mode */` at the beginning of a dump, then independently inspects any SQL that follows it. Other MariaDB executable comments, malformed or misplaced sandbox headers, and backslash client commands remain rejected. The legitimate header is preserved in the adjusted restore copy. A separate isolated STEP52 rehearsal helper was prepared and not executed. No VPS transfer, restore, database creation, SQL migration, production write, backup change, deployment, PM2 restart, commit, push, or PR merge was performed. Android remains on HOLD. Production remains NO-GO.

Files: D:\GoldenCreation-Release\STEP49G7L-isolated-restore-command.sh, D:\GoldenCreation-Release\STEP49G7L-sql-dump-guard.py, D:\GoldenCreation-Release\STEP49G7L-offline-inspect-tests.py, D:\GoldenCreation-Release\STEP49G7L-step52-isolated-rehearsal.sh, D:\gc-step53-work\logs\step53-c2a-g7l-preparation.txt, CHANGELOG.md. Preserved unchanged: D:\GoldenCreation-Release\STEP49G7K-isolated-restore-command.sh, D:\gc-step53-work\logs\step53-c2-inspection.txt, D:\gc-step53-work\logs\step53-c2-inspection-raw.txt, backend/scripts/step52-audit-decimal-migration.sql.

Tests: `bash -n` passed for G7L and the STEP52 helper. Original G7K offline tests 60/60 passed against the unchanged G7K script. G7L offline tests 72/72 passed: the applicable 60 G7K regression checks plus focused sandbox-header, follow-on SQL, malformed/misplaced header, other MariaDB executable-comment, malicious SQL, backslash client-command, multiline INSERT, inspection-only stop, original-backup preservation, unchanged G7K rejection, and STEP52 helper fail-closed checks. Full application regression suites were not rerun. Remaining risks: G7L has not been transferred or inspected on the VPS; the real MariaDB 10.11.16 dump has not been re-inspected with G7L; isolated restore and STEP52 rehearsal have not been executed; production remains NO-GO. Deployment status: not deployed.

## [Local] STEP53-C2 G7K inspection-only verification failed

26 December 2026. Owner-approved G7K inspection-only verification was executed on `srv1675756.hstgr.cloud` against `/opt/goldencreation/backups/db/pre-step53-inventory-20261226T054834Z.sql` and clean review checkout `/opt/goldencreation/predeploy-review-step53-3e08e7b`. Pre-execution checks passed. Inspection stopped with exit code 1 because the MariaDB 10.11.16 dump begins with `/*M!999999\- enable the sandbox mode */`, which the G7K SQL guard classified as `unsupported-statement`. The guard was not bypassed. Restore, CREATE DATABASE, CREATE USER, GRANT, SQL import, production migration, deployment, PM2 restart, commit, push, and PR merge were not performed. The original backup checksum remained `cd4cebb672ca697e6814f409864b23f638c09320e743b2f31fe97d190b0d80fd`. Android remains on HOLD. Production remains NO-GO.

Files: CHANGELOG.md, D:\gc-step53-work\logs\step53-c2-inspection.txt.

Tests: Preflight PASS for SSH, G7K size/checksum/`bash -n`, backup size/checksum/sidecar, candidate HEAD/clean worktree, three migration checksums, current release symlink, PM2 online, and API health. Inspection exit code 1. F7 committed checksums and F7 SQL safety review passed before dump inspection failed. Post-check confirmed backup unchanged, candidate checkout clean, BTC repository untouched, current release unchanged, PM2 online, API health OK, and no `gc_49g7_restore_*` schema or `g7r_*` user created. Remaining risks: inspection is not PASS; G7K execute path rehearses F7 only and does not rehearse STEP52. Deployment status: not deployed.

## [Local] STEP53-C1H SSH recovery, G7K transfer, and clean review checkout

26 December 2026. Resumed after the owner unlocked the existing `goldencreation_dev` key in Windows ssh-agent. BatchMode SSH to `srv1675756.hstgr.cloud` succeeded as root. G7K was transferred to `/root/STEP49G7K-isolated-restore-command.sh` and verified. A separate clean review checkout was created at `/opt/goldencreation/predeploy-review-step53-3e08e7b`. The fresh backup `/opt/goldencreation/backups/db/pre-step53-inventory-20261226T054834Z.sql` and the dirty BTC review repository `/opt/goldencreation/predeploy-review.y9eGpl` were preserved. G7K inspection and restore were not executed. No production database write, migration, deployment, PM2 restart, commit, push, PR merge, or inventory posting was performed. Android remains on HOLD. Production remains NO-GO.

Files: CHANGELOG.md. VPS files created: `/root/STEP49G7K-isolated-restore-command.sh`, `/opt/goldencreation/predeploy-review-step53-3e08e7b`.

Tests: SSH BatchMode login PASS. Local and remote G7K size 74208 and SHA-256 `585961747C07C734506011DFF4517AE0A61D5FCD663188A7F679DF9FC0D83587` matched; remote mode 700 owner root:root; remote `bash -n` PASS. Linux symlink rejection PASS for dump path, checksum sidecar, and backup directory using isolated `/tmp` fixtures. Clean checkout HEAD `3e08e7ba3a9b49c631feb11a36a5341bda9020a7`, dirty count 0, origin `https://github.com/golden-creation/golden-creation.git`. F7 migration `090fca55f3ee1d64b2cd7526cf49e0d1529f911fe208ed4f99387d29a8faa760`, F7 verification `c004493edd1de58d0eeb9d68de7989bb80ce1e96747c3758c67a5b198c14c80d`, STEP52 audit `b28f9b456925c28ac0bfd3bfe531893cbb31ae94fc992b697f623b3e442a0037`. Deployed commit from `/opt/goldencreation/logs/deploy-20261224T081243Z.log`: `64e952215b0b6c1812e83e3d602892a54c0a4055`. Backup size 196646116, SHA-256 `cd4cebb672ca697e6814f409864b23f638c09320e743b2f31fe97d190b0d80fd`, mode 600, owner root:root, sidecar OK. Existing BTC repo remained HEAD `e4b00aecd5bada7b1f65d0cb69ad2a1f5c24bc52` with 52 dirty paths. Remaining risks: G7K inspection-only has not been executed; production remains NO-GO. Deployment status: not deployed.

## [Local] STEP53-C1H SSH recovery stopped before VPS transfer

26 December 2026. SSH recovery, G7K transfer, Linux symlink rejection, clean review checkout, and deployed-commit identification were requested. Existing local keys `goldencreation_dev` and `goldencreation_b40` were tested against `srv1675756.hstgr.cloud` and `187.127.169.81`. The VPS accepted both public keys, then denied login. Both private keys are passphrase-protected, and this session has no unlocked ssh-agent. No new keys were generated. `authorized_keys`, sshd configuration, password authentication, and SSH service state were not changed. G7K was not transferred. The fresh backup `/opt/goldencreation/backups/db/pre-step53-inventory-20261226T054834Z.sql` was not recreated or overwritten. The existing BTC review repository was not modified. No restore, production database write, migration, deployment, PM2 restart, commit, push, PR merge, or inventory posting was performed. Android remains on HOLD. Production remains NO-GO.

Files: CHANGELOG.md.

Tests: Local G7K size 74208 and SHA-256 `585961747C07C734506011DFF4517AE0A61D5FCD663188A7F679DF9FC0D83587` matched. Local `bash -n` passed. SSH BatchMode tests failed with permission denied after the server accepted the offered public keys. Linux symlink rejection was not run because VPS SSH login and local WSL were unavailable. Remaining risks: SSH login is blocked until the existing private keys are unlocked locally; G7K transfer, clean candidate checkout, and deployed-commit identification remain pending. Deployment status: not deployed.

## [Local] STEP53-C1A G7K fresh backup compatibility

26 December 2026. Local preparation only. Created `D:\GoldenCreation-Release\STEP49G7K-isolated-restore-command.sh` as a successor to the verified G7J script. The original G7J file was left unchanged. G7K requires explicit verified backup path, size, and SHA-256 inputs, validates canonical timestamped dumps inside `/opt/goldencreation/backups/db`, binds verification to release commit `3e08e7ba3a9b49c631feb11a36a5341bda9020a7`, and validates the review repository HEAD instead of trusting the old hardcoded repository path. Existing G7J SQL dump guards, isolated database restrictions, inspection-only stop, and explicit restore execution gates were preserved. Fresh backup metadata was not invented. No SSH, VPS access, database restore, production migration, deployment, commit, or push was performed. Android remains on HOLD.

Files: D:\GoldenCreation-Release\STEP49G7K-isolated-restore-command.sh, D:\GoldenCreation-Release\STEP49G7K-offline-inspect-tests.py, CHANGELOG.md.

Tests: `bash -n` passed. Original G7J offline tests 49/49 passed against the unchanged G7J script. G7K offline tests 60/60 passed: the applicable 49 G7J regression checks plus focused checks for fresh backup selection, incorrect checksum, incorrect size, unsafe backup path, missing checksum sidecar, wrong candidate SHA, wrong review repository, inspection-only database-write prevention, restore execution without approval, original G7J preservation, and missing verified inputs. Inventory backend and frontend suites were not rerun. Remaining risks: VPS access and fresh backup metadata are still unverified; G7K has not been executed; production remains NO-GO. Deployment status: not deployed.

## [Local] STEP53-C1 VPS backup and G7J inspection stopped

26 December 2026. Owner-approved controlled VPS read-only inspection, backup creation, and G7J inspection-only execution were requested for release commit `3e08e7ba3a9b49c631feb11a36a5341bda9020a7`. Production database modification, migration, isolated restore, deployment, PR merge, posting, website synchronization, BUSY, Google Sheets activation, service restart, and credential disclosure were not performed. Android remains on HOLD.

Files: CHANGELOG.md. The verified G7J script `D:\GoldenCreation-Release\STEP49G7-isolated-restore-command.sh` was not modified.

Tests: Public website, WWW, admin login page, and `https://goldencreation.in/api/health` returned success. Local G7J size 67498 and SHA-256 `990806B6A87B5287F8A21F85F9AF397B6C0F58D98272C3853C9F3D4C2ADC70A7` matched. Hostinger MCP was unavailable. SSH public-key access to `srv1675756.hstgr.cloud` was denied. hPanel required an owner login that was not available in this session. The VPS was not reached, so the existing backup, disk, PM2, deployed commit, MariaDB version, database identity, and fresh backup were not verified on the server. G7J backup selection is hardcoded to `/opt/goldencreation/backups/db/pre-step49f7-20261225T101450Z.sql` with expected size 196402707, so the unmodified script cannot inspect a fresh backup. Inspection-only execution was not started. Remaining risks: production backup/restore verification is incomplete; G7J must be revised and re-approved before it can target a new dump; production remains NO-GO. Deployment status: not deployed.

## [Local] STEP53-B2 approved release commit, push, and GitHub CI

26 December 2026. Owner-approved commit, push, and draft PR update only in `D:\gc-step49e-inventory-candidate` on `release/step49-inventory-g1` from base `9e2514d1e117d6c5487559e6db60fb55b1e67d3a`. Inventory development remained frozen. The approved 42-file manifest was staged explicitly. Environment files, credentials, local test artifacts, generated dist assets, and timestamp-only synthetic Excel changes were excluded and preserved. Production was not accessed. Production migration, deployment, G7J execution, posting, website synchronization, BUSY, and Google Sheets activation were not performed. Android remains on HOLD. Production remains NO-GO until backup/restore verification and separately approved migrations.

Files: the approved STEP53-B1 42-file manifest, including this CHANGELOG.md.

Tests: STEP53-A local verification remains the pre-commit baseline. GitHub Website CI is required on draft PR #8 after this commit. Remaining risks: CI must succeed; production backup/restore and F7 then STEP52 migrations remain separately gated. Deployment status: not deployed.

## [Local] STEP53-B1 final release commit preparation

26 December 2026. Commit preparation only in `D:\gc-step49e-inventory-candidate` on `release/step49-inventory-g1` at `9e2514d1e117d6c5487559e6db60fb55b1e67d3a`. Inventory development remained frozen. Completed STEP53-A regression suites were not repeated. No files were staged, committed, pushed, or deployed. Production was not accessed. G7J was not executed. Production posting, website synchronization, BUSY, and Google Sheets remain OFF. Android remains on HOLD.

Files: CHANGELOG.md. Preparation evidence was written under `D:\gc-step53-work`. The STEP52 SQL isolated-only restriction was left unchanged. A reviewed production migration procedure was prepared separately and was not executed.

Tests: no new regression suite was run. STEP53-A local evidence remains the verification baseline. Proposed release manifest excludes environment files, screenshots, generated Excel outputs, synthetic fixture timestamp-only changes, local Vite helper, G7 recovery artifacts, and rebuilt `saas-panel/dist` assets according to existing repository policy. Secret scan of the proposed files found no production credentials. Isolated local test password fallbacks and dummy runtime-safety fixture values were identified without printing secret values. Remaining risks: owner approval is still required to commit; GitHub CI has not run on the STEP50–STEP52 candidate; production backup/restore and F7 then STEP52 migrations remain separately gated. Deployment status: not deployed.

## [Local] STEP53-A final inventory release candidate verification

26 December 2026. Final local release verification only in `D:\gc-step49e-inventory-candidate` on `release/step49-inventory-g1` at `9e2514d1e117d6c5487559e6db60fb55b1e67d3a`. Inventory feature development was frozen. No new inventory features were added. Production posting, website stock writes, BUSY API, Google Sheets sync, production database access, production migration, G7J VPS execution, commit, push, and deployment were not performed. MySQL on port 3306 was not accessed. Android remains on HOLD.

Files: CHANGELOG.md. Isolated logs and temporary artifacts were written under `D:\gc-step53-work`. Uncommitted STEP50, STEP51, and STEP52 inventory files were preserved.

Tests: Isolated MariaDB 10.11.14 on `127.0.0.1:3312` (`gc_ci`, datadir `mariadb-10.11.14-step370`) full suite: 1406 tests, 1393 passed, 0 failed, 13 skipped. Isolated MySQL 8.0.46 on `127.0.0.1:3308` (`gc_ci`, datadir `mysql8-d6c15`) full suite: 1406 tests, 1391 passed, 0 failed, 15 skipped. Dedicated MariaDB tests passed: F77 2/2, sequential migration 2/2, import 11/11, payment 1/1, sequence 8/8, print 1/1, Godown 1/1, VPS-style 3/3, F4 1/1, F7 3/3, STEP51 1/1, STEP52 audit decimal 2/2, STEP52 transfer identity 1/1. Dedicated MySQL F4 1/1, print 1/1, Godown 1/1, and VPS-style 3/3 passed. MySQL import, payment, and sequence destructive tests refused datadir `mysql8-d6c15` with `import test refuses data directory`, `payment test refuses data directory`, and `sequence test refuses data directory`. Guards were not bypassed. Frontend tests 11+27=38/38. Admin tests 114/114. Frontend lint 0 errors, 1 warning. Admin lint 0 errors, 31 warnings. Frontend and admin production builds succeeded. Isolated API verified fractional Add/Edit/Remove 10.5→10.75→10.5→10.25, duplicate draft 409, two identical received transfers, duplicate receive 409, combined stock 30.5, website stock 7 unchanged, audit `decimal(20,6)`, and Excel fractions. Isolated UI confirmed the same balances, Add/Edit/Remove modals, fractional history, two received transfers, and production posting OFF. G7J `D:\GoldenCreation-Release\STEP49G7-isolated-restore-command.sh` size 67498 and SHA-256 `990806B6A87B5287F8A21F85F9AF397B6C0F58D98272C3853C9F3D4C2ADC70A7` matched and was not executed. Prior Razorpay, checkout, Excel import, and G7J restore workflow were not reopened. Remaining risks: this candidate is uncommitted, so GitHub CI has not run on STEP50–STEP52 work; production F7 and STEP52 migrations still require separate owner approval; G3 backup/restore readiness remains unverified; STEP52 SQL remains labelled isolated-only. Deployment status: not deployed.

## [Local] STEP52-FINAL targeted inventory release blocker fixes

25 December 2026. Targeted local fixes only in `D:\gc-step49e-inventory-candidate` on `release/step49-inventory-g1`. STEP52 implementation was left in place. Three functional issues were resolved: fractional `product_stock_audit_logs` quantities now use the existing `DECIMAL(20,6)` inventory precision contract; genuine repeated transfers with the same SKU, source, destination, date, and quantity are allowed when they have independent request identities; and the transfer workspace now distinguishes isolated testing from production posting. Production posting, website stock writes, BUSY API, Google Sheets sync, production database access, production migration, G7J execution, commit, push, and deployment were not performed. MySQL on port 3306 was not accessed. Android remains on HOLD.

Files: backend/scripts/ensure-expansion-schema.js, backend/scripts/step49f4-production-schema-fixture.js, backend/scripts/step52-audit-decimal-migration.sql, backend/scripts/step52-audit-decimal-apply-isolated.js, backend/services/inventory-movement-workflow.service.js, backend/test/step45d-compat.test.js, backend/test/step52-audit-decimal-isolated.test.js, backend/test/step52-transfer-identity-isolated.test.js, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/components/InventoryManualEntryGrid.jsx, CHANGELOG.md. STEP50, STEP51, and STEP52 uncommitted inventory files were preserved.

Tests: STEP52 audit decimal isolated tests 2/2 passed on MariaDB `gc_52_audit_itest`. Isolated MariaDB `gc_ci` audit migration preserved 8 existing rows and IDs 1-8 and was idempotent. Isolated MySQL 8.0.46 `gc_ci` on `127.0.0.1:3308` widened empty audit columns to `decimal(20,6)` and was idempotent. STEP52 transfer-identity isolated test 1/1 passed, covering fractional Add/Edit/Remove audit, two genuine identical transfers, duplicate `clientRequestId` 409, duplicate receive 409, concurrent duplicate receive, combined stock 30.5, history decimals, and unique `posting_identity`. STEP45-D compat 2/2 passed. STEP50+STEP51 unit tests 12/12 passed. Dedicated MariaDB F4 1/1, F7 3/3, and STEP51 1/1 were rerun. Existing MariaDB skip evidence for F77, sequential migration, import, payment, sequence, print, Godown, and VPS-style remained exit 0. Isolated API fractional Add/Edit/Remove stored 10.5/10.75/10.5/10.25. History Excel export kept `0.250000` transfer quantities and fractional previous/new balances. Admin helper tests 114/114. Admin lint 0 errors, 31 warnings. Admin production build succeeded. Browser verification on isolated `gc_ci` confirmed transfer copy, two identical 0.25 transfers, duplicate receive rejection, combined stock 30.5, and fractional history. Full MariaDB/MySQL suites were not rerun after these targeted changes. Prior Razorpay, checkout, Excel import, and G7J restore workflow were not reopened. Remaining risks: production `product_stock_audit_logs` INT columns still require a separately approved migration; audit rows written while columns were INT cannot recover already-rounded fractions; GitHub CI and dual-engine full suites remain required for the exact release candidate; MySQL destructive import/payment/sequence tests remain refused because isolated MySQL datadir `mysql8-d6c15` is not `gc-reg-mysql8`. Deployment status: not deployed.

## [Local] STEP52 inventory stabilization, isolated receive, and dual-engine completion

25 December 2026. Local completion only in `D:\gc-step49e-inventory-candidate` on `release/step49-inventory-g1`. Resumed from the STEP52 checkpoint after the original 26 MariaDB backend failures were resolved. Completed the remaining isolated MySQL 8.0.46 backend suite after checkpoint test 1261 by running the 43 remaining files that follow `step43r3c-correction.test.js`, then ran applicable MySQL dedicated tests. Isolated MariaDB receive was verified through the operational API and admin UI on `127.0.0.1:3312` / `gc_ci` using the F4 historical replica, because the STEP49B seed cannot convert UOM and `gc_51_itest` cannot start the isolated CI server. Production posting, website stock writes, BUSY API, Google Sheets sync, production database access, commit, push, and deployment were not performed. G7J was verified by size and checksum only and was not executed. Android remains on HOLD.

Files: backend/config/load-env.js, backend/config/runtime-safety.js, backend/scripts/step49b-seed-isolated-inventory.js, backend/scripts/step49d-inventory-migration-runner.js, backend/services/inventory-movement-workflow.service.js, backend/services/inventory-posting-engine.js, backend/test/d1-catalog-fixture.js, backend/test/runtime-safety.test.js, backend/test/step49b-posting-isolated.test.js, backend/test/step49c-posting-workflow-isolated.test.js, backend/test/step49d-ledger-uom-isolated.test.js, backend/test/step49e-release-isolation-isolated.test.js, backend/test/step49f4-production-schema-compat.test.js, backend/test/step49f7-migration-location-compat.test.js, CHANGELOG.md. STEP50 and STEP51 uncommitted inventory files were preserved.

Tests: MariaDB full suite remained 1402 tests, 1389 passed, 0 failed, 13 skipped; those 13 dedicated skipped tests were completed at the checkpoint. Focused MariaDB runtime-safety rerun 15/15 after the new library-access test. MySQL checkpoint partial suite ended at test 1261 with 0 failures and 8 skips. Remaining MySQL files: 142 tests, 137 passed, 0 failed, 5 skipped. Combined observed MySQL results: 1403 tests, 1390 passed, 0 failed, 13 skipped. Applicable MySQL dedicated tests passed: F4 1/1, print 1/1, Godown 1/1, VPS-style 3/3. MariaDB-only on this machine: F77, sequential migration, F7, STEP51 isolated, and destructive import/payment/sequence because MySQL datadir `mysql8-d6c15` is not `gc-reg-mysql8`. Isolated API receive conserved combined stock 30.75 and rejected duplicate receive with 409. UI receive conserved the same combined stock and showed duplicate receive as already received. Frontend tests 38/38. Admin helper tests 114/114. Frontend lint 0 errors, 1 warning. Admin lint 0 errors, 31 warnings. Frontend and admin production builds succeeded. Browser E2E covered dashboard balances, transfer history, and stock movement history. Prior Razorpay, checkout, Excel import, and G7J restore workflow were not reopened. Remaining risks: isolated `gc_ci` audit columns are `int(11)`, so history UI rounds fractional quantities; transfer UI copy still says operational posting stays OFF while isolated posting writes Shop/Warehouse stock; GitHub CI, owner approval, and backup/rollback remain required before production. Deployment status: not deployed.

## [Local] STEP51 Golden Creation inventory final functional completion

25 December 2026. Local implementation and testing only in `D:\gc-step49e-inventory-candidate`. Completed remaining inventory dashboard operations for daily staff use on `/inventory`: barcode search and scanner Enter, single and bulk stock entry, Excel template download, Excel upload preview/validation/confirmation, catalog export, Shop/Warehouse filters, movement history filters and Excel export, UOM conversion for Pcs/Box/Pack and fractional quantities, durable `posting_identity` duplicate protection, stale concurrent-write rejection, and staff permission checks. Transfer catalog and preview now read operational Shop/Warehouse balances from `product_stock_counts` when recorded, so dashboard stock is visible for Shop-to-Warehouse and Warehouse-to-Shop transfers. Isolated MariaDB `gc_51_itest` on `127.0.0.1:3312` was used for local verification. Production posting, website stock writes, BUSY API, Google Sheets sync, variant posting, production database access, commit, push, and deployment were not performed. STEP49-G7J restore files were preserved. Android remains on HOLD.

Files: backend/services/inventory-stock-write.js, backend/services/inventory-dashboard.js, backend/services/inventory-movement-history.service.js, backend/services/inventory-movement-workflow.service.js, backend/controllers/expansion.controller.js, backend/test/step51-inventory-completion.test.js, backend/test/step51-inventory-isolated.test.js, backend/scripts/step51-seed-isolated-inventory.mjs, saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/lib/inventoryDashboardUi.js, saas-panel/src/lib/inventoryDashboardUi.test.js, outputs/step51-inventory/, outputs/step51-isolated-mariadb.env, CHANGELOG.md.

Tests: STEP50+STEP51 backend unit tests 12/12 passed. Admin helper tests 114/114 passed. Frontend tests 11/11 passed. Frontend lint 0 errors, 1 warning. Admin lint 0 errors, 31 warnings. Frontend and admin production builds succeeded. Isolated HTTP verification 23/23 passed. Isolated STEP51 integrity test 1/1 passed on `gc_51_itest`, including UOM, posting identity, concurrency, duplicate posting, and Shop/Warehouse transfers that conserved combined stock. Browser verification covered dashboard, barcode search, add/save confirmation, bulk entry, Excel preview/confirm, template download, history filters, transfer preview, Tools menu, and low/out/uncounted filters. Full backend suite on `gc_ci`: 1402 tests, 1362 passed, 26 failed, 14 skipped. Isolated MySQL suite was not run. Deployment status: not deployed.

## [Local] STEP50 unified inventory management dashboard

25 December 2026. Local implementation only in `D:\gc-step49e-inventory-candidate`. `/inventory` now opens the operational inventory dashboard by default. The dashboard reuses the existing catalog, stock-detail, stock-write, manual-entry, transfer, and movement-history architecture. Staff can search by name, SKU, barcode, brand, and category; sort and paginate; filter Shop/Warehouse low stock, out of stock, not counted, and zero stock; and use row actions for Add, Edit, Remove, Stock History, and Transfer. Add increases quantity, Edit sets the corrected quantity, and Remove decreases quantity without deleting products or history. Website stock stays separate from physical Shop and Warehouse stock. Warehouse and Godown remain the same location and are labelled Warehouse. Reasons are required, negative stock is rejected, duplicate request IDs are ignored, and writes use a transaction with row locking. Production posting, website stock writes, BUSY API, Google Sheets sync, variant posting, and F7 migration remain off. Isolated F7 MariaDB `gc_49f7_itest` was used for local verification only. Production database, VPS restore, commit, push, and deployment were not performed. STEP49-G7J restore files were preserved. Android remains on HOLD.

Files: backend/services/inventory-dashboard.js, backend/services/inventory-stock-write.js, backend/controllers/expansion.controller.js, backend/controllers/inventory-hij.controller.js, backend/services/inventory-movement-history.service.js, backend/services/inventory-reconciliation-query.js, backend/services/inventory-status.js, backend/test/step50-unified-inventory.test.js, saas-panel/src/pages/InventoryDashboard.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/lib/inventoryDashboardUi.js, saas-panel/src/lib/inventoryDashboardUi.test.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, outputs/step50-inventory/, CHANGELOG.md.

Tests: STEP50 backend unit tests 7/7 passed. Inventory reconciliation unit tests 12/12 passed. Admin UI helper tests 9/9 passed. Isolated catalog, search, brand/category lookup, pagination, Shop/Warehouse zero filters, Add/Edit/Remove, bulk warehouse add/edit/remove, duplicate request, negative remove, missing reason, and website-write block checks passed against `gc_49f7_itest`. Browser verification covered dashboard load, brand search, Add/Edit/Remove modals, bulk entry, Tools menu, and Shop zero filter. Full backend, frontend, and admin suites were not run. Prior inventory routes, Razorpay, checkout, Excel import, and G7J restore workflow were not modified except inventory dashboard navigation. Remaining risks: isolated F7 schema has no barcode column; variant posting stays blocked; production posting gates stay off. Deployment status: not deployed.

## [Local] STEP49-G7J parser validation and inspection-only execution separation

25 December 2026. Source preparation and offline validation only. Corrected SQL dump lexer chunk-boundary handling in `outputs/step49-inventory/STEP49G7-isolated-restore-command.sh` for escaped quotes, doubled quotes, executable comments, version digits, and comment terminators. Added an inspection-only execution mode that completes checksum, dump, and F7 safety review and then stops before `CREATE DATABASE`, `CREATE USER`, `GRANT`, or any database write. Isolated restore remains a separate owner-approved step. Existing G7I safety checks and regression tests were preserved. Isolated restore verification remains unexecuted and is not PASS.

Files: outputs/step49-inventory/STEP49G7-isolated-restore-command.sh, outputs/step49-inventory/STEP49G7I-sql-dump-guard.py, outputs/step49-inventory/STEP49G7J-sql-dump-guard.py, outputs/step49-inventory/STEP49G7I-offline-inspect-tests.py, outputs/step49-inventory/STEP49G7J-offline-inspect-tests.py, CHANGELOG.md.

Tests: `bash -n` passed. Existing G7I offline tests 41/41 passed. G7J offline tests 49/49 passed, including forced chunk-boundary cases and inspection-only stop checks. No VPS execution, production write, migration, deployment, commit, or push. Deployment status: not deployed.

## [Local] STEP49-G7I final independent isolated restore safety corrections

25 December 2026. Source preparation and offline validation only. Corrected `outputs/step49-inventory/STEP49G7-isolated-restore-command.sh` after independent review of the G7H script. The dump guard now treats MariaDB `/*M! ... */` comments as executable SQL, rejects unsupported lexical SQL_MODE values including `NO_BACKSLASH_ESCAPES` and `ANSI_QUOTES`, parses INSERT/REPLACE VALUES as literals instead of skipping statement bodies, detects quoted and unquoted cross-schema references, database switching, dynamic SQL, and unsupported client commands, and verifies DEFINER rewrites by an independent byte-level span walk. Rewritten DEFINER counts must match inspection, and the adjusted dump is reinspected before import. Dump processing is streaming and bounded for the 196402707-byte backup. Historical stock-movement snapshots now cover all verified ledger columns except additive `posting_identity`. Snapshot SQL failures propagate through shell functions. Restored base-table counts are compared with inspected dump counts after excluding view placeholder tables. Restricted restore-client connections use `--defaults-file` so unrelated client configuration cannot override the isolated identity. Existing checksum, privilege, Warehouse uniqueness, F7 double-execution, and production-protection gates are preserved. Isolated restore verification remains unexecuted and is not PASS.

Files: outputs/step49-inventory/STEP49G7-isolated-restore-command.sh, outputs/step49-inventory/STEP49G7I-sql-dump-guard.py, outputs/step49-inventory/STEP49G7I-offline-inspect-tests.py, CHANGELOG.md.

Tests: `bash -n` passed. Offline synthetic tests 41/41 passed, including MariaDB executable comments, SQL_MODE rejection, INSERT/REPLACE literal parsing, quoted and unquoted cross-schema rejection, independent DEFINER verification, snapshot and client-isolation script checks, and F7 SQL safety review. No VPS execution, production write, migration, deployment, commit, or push. Deployment status: not deployed.

## [Local] STEP49-G7H SQL-aware isolated restore script

25 December 2026. Source preparation and offline validation only. Corrected `outputs/step49-inventory/STEP49G7-isolated-restore-command.sh` after STEP49-G7G confirmed that five GRANT keyword matches were multiline INSERT data, not privilege statements. Dump inspection, DEFINER rewrite, and adjusted-copy verification now use SQL-aware lexical parsing of quoted strings, escapes, comments, statement boundaries, DELIMITER changes, and MariaDB executable comments. GRANT detection remains in place for executable privilege statements. DEFINER rewriting cannot modify INSERT bytes. The original backup checksum is preserved. Isolated F7 checks use the restricted restore user wherever possible. Disk and memory preflight checks were added. F7 migration and verification SQL were reviewed for cross-schema references and unsafe operations. Isolated restore verification remains unexecuted and is not PASS.

Files: outputs/step49-inventory/STEP49G7-isolated-restore-command.sh, outputs/step49-inventory/STEP49G7H-sql-dump-guard.py, outputs/step49-inventory/STEP49G7H-offline-inspect-tests.py, CHANGELOG.md.

Tests: `bash -n` passed. Offline synthetic tests 18/18 passed, including multiline INSERT GRANT false positives, genuine GRANT/CREATE USER/SET GLOBAL/LOAD DATA LOCAL/EVENT rejection, DEFINER rewrite preserving INSERT bytes, and F7 SQL safety review. No VPS execution, production write, migration, deployment, commit, or push. Deployment status: not deployed.

## [Local] STEP49-G7A corrected isolated restore command

25 December 2026. Preparation only. Corrected `outputs/step49-inventory/STEP49G7-isolated-restore-command.sh` for isolated restore verification of `/opt/goldencreation/backups/db/pre-step49f7-20261225T101450Z.sql`. The command now fetches committed F7 SQL from the existing VPS review repository, uses a root-only client configuration with the restricted restore user, requires database authorization errors for production denial, fails closed on unrestorable event safety, rewrites DEFINER only on SQL object definitions, verifies CHECK TABLE results, and compares isolated balances across both F7 executions. Current production order and payment counts are reported as live changes and are not required to match the backup snapshot. `inventory_variant_stock_counts` is not a mandatory table. The original backup is left unchanged. No production migration, deployment, stock posting, commit, push, or repeated CI.

Files: outputs/step49-inventory/STEP49G7-isolated-restore-command.sh, CHANGELOG.md.

Tests: `bash -n` passed. Missing owner approval failed closed. Local dump inspection detected executable-comment triggers and events, refused event restore, and preserved INSERT data while rewriting object DEFINER clauses. The VPS command was not executed. Deployment status: not deployed.

## [Local] STEP49-G7 isolated backup restore verification command


25 December 2026. Preparation only in `D:\gc-step49e-inventory-candidate`. Continued from the successful STEP49-G6 production backup `/opt/goldencreation/backups/db/pre-step49f7-20261225T101450Z.sql`. Prepared one owner-authorized VPS command that verifies the existing dump checksum, inspects the dump, restores only into a uniquely named `gc_49g7_restore_` database with a restricted restore user, tests the committed F7 migration on that isolated database, and preserves the restore database for review. The command never restores into `goldencreation_db` and does not create another production backup. Production migration, deployment, stock posting, commit, and push were not performed. STEP48, Android, BUSY automation, Google Sheets automation, and website synchronization remain on HOLD.

Files: outputs/step49-inventory/STEP49G7-isolated-restore-command.sh, CHANGELOG.md.

Tests: CI and application builds were not repeated. Embedded F7 SQL hashes were verified against candidate `9e2514d1e117d6c5487559e6db60fb55b1e67d3a`. The VPS command was not executed in this step. Deployment status: not deployed.

## [Local] STEP49-G3 production backup and recovery readiness


25 December 2026. Preparation and local review only in the inventory-only candidate `D:\gc-step49e-inventory-candidate`. Continued from STEP49-G2. Reviewed the committed F7 migration SQL and post-migration verification SQL at `9e2514d1e117d6c5487559e6db60fb55b1e67d3a`, including stored-procedure creation, MariaDB DDL implicit commits, idempotent re-run, and partial-failure recovery. Prepared owner-gated commands for read-only VPS inspection, a fresh uniquely named production backup, and isolated restore verification into a separate restricted database. Recovery keeps additive F7 schema in place and rolls back application code only. Full production restore over newer live orders is last-resort and is not the default recovery. STEP49-F1/F2 reports were not present, so live backup location, disk capacity, dump permissions, and the installed VPS `deploy.sh` remain unverified until a later owner-approved read-only session. Production posting, website stock synchronization, BUSY API, and Google Sheets automation remain disabled. No production backup, restore, migration, deployment, posting, commit, push, or merge. PR #6 and PR #8 were not modified. Original dirty worktree preserved.

Files: outputs/step49-inventory/STEP49G3-backup-recovery-readiness.md, CHANGELOG.md.

Tests: successful G2 CI, frontend/admin builds, and isolated F7 feature tests were not repeated. Local review hashed the committed F7 SQL blobs and confirmed disabled posting and synchronization gates. Deployment status: not deployed.

## [Local] STEP49-G1 inventory-only release commit


25 December 2026. Local inventory-only release commit prepared in `D:\gc-step49e-inventory-candidate` from confirmed production SHA `64e952215b0b6c1812e83e3d602892a54c0a4055`. The commit contains STEP49 manual single and bulk stock management, durable ledger reuse of `inventory_stock_movements`, and the F7 additive migration package. Production posting, website stock synchronization, BUSY API execution, and Google Sheets automatic synchronization remain disabled. Existing Bearer admin authentication and `/inventory` authorization remain intact. STEP49-D and STEP49-F4 migration packages stay prohibited for production execution. Startup and deployment scripts do not execute inventory migrations automatically. STEP48 security, Android, Delhivery wallet, credentials, environment files, BUSY Excel files, synthetic operational data, and generated builds were excluded. No push, production access, production migration, deployment, or feature activation.

Files: inventory-only STEP49 source, tests, F7 migration and verification SQL, documentation, and CHANGELOG.md. Local-only isolated runtime helpers, environment files, and generated admin builds were left uncommitted.

Tests: unchanged successful F7 focused MariaDB tests were not repeated. GitHub CI was not run because this commit was not pushed. Deployment status: not deployed.

## [Local] STEP49-F7 final warehouse location and migration package

25 December 2026. Local preparation only in the inventory-only candidate `D:\gc-step49e-inventory-candidate`. Continued from the owner-supplied STEP49-F6 production preflight result of 32/33 PASS, where the only failed prerequisite was `active_warehouse_location_unique`. Prepared one consolidated additive migration that adds nullable `posting_identity VARCHAR(160)` and its unique index on `inventory_stock_movements`, then initializes exactly one Active Warehouse location without hardcoding a new location ID. The package preserves MAIN_STORE exactly, rejects conflicting location names, codes, buckets, duplicate Active Warehouse rows, and Godown locations, and does not use INSERT IGNORE. Isolated MariaDB 10.11.14 replica tests confirmed first apply, idempotent second apply, unchanged recorded balances, Warehouse posting to the generated location ID with `website_eligible=0`, safe conflict failure, disabled posting and website-synchronization gates, and recoverable partial DDL state after MariaDB implicit commits. STEP49-D and STEP49-F4 migration packages are prohibited for production execution. No production access, production migration, feature activation, commit, push, or deployment. Original dirty worktree and STEP48 security work were preserved. Android, BUSY automation, Google Sheets automation, and website stock synchronization remain on HOLD.

Files: backend/scripts/step49f7-inventory-migration.sql, backend/scripts/step49f7-post-migration-readonly-verification.sql, backend/scripts/step49f7-apply-isolated-migration.js, backend/scripts/step49f7-prepare-isolated-db.js, backend/scripts/step49f7-production-schema-fixture.js, backend/test/step49f7-migration-location-compat.test.js, backend/scripts/step49d-inventory-migration.sql, backend/scripts/step49d-inventory-migration-runner.js, backend/scripts/step49f4-inventory-migration.sql, backend/scripts/step49f4-apply-isolated-migration.js, CHANGELOG.md.

Tests: focused STEP49-F7 MariaDB migration and location compatibility 3/3 passed twice on isolated `gc_49f7_itest`, `gc_49f7_conflict_itest`, and `gc_49f7_partial_itest`. Full backend, frontend, and admin suites were not run in this step. Deployment status: not deployed.

## [Local] STEP49-F5 exact production preflight execution preparation

25 December 2026. Local preparation only in the inventory-only candidate `D:\gc-step49e-inventory-candidate`. Verified the STEP49-F4 read-only preflight file checksum `bb1c887fd96f0143c407974465be2b82037e9b4cca6cb99b1871fb2ccc9f9319` and confirmed that file contains only SELECT statements. Prepared a self-contained Hostinger VPS command that checksums the F5 execution SQL, aborts on mismatch or SQL errors, opens a read-only transaction, and returns schema metadata, non-sensitive aggregates, and PASS/FAIL rows for every migration prerequisite. The F5 SQL adds the location, unit-alias, voucher-line, physical-count, and transfer checks required for execution. The old STEP49-D migration remains superseded. No production access, migration, posting, commit, push, or deployment.

Files: backend/scripts/step49f5-production-readonly-preflight.sql, backend/scripts/step49f5-write-vps-command.js, outputs/step49-inventory/STEP49F5-vps-preflight-command.sh, CHANGELOG.md.

Tests: F5 SQL executed read-only against isolated MariaDB `gc_49f4_itest` only to confirm statement validity. Production was not accessed. Deployment status: not deployed.

## [Local] STEP49-F4 final production schema compatibility

25 December 2026. Local compatibility resolution only in the inventory-only candidate `D:\gc-step49e-inventory-candidate` from confirmed production SHA `64e952215b0b6c1812e83e3d602892a54c0a4055` and production MariaDB 10.11.16. Compared the verified production schema with the STEP49-E candidate. Existing `inventory_stock_movements` is reused as the only durable physical ledger. `inventory_order_movements` is not created, because production does not have that table and a second authoritative ledger would duplicate physical history. Nullable `source_line_id` uniqueness is not relied on. The minimum additive migration adds nullable `posting_identity` plus a unique key; historical rows stay NULL and unchanged. Product-level posting now preserves DECIMAL quantities. Variant-level posting stays blocked until a compatible stock identity model exists. Verified UOM factors come from `product_unit_conversions`; conversion factor 1 is never assumed. Physical-count and transfer history remain read-only and preserved. Production posting, website synchronization, BUSY automation, Google Sheets automation, Android, and STEP48 security remain off or on HOLD. Isolated compatibility tests ran only against `gc_49f4_itest` replicas of the verified production schema. No production access, production migration, stock posting on production, commit, push, or deployment. Original dirty worktree preserved. Recommendation: production NO-GO.

Files: backend/services/inventory-ledger.service.js, backend/services/inventory-posting-engine.js, backend/services/inventory-uom-conversion.service.js, backend/scripts/step49f4-inventory-migration.sql, backend/scripts/step49f4-apply-isolated-migration.js, backend/scripts/step49f4-production-schema-fixture.js, backend/scripts/step49f4-prepare-isolated-db.js, backend/scripts/step49f4-production-readonly-preflight.sql, backend/scripts/step49f4-run-isolated-preflight.js, backend/test/step49f4-production-schema-compat.test.js, CHANGELOG.md.

Tests: recorded in `outputs/step49-inventory/STEP49F4-production-schema-compatibility.md`. Deployment status: not deployed.

## [Local] STEP49-E inventory-only release isolation and final preflight preparation

25 December 2026. Local inventory-only candidate prepared from last known production SHA `64e952215b0b6c1812e83e3d602892a54c0a4055` in a separate worktree. Mixed STEP48 security, Delhivery wallet, and Android changes were left in the original dirty worktree. The candidate reuses production Bearer admin authentication and the existing `/inventory` permission rule. STEP49 controllers no longer depend on unfinished STEP48 `customer-safe-error` helpers. Durable posting continues to write `inventory_order_movements` with `led:` keys, separate from website-order movement keys, in the same transaction as physical stock. Isolated seed no longer deletes posting history or ledger rows; repeated tests use unique synthetic identities. Production posting, website synchronization, BUSY API automation, and Google Sheets automation remain off. A consolidated read-only preflight was prepared and not executed. No commit, push, production access, production migration, or deployment was performed. Recommendation: production NO-GO.

Files: inventory-only candidate worktree `D:\gc-step49e-inventory-candidate`. Original dirty worktree preserved.

Tests: recorded in `outputs/step49-inventory/STEP49E-release-isolation-preflight.md`. Deployment status: not deployed.

## [Release candidate] STEP47-A3 final tracking release closure


24 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from STEP47-A2 commit `7ffa16fd6f168009b5c61dd68cd06cbdb7202c2a`. Applies the missing SQL statement terminator permanently to the production read-only audit. Every wrapped query is now terminated before `ROLLBACK`, so the MariaDB/MySQL client cannot concatenate the query with the transaction closer. Schema-read failures abort the audit instead of returning empty tables or empty eligibility lists. Empty `information_schema` counts are treated as query failures, while a genuine zero count still means an optional table is absent. Focused A3 coverage copies the CommonJS audit script to a temporary directory so the wrapper can be tested without a nearby `"type": "module"` package file. Existing STEP47-A2 tracking safety remains unchanged: later exceptions after Delivered stay flagged without reversing order status, payment, COD, or inventory; stored warnings persist after refresh; multi-parcel delivery stays fail-closed; terminal polling stays bounded and fair. Owner production read-only audit already completed after a temporary terminator correction: order 108 is Delhivery Cancelled, website Dispatched, internal booked, active key `108:1`, pickup reconciliation required; booked orders 108, 118, 119 and 121; Full Online candidates 124, 122, 111, 105, 100, 92 and 53; Partial COD candidate 52; failed-payment order 42 and protected order 106 stay excluded. Order 106 remains blocked. Order 108 claims stay untouched. STEP 38-G2/G3 dirty work stays uncommitted. No booking, pickup retry, provider API call, production write, claim release, migration, PR merge, or deployment.

Files: backend/scripts/step47a2-production-readonly-audit.js, backend/test/delhivery-production-audit-step47a3.test.js, CHANGELOG.md.

Tests: STEP47-A3 audit wrapper and fail-closed schema 7/7 passed. STEP47-A2 tracking safety 6/6 passed and tracking source files were not modified. Local isolated MySQL suite from STEP47-A2 remains 1362 tests, 1344 passed, 13 failed, 5 skipped. The 13 failures are environment issues, not tracking regressions: 11 inventory/schema cases refused local `gc_ci` as `historical_production`, and 2 isolated API cases could not use port 5001 because leftover PID 6644 still holds it. The 5 skipped cases need dedicated MariaDB-client, import, sequence, or payment databases. Full local suites were not repeated. Remaining risks: GitHub CI is required on this commit; production deployment is still a separate owner-approved step; order 108 pickup reconciliation remains outstanding. `migration_required=false`. Deployment status: not deployed.

## [Release candidate] STEP47-A2 tracking safety closure and release preparation

24 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from confirmed production SHA `9f03656e3b51a22a140a44efbe003f19f4f7f418` and release `/opt/goldencreation/releases/20261224T054422Z`. Closes the STEP47-A1 tracking review: later Lost, Damaged, Missing, NDR, RTO, Cancelled, or In Transit after Delivered is persisted and flagged for admin reconciliation without reversing order status, payment, COD, or inventory. Older scans stay stale. Mixed timestamps keep the later event. Stored tracking is served from persisted events and keeps the reconciliation warning after refresh, without a provider call. Multi-parcel orders do not become Delivered from one parcel, and unknown sibling parcels fail closed. Terminal polling stays bounded to 8 oldest terminal AWBs per cycle, after active shipments, and the due batch stays within the 50-AWB provider cap. The production read-only audit is schema-aware from `information_schema`, skips missing optional tables or columns, uses a read-only transaction, and does not print credentials, raw PM2 logs, or customer PII. Order 106 remains blocked. Order 108 claims stay untouched. STEP 38-G2/G3 dirty work stays uncommitted. No booking, pickup retry, provider API call, production write, gate activation, F78/F79 migration, PR merge, or deployment.

Files: backend/services/delhivery-tracking-classification.js, backend/services/delhivery-tracking.js, backend/services/delhivery-tracking-scheduler.js, backend/services/delhivery-tracking-repository.js, backend/services/delhivery-admin-tracking-flow.js, backend/services/delhivery-lifecycle.js, backend/services/delhivery-notification-integration.js, backend/services/delhivery-shipment-lifecycle.js, backend/controllers/delhivery-admin.controller.js, backend/scripts/step47a2-production-readonly-audit.js, backend/test/delhivery-tracking-classification-step47a1.test.js, backend/test/delhivery-tracking-safety-step47a2.test.js, backend/test/delhivery-tracking.test.js, backend/test/delhivery-tracking-repository.test.js, backend/test/delhivery-release-candidate-b108-b112.test.js, backend/test/delhivery-admin-booking-b2.test.js, backend/test/delhivery-admin-workflow-b75.test.js, backend/test/delhivery-lifecycle-guard.test.js, backend/test/delhivery-phase1-go-live.test.js, backend/test/shipping-contribution.test.js, backend/test/delhivery-pickup-tracking-f55.test.js, saas-panel/src/pages/DelhiveryManagement.jsx, CHANGELOG.md.

Tests: STEP47-A1 focused suites previously passed 72/72 and were not repeated as a full A1 rerun. After A2 review fixes, STEP47-A2, A1 classification, tracking, repository, F55, F72, F76, F80, B75, B108–B112, lifecycle-guard, shipping-contribution, phase1, and B2 tracking cases passed. Isolated MySQL 8.0.46 port 3308 backend suite with `--test-concurrency=1`: 1362 tests, 1344 passed, 13 failed, 5 skipped. The 13 failures are local isolated-database state: inventory schema classified as historical production, plus port 5001 already held by an existing local `server.js`. STEP47-A2 and F55 tracking cases passed inside that suite. Skipped cases are MariaDB-client, import, sequence, and payment cases that need dedicated isolated databases. Isolated browser verification on MySQL `gc_ci` port 3308 used only synthetic STEP47A2 admin, order `SYNTH-47A2`, and AWB `SYNTH47A2AWB1`. View stored tracking showed the red reconciliation banner, Lost status, and Delivered-then-Lost timeline with no provider refresh. The banner remained after page refresh. Isolated order stayed Delivered / paid / COD 0. Admin lint on DelhiveryManagement.jsx: 0 errors, 1 pre-existing hook warning. Remaining risks: the owner still needs to run the read-only VPS audit; production tracking rows were not re-read in this step; GitHub CI is required on the release commit. `migration_required=false`. Deployment status: not deployed.

## [Local] STEP47-A1 Delhivery tracking classification and production audit correction

24 December 2026. Local only on `release/delhivery-packaging-admin-b46` from confirmed production SHA `9f03656e3b51a22a140a44efbe003f19f4f7f418` and release `/opt/goldencreation/releases/20261224T054422Z`. Corrects the read-only production audit command for the flattened `/opt/goldencreation/current` backend, deploy-log SHA verification, schema-first MariaDB reads, `orders.id` order 106 protection, and all shipments/attempts per order. Replaces unsafe delivered substring matching with explicit provider status classification. Undelivered and Not Delivered never map to customer Delivered. Lost, Damaged, Missing, NDR, RTO, Cancelled, and customer Delivered stay distinct. Unknown or conflicting statuses fail closed. Status type DL alone is not proof of customer delivery. Terminal shipments receive bounded, rate-limited reconciliation so later provider corrections can be persisted. A previously Delivered shipment that later receives an exception is flagged for admin reconciliation without reversing order status, payment, or inventory. Multi-parcel delivery safeguards stay in place. Order 106 remains blocked. Order 108 claims, inventory implementation, and STEP 38-G2/G3 dirty work stay untouched. No provider calls, production writes, bookings, pickup retries, migrations, commit, push, or deployment.

Files: backend/services/delhivery-tracking-classification.js, backend/services/delhivery-tracking.js, backend/services/delhivery-tracking-scheduler.js, backend/services/delhivery-tracking-repository.js, backend/services/delhivery-admin-tracking-flow.js, backend/services/delhivery-lifecycle.js, backend/services/delhivery-notification-integration.js, backend/services/delhivery-shipment-lifecycle.js, backend/test/delhivery-tracking-classification-step47a1.test.js, backend/test/delhivery-tracking.test.js, backend/test/delhivery-tracking-repository.test.js, backend/test/delhivery-release-candidate-b108-b112.test.js, saas-panel/src/pages/DelhiveryManagement.jsx, CHANGELOG.md.

Tests: focused tracking classification and related suites 72/72 passed, including STEP47-A1 9/9, F72, F76, F80, B108–B112, tracking repository, and API contract tracking display. Admin lint on DelhiveryManagement.jsx: 0 errors, 1 pre-existing hook warning. Remaining risks: production order, shipment, and tracking rows were not re-read in this step; the corrected VPS audit command still needs owner execution; F78/F79 schema presence is verified by that command only. Deployment status: not deployed.

## [Release candidate] STEP46-A dynamic navbar brand management

24 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production/release SHA `01400268f718806b27946852eef526b3206b405d`. Adds independent Brand Master membership controls for the Branded Pens and All Brands navbar dropdowns. Existing live memberships stay derived until an admin saves a curated list, so rollout does not hide current brands. Removing a brand from one dropdown does not delete Brand Master, products, inventory, or the other dropdown. Branded Pens brand selection opens `/branded-pens?brands=:slug` so only eligible branded-pen products for that brand are listed. All Brands selection keeps `/brand/:slug`. Storefront dropdown appearance is unchanged. Persistence reuses `store_settings.menu_navigation_config`; no production migration. Inventory, payment, shipping, and STEP 38-G2/G3 local work stay untouched. No production access, database migration, inventory change, or deployment. PR #6 is not merged. GitHub CI is required on the release commit.

Files: backend/services/menu-navigation.service.js, backend/controllers/menu.controller.js, backend/routes/admin.routes.js, backend/test/step46-navbar-brand-management.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/menuBrandManagement.js, saas-panel/src/lib/menuBrandManagement.test.js, saas-panel/src/pages/MenuManagement.jsx, frontend/src/lib/brandCatalog.js, frontend/src/lib/brandCatalog.test.js, frontend/src/lib/menuBrandDropdown.test.js, frontend/src/lib/catalogListingContext.test.js, frontend/src/components/Navbar.jsx, CHANGELOG.md.

Tests: backend STEP46 4/4, menu-navigation B8C 7/7, menu-admin-dynamic 4/4, branded-pens 5/5. Frontend brandCatalog, menuBrandDropdown and catalogListingContext focused tests 20/20. Admin menuBrandManagement 3/3. Changed-file lint: frontend 0 errors; admin 0 errors with 1 pre-existing MenuManagement hook warning. Frontend and admin production builds succeeded. STEP46-A isolated browser verification on MySQL `gc_ci` port 3308 used only synthetic STEP46A brands, products, menus and admin. Derived Branded Pens and All Brands memberships stayed unchanged until curated save. Admin add, edit, hide, remove and manual reorder persisted after save and refresh. The two dropdowns stayed independent. Branded Pens listing showed only the eligible branded-pen product; All Brands listing showed the brand catalog products. Desktop white multi-column dropdowns with green View all and mobile expandable lists kept the existing appearance. Isolated Brand Master and product rows stayed unchanged. No genuine STEP46 defect was found, so previously passed focused tests were not repeated. Remaining risks: production Brand Master logos and live memberships were not exercised; curated membership is stored in `store_settings` JSON. `migration_required=false`. Deployment status: not deployed.

## [Release candidate] STEP45-FINAL combined original inventory operational completion

24 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `ce7cb13cb7e22040662bd717bbb1acb9636c049b` and STEP45-D candidate `fe1710a2c3f6163a57f540b05671289f5ef82f71`. Completes the original inventory dashboard, reports and website-stock preview against STEP45-A/B/C/D verified evidence. Direct BUSY API integration, automatic background synchronization, scheduled imports and automated reports stay deferred. No production access, real BUSY API calls, real Google API calls, migration execution, operational stock changes, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Transfer execution, adjustment posting, BTC posting, scheduler, BUSY network, Google synchronization, website stock writes and operational stock writes stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

The inventory overview now reads approved Shop and Warehouse counts and the current verified BUSY snapshot. Historical snapshots stay preserved and unverified. Shop stock is never derived from BUSY minus Warehouse. Explicit zero stays distinct from Not Counted. Stale counts, incompatible monthly cutoffs, quarantined identities and later post-snapshot movements fail closed. Pending count, snapshot, BTC, transfer and adjustment actions are shown on the dashboard. Monthly reconciliation is available from the overview and reports. Website stock preview shows current website stock, verified physical inventory, commitments, proposed stock and difference, and remains blocked while the sellable-stock policy is pending. Direct website stock writes on the historical schema are refused. Redundant inventory navigation for deferred BUSY API, delivery challan, lifecycle, movement history and operational recorded-balance screens is hidden without deleting historical data. Google Sheets owner controls keep initialization and initial population as recovery-only actions because production worksheets are already populated.

Files: backend/services/verified-inventory-evidence.js, backend/services/inventory-reconciliation-query.js, backend/services/website-stock-sync.service.js, backend/services/inventory-reports.service.js, backend/services/btc-reconciliation.service.js, backend/services/stock-transfer.service.js, backend/services/busy-adjustment.service.js, backend/controllers/expansion.controller.js, backend/test/step45final-compat.test.js, backend/test/step45final-http.test.js, backend/test/inventory-klm.test.js, backend/test/inventory-klm-isolated.test.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/pages/WebsiteStockSync.jsx, saas-panel/src/pages/GoogleSheetsFoundation.jsx, docs/step45final-schema-proposal.md, CHANGELOG.md.

Tests: STEP45-FINAL compatibility 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. STEP45-FINAL HTTP 1/1 passed on both engines against `gc_ci` only, covering unauthenticated dashboard denial, unverified overview, website preview without stock change, blocked apply, and refused direct website stock writes. Q5 historical compatibility and Q6 remaining-schema compatibility passed on both engines. GitHub CI on `f4f08ce` passed frontend and admin, then failed both backend jobs because KLM report-count assertions still expected 18 reports after the monthly reconciliation report was added. Those assertions now require 19 reports including `monthly_stock_reconciliation`. KLM unit 3/3 and isolated KLM workflow 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312 after that correction. STEP45-D1 full isolated MySQL and MariaDB suites remain the last complete local backend baseline for unchanged code. Frontend lint 0 errors, 1 pre-existing Profile hook warning. Frontend `test/*.test.js` 11/11 and `src/lib/*.test.js` 24/24 passed. Frontend production build succeeded. Admin UI helper tests 102/102, admin lint 0 errors with 32 pre-existing hook warnings, and admin production build succeeded. Browser checks were not repeated because this step reused existing inventory screens and isolated HTTP covered the new dashboard and website-preview routes. Remaining risks: operational posting still needs a separately approved migration and owner gate activation; genuine BUSY registers without stable voucher-line identity stay evidence-only; current production BUSY evidence stays unverified until a fresh snapshot is uploaded and approved. Dedicated operational ledger tables remain an unexecuted proposal. Deployment status: not deployed. GitHub CI is required on the follow-up commit.

## [Release candidate] STEP45-D stock transfers, inventory adjustments and BTC resolution engine

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `ce7cb13cb7e22040662bd717bbb1acb9636c049b`. Completes Shop and Warehouse transfers, inventory adjustments and BTC resolution as evidence-only movement workflows on the existing four Google Sheets persistence tables. STEP45-D1 review closed overlapping transfer reservations, owner-safe 60-second workflow-lock recovery, approved BUSY voucher matching, cross-case voucher uniqueness, snapshot-cutoff fail-closed checks, and sheet-preview namespace isolation before commit. STEP45-A/B/C evidence, staff corrections and quarantine exclusions stay preserved. No production access, real BUSY API calls, real Google API calls, migration execution, operational stock changes, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Transfer execution, adjustment posting, BTC posting, scheduler, BUSY network, Google synchronization, website stock writes and operational stock writes stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

Shop to Warehouse and Warehouse to Shop transfers use catalog identity, verified inventory UOM and approved physical counts. Draft, Submitted, Approved, In Transit, Received, Rejected and Cancelled states are recorded with partial receipt and quantity discrepancy reporting. Simulated reservations cover overlapping draft, submitted, approved and in-transit transfers without changing operational stock. Duplicate staging, concurrent approval, negative source stock and reserved-source overcommit are blocked. Internal transfers conserve company stock and leave BUSY Main Store combined stock unchanged. Execution is simulated only.

Inventory adjustments cover damaged, missing, excess, counting corrections, supplier returns and approved write-offs. Each adjustment requires a reason, quantity, supporting evidence and authorized approval. Sellable and non-sellable quantities stay separate. Overlap with purchase, sales or return evidence is blocked. Approved history is reversed rather than deleted. Draft staging rolls back if line persistence fails.

BTC resolution reuses prepared STEP45-A/B cases. Partial and complete allocations cannot exceed the verified difference. Later BUSY sales vouchers match only with approved STEP45-C evidence, stable line identity, verified UOM conversion and a quantity that does not exceed the remaining verified difference. The same voucher line cannot resolve more than one BTC case. Replayed matching does not reduce remaining quantity twice. Awaiting BUSY posting, posting confirmed, resolved and rejected stay distinct. Posting confirmation requires a fully allocated difference and authoritative BUSY evidence. BUSY stock is not treated as changed without verified confirmation.

Workflow locks now carry an owner token and heartbeat. An expired created-at timestamp cannot steal a lock while the original execution is still heartbeating. Stale recovery is an atomic claim, and release deletes only the caller's lock. Stale physical counts, incompatible snapshot cutoffs, quarantined identities, ambiguous mappings and missing UOM conversions fail closed. Legacy transfer, adjustment and BTC write routes remain blocked on the historical production schema.

Admin Stock Transfers, Inventory Adjustments and BTC Reconciliation workspaces show source, destination, quantities, status, approvals, simulated impact, movement history and downloadable reports. Google Sheets Stock Transfers and BTC headers stay compatible with the already initialized production worksheets. Sheet preview staging uses isolated evidence namespaces and does not overwrite staff data or protected columns. Duplicate sheet submissions and concurrent edit conflicts are blocked. Real Google API calls and scheduled synchronization stay OFF.

Files: backend/services/inventory-movement-engine.js, backend/services/inventory-movement-workflow.service.js, backend/services/inventory-movement-report.js, backend/services/busy-correction-approval.service.js, backend/controllers/inventory-movement.controller.js, backend/routes/admin.routes.js, backend/services/google-sheets-worksheets.js, backend/test/step45d-engine.test.js, backend/test/step45d-compat.test.js, backend/test/step45d-http.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/pages/BusyAdjustmentWorkspace.jsx, saas-panel/src/pages/BtcReconciliation.jsx, docs/step45d-movement-engine.md, docs/step45d-schema-proposal.md, CHANGELOG.md.

Tests: STEP45-D1 re-ran focused tests after the review fixes. STEP45-D engine 10/10 passed. Isolated compatibility 2/2 and isolated HTTP workflow 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. Isolated MySQL backend suite with `--test-concurrency=1`: 1341 tests, 1333 passed, 0 failed, 8 skipped. Isolated MariaDB backend suite with `--test-concurrency=1`: 1341 tests, 1333 passed, 0 failed, 8 skipped. Q6 authenticated HTTP 1/1, STEP45-B HTTP 1/1, STEP45-C HTTP 1/1, STEP45-D compatibility 2/2 and STEP45-D HTTP 1/1 passed inside both suites. Skipped Godown and print cases were re-run and passed on both engines. Remaining suite skips are import, sequence, payment, MariaDB-client and VPS-port cases that require dedicated isolated databases or a VPS-style environment. Frontend lint 0 errors, 1 pre-existing Profile hook warning. Frontend `test/*.test.js` 11/11 and `src/lib/*.test.js` 24/24 passed. Frontend production build succeeded. Admin UI helper tests 102/102, admin lint 0 errors with 32 pre-existing hook warnings, and admin production build succeeded. Browser checks from STEP45-D implementation were not repeated because D1 review changes were backend safety fixes. Remaining risks: genuine BUSY sales rows without stable voucher-line identity stay evidence-only; operational execution remains off; a workflow process frozen for more than 60 seconds without a heartbeat can still be recovered as stale. Dedicated movement ledger tables remain an unexecuted proposal. No production migration is required. Deployment status: not deployed.

## [Release candidate] STEP45-C automated purchase/sales processing and BUSY API-ready inventory engine


23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `3df6707f98d69a3e80bba14068721bfc9e8a7ad0`. Builds a common inventory transaction engine for BUSY Excel registers and a future BUSY API. STEP45-C1 review closed fail-closed quarantine loading, isolated-only fake API HTTP, cross-source voucher fingerprints, reversed-batch duplicate exclusion, cancelled website-order accounting, and Excel quantity text preservation before commit. STEP45-A and STEP45-B evidence, staff corrections and quarantine exclusions stay preserved. No production access, real BUSY API calls, real Google API calls, migration execution, operational stock changes, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Scheduler, purchase/sales posting, website stock writes, Google synchronization and the BUSY network adapter stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

Excel and fake API adapters normalize purchases, sales, purchase returns, sales returns, cancellations and voucher amendments into the same engine. Original item code, voucher identity, line identity, date, material centre, quantity, UOM and source are preserved. Verified item mappings and historical UOM conversion factors are required. Conversion factor 1 is never assumed. Missing stable voucher-line identity blocks automatic posting. Duplicate files, overlapping periods, duplicate vouchers and amended transactions are detected. Rejected rows stay available in downloadable correction and exception reports. Preview, staging, approval and posting simulation are evidence-only.

Website sales match only authoritative order or voucher references plus a verified order line. Amount, customer name, SKU alone and approximate date are not used. Website, offline shop and unresolved sales stay distinct. Website checkout deduction is not applied again. Full Online, Full COD and Partial COD payment logic is unchanged. Returns and cancellations restore stock only with original voucher evidence, and restoration remains simulated while posting is off.

The approved STEP45-B BUSY snapshot is the cutoff. Transactions already included in closing stock are not replayed. Same-day cutoff cases stay blocked. Historical snapshots stay preserved.

A provider-neutral BUSY connector prepares Item Master, Stock Status, Purchase Register, Sales Register, Returns, Voucher Details, Material Centres and modified transactions. Isolated fake transport covers pagination, checkpoints, idempotency and bounded retries. Official documentation and access are pending, so the network adapter stays disabled and no endpoints or authentication schemes are invented.

Admin Purchase Register and Sales Register screens now process transactions through the common engine, show source and classification, preview website matching and stock impact, and download transaction or exception reports. A BUSY API Integration screen shows documentation and access pending. Manual execution is available. Future scheduler and Google Sheets synchronization interfaces stay disabled.

Files: backend/services/inventory-transaction-engine.js, backend/services/inventory-transaction-excel-adapter.js, backend/services/busy-api-connector.js, backend/services/inventory-transaction-workflow.service.js, backend/services/inventory-transaction-report.js, backend/controllers/inventory-transaction.controller.js, backend/routes/admin.routes.js, backend/test/step45c-engine.test.js, backend/test/step45c-compat.test.js, backend/test/step45c-http.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, saas-panel/src/pages/BusyTransactionProcessing.jsx, saas-panel/src/pages/BusyApiIntegration.jsx, saas-panel/src/pages/InventoryManagement.jsx, docs/step45c-purchase-sales-engine.md, docs/step45c-schema-proposal.md, CHANGELOG.md.

Tests: STEP45-C1 re-ran focused tests after the review fixes. STEP45-C engine 14/14 passed. Isolated compatibility 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. Isolated HTTP workflow 1/1 passed on both engines against `gc_ci` only, covering inspect, preview, stage, approve, simulate, reports, history, batch load, duplicate stage, website sales matching, genuine sales evidence-only preview, isolated fake API preview and stage, staff reverse denial, reverse, and unauthenticated history. Genuine purchase and sales workbooks parsed 77 and 23 lines with no stable voucher-line identity. Isolated MySQL backend suite with `--test-concurrency=1`: 1328 tests, 1322 passed, 0 failed, 6 skipped. Isolated MariaDB backend suite with `--test-concurrency=1`: 1328 tests, 1322 passed, 0 failed, 6 skipped. Q6 authenticated HTTP 1/1, STEP45-B HTTP 1/1, STEP45-C compatibility 1/1, and STEP45-C HTTP 1/1 passed inside both suites. Skipped Godown and print cases were re-run and passed on both engines. Remaining suite skips are import, sequence, payment, and VPS-port cases that require dedicated isolated databases or a VPS-style environment. Admin UI helper tests 102/102, changed admin files lint, admin production build, and browser verification on `http://127.0.0.1:5176` were completed during STEP45-C implementation and were not repeated because STEP45-C1 review changes were backend-only. Remaining risks: genuine BUSY registers lack stable voucher-line identity, so automatic posting stays blocked for those lines; official BUSY API documentation is still pending; operational posting remains off; a crashed workflow lock can be retried after 60 seconds. No production migration is required. Deployment status: not deployed.

## [Release candidate] STEP45-B BUSY stock correction approval and verified snapshot workflow

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `15d6d14d623846a419049779e500eb2638c6bfac`. Completes staff BUSY correction review, authorized mapping approval, verified BUSY Stock Status snapshot upload and approval, and reconciliation against approved Shop and Warehouse counts. STEP45-B1 review closed mapping durability, original BUSY-code matching, duplicate and concurrent stage/approval, stale snapshot protection, approval rollback, and fail-closed catalog loading before commit. No production access, real Google API calls, migration execution, operational stock changes, BUSY posting, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Google network, live synchronization, scheduler, purchase/sales posting, website stock writes, and automatic synchronization stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

Staff-reviewed BUSY correction workbooks and the STEP43-R6J action workbook are previewed for admin review. Eligible unique website SKU mappings can be bulk approved. Ambiguous mappings, missing products, variants, multiple BUSY codes, MRP differences, duplicate identities, and quarantine exclusions stay unresolved until individually reviewed. Missing products are not created and SKUs are not changed. Rejection and quarantine resolution require a reason. Correction history and a downloadable review report are available.

Fresh BUSY Stock Status workbooks are validated for report cutoff, item code, closing quantity, and inventory UOM. Quantities convert with verified historical unit factors and never assume factor 1. Missing codes, duplicates, negative balances, ambiguous mappings, missing conversions, and partial coverage are detected. Duplicate imports are rejected. Historical snapshots stay preserved. Authorized approval is required before a snapshot becomes current verified BUSY evidence. Snapshot approval does not modify operational stock.

Approved snapshot quantities are compared with approved Shop and Warehouse physical counts at compatible cutoffs. Purchase and sales already included in the snapshot are not added again. Later movements after the cutoff keep reconciliation from being fully verified. BTC preparation stays blocked unless reconciliation evidence is fully verified. BUSY posting and website stock updates remain disabled.

Files: backend/services/busy-correction-approval.service.js, backend/services/busy-verified-snapshot.service.js, backend/services/busy-staff-correction-review.js, backend/services/physical-count-workflow.service.js, backend/controllers/busy-verified-snapshot.controller.js, backend/routes/admin.routes.js, backend/test/step45b-workflow.test.js, backend/test/step45b-compat.test.js, backend/test/step45b-http.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, saas-panel/src/pages/BusyCorrectionReview.jsx, saas-panel/src/pages/BusyStockImport.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/PhysicalCountWorkspace.jsx, saas-panel/src/pages/BtcReconciliation.jsx, docs/step45b-busy-correction-snapshot.md, CHANGELOG.md.

Tests: STEP45-B1 re-ran focused tests after the review fixes. STEP45-B unit 4/4, isolated compatibility 1/1, isolated HTTP workflow 1/1, and R6-I staff-correction 4/4 passed on MySQL 8.0.46 port 3308. STEP45-B unit 4/4, isolated compatibility 1/1, and isolated HTTP workflow 1/1 passed on MariaDB 10.11.14 port 3312. Isolated HTTP verification started the updated backend against test database `gc_ci` only and exercised the new correction and snapshot routes, including preview, staging, approval, rejection, duplicate and concurrent prevention, verified UOM conversion, quarantine, full versus partial coverage, cutoff and later transactions, BTC eligibility, durable original-code mappings, and unchanged operational stock and SKUs. Isolated MySQL backend suite with `--test-concurrency=1`: 1312 tests, 1306 passed, 0 failed, 6 skipped. Isolated MariaDB backend suite with `--test-concurrency=1`: 1312 tests, 1306 passed, 0 failed, 6 skipped. Q6 authenticated HTTP 1/1, isolated physical-count HTTP 1/1, STEP45-A compatibility 1/1, and STEP45-B HTTP 1/1 passed inside both suites. Skipped Godown and print cases were re-run and passed on both engines. Remaining suite skips are import, sequence, payment, and VPS-port cases that require dedicated isolated databases or a VPS-style environment. Admin UI helper tests 102/102, including G3 wallet preview. Admin lint 0 errors, 32 pre-existing hook warnings. Admin production build succeeded. Remaining risks: production still needs a separately approved code deploy; genuine staff workbook approval remains an owner action; current BUSY evidence stays unverified until a fresh snapshot is uploaded and approved; BTC preparation stays blocked until fully verified reconciliation evidence exists; a crashed workflow lock can be retried after 60 seconds. No production migration is required. Deployment status: not deployed.

## [Release candidate] STEP45-A physical stock count, Google Sheets staging and approval workflow

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `319f8e32d249b48ff1760655a65928e337ace2f2`. Completes Shop and Warehouse physical count import, controlled staging, Super Admin review/approval, reconciliation, and BTC case preparation on the existing four Google Sheets persistence tables. STEP45-A1 review closed concurrent approval, duplicate-stage rollback, fail-closed quarantine loading, and evidence-only approval gaps before commit. No production access, real Google API calls, stock changes, migration execution, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Google network, live synchronization, scheduler, purchase/sales posting, website stock writes, and automatic synchronization stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

Staff-entered Shop and Warehouse counts are previewed from manual worksheet rows while Google network stays OFF. Blank quantities stay Not Counted, explicit zero is stored, and negative quantities, ambiguous identities, invalid UOM, quarantined items, duplicate batch submissions, and concurrent row-hash edits are rejected or blocked. Staging preserves staff-entered values and does not change operational stock. Count sessions move Draft → Submitted → Under Review → Approved or Rejected. Super Admin can approve or reject individual items or the full counted set. Rejection and correction require a reason. Approval records physical-count evidence only and does not change website sellable stock.

Reconciliation compares approved Shop plus Warehouse physical stock with verified BUSY book stock. Shop stock is never derived from BUSY minus Warehouse. Missing counts, unverified BUSY, shortage, excess, and balanced quantities are shown separately. Green is a verified match, orange is a verified shortage or excess, and red is a missing count, unverified BUSY quantity, or blocking exception. Historical BUSY snapshots are not treated as current confirmed stock. Live BTC preparation stays blocked until a current confirmed BUSY snapshot exists. Prepared shortage and excess cases support damaged, untraceable, Bill to Cut, excess, and other allocations, including partial quantities, and posting remains disabled. Duplicate BTC cases for the same reconciliation event are not created.

Admin Shop Physical Stock, Warehouse Physical Stock, Google Sheets Foundation, and BTC Reconciliation screens now expose count preview, staging, review, approval, workflow summary, reconciliation summary, and downloadable staff-correction and reconciliation reports. No additional production migration is required for this phase. Optional dedicated approved-count and BTC tables remain an unexecuted later proposal.

Files: backend/services/physical-count-workflow.service.js, backend/services/physical-count.service.js, backend/controllers/physical-count.controller.js, backend/routes/admin.routes.js, backend/test/step45a-workflow.test.js, backend/test/step45a-compat.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/pages/PhysicalCountWorkspace.jsx, saas-panel/src/pages/GoogleSheetsFoundation.jsx, saas-panel/src/pages/BtcReconciliation.jsx, docs/step45a-physical-count-workflow.md, CHANGELOG.md.

Tests: STEP45-A1 re-ran focused tests after the review fixes. STEP45-A unit 2/2, isolated compatibility 1/1, R6-J 1/1, and physical-count unit 4/4 passed on MySQL 8.0.46 port 3308. STEP45-A isolated compatibility 1/1 and R6-J 1/1 passed on MariaDB 10.11.14 port 3312. Isolated MySQL backend suite with `--test-concurrency=1`: 1306 tests, 1300 passed, 0 failed, 6 skipped. Isolated MariaDB backend suite with `--test-concurrency=1`: 1306 tests, 1300 passed, 0 failed, 6 skipped. Q6 remaining-schema compatibility 2/2, isolated physical-count HTTP 1/1, and STEP45-A compatibility 1/1 passed inside both suites. Skipped Godown and print cases were re-run and passed on both engines. Remaining suite skips are import, sequence, payment, and VPS-port cases that require dedicated isolated databases or a VPS-style environment. Admin UI helper tests 55/55, including G3 wallet preview and Google Sheets gate labels, were not repeated because STEP45-A1 review changes were backend-only. Changed admin files lint 0 errors, 2 pre-existing hook warnings. Admin production build succeeded. Isolated browser click-through on `http://127.0.0.1:5176` against MySQL `gc_ci` covered Shop Stock, Warehouse Stock, Google Sheets manual count preview, and BTC prepare remaining blocked while current BUSY is unverified. Remaining risks: current BUSY book stock remains unverified, so production BTC preparation from live evidence stays blocked; Google network remains OFF, so staff counts are imported from manual preview rows rather than a live sheet read; isolated STEP 43 approval still writes `product_stock_counts` on isolated test databases only; a crashed approval claim can be retried after 60 seconds. Deployment status: not deployed.

## [Release candidate] Storefront footer violet text

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from current branch SHA `1a7d99c66dc05c43e53e327640233d24ecd57191`. Updates shared footer text to violet `#7C3AED` on all storefront pages that use `Footer`. Newsletter gold card and green Subscribe button stay unchanged. STEP 38-G2/G3 finance work remains local/uncommitted. PR #6 is not merged. GitHub CI is required on the release commit. No deployment or PM2 restart.

Shop, Company, and Policies headings, category links, company links, policy links, the brand description under the logo, copyright text, and “Powered by Golden Radhika” now use `#7C3AED`. Link hover uses darker violet `#5B21B6`. Original logo colours, social icon colours, footer background, layout, spacing, and responsive design stay the same.

Files: frontend/src/components/Footer.jsx, CHANGELOG.md.

Tests: frontend lint 0 errors, 1 pre-existing Profile hook warning. Frontend `test/*.test.js` 11/11 passed. Frontend `src/lib/*.test.js` 24/24 passed. Frontend production build succeeded. Browser verification covers desktop and mobile homepage footer, newsletter, and a second shared-footer page. Google Sheets population execution remains pending verification. Deployment status: not deployed.

## [Release candidate] Storefront homepage newsletter and footer colour corrections

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from current branch SHA `cb6e8588ae5f25c019a72c3b9645d8ea86bfa134`. Changes only the homepage newsletter card colours and the shared footer column headings. Newsletter subscribe behaviour, APIs, database, inventory, Google Sheets, Delhivery, and other homepage sections are unchanged. STEP 38-G2/G3 finance work remains local/uncommitted. PR #6 is not merged. GitHub CI is required on the release commit. No deployment or PM2 restart.

The “Join the Golden Creation Community” card uses logo-matching gold `#A4724A` instead of black. Heading, supporting text, subscribe status, Privacy Policy, and Terms of Service text are white. The Subscribe button stays deep green `#1B332F` with white text. Surrounding light green background, rounded corners, spacing, and layout stay the same. Footer Shop, Company, and Policies headings use violet `#7C3AED`. Footer background, logo, links, social icons, and copyright stay unchanged.

Files: frontend/src/pages/ConnectedHome.jsx, frontend/src/components/Footer.jsx, CHANGELOG.md.

Tests: frontend lint 0 errors, 1 pre-existing Profile hook warning. Frontend `test/*.test.js` 11/11 passed. Frontend `src/lib/*.test.js` 24/24 passed. Frontend production build succeeded. Browser verification on local `http://127.0.0.1:5175` covered desktop and mobile homepage newsletter and footer, plus the shared About footer. Completed local tests were not repeated for this release commit. Remaining risks: unused legacy `Home.jsx` still has the previous newsletter colours because it is not the live homepage route. Google Sheets partial population execution remains pending verification. Deployment status: not deployed.

## [Release candidate] STEP 43-R6-K / R6-J / R6-I inventory population blockers and staff correction workflow

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from live SHA `ebaf933b0620289b56c065507aed660c4bdddccd`. Completes population identity handling, BTC case identity, owner-approved partial population, quarantine enforcement, staff correction review, history-warning classification, and historical Shop/Warehouse count save/submit staging. No production access, real Google API calls, stock changes, SKU renaming, product merging, automatic product creation, migration execution, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF. Google network, live synchronization, and scheduler stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

Parent and variant rows that share an original SKU now keep that SKU and use distinct catalog identities. Production `-C` pack/variant collisions stay populated as separate rows, while BUSY quantities for those SKUs remain quarantined. Genuine duplicate product SKUs, including production `9627` when two products share it and local-only `30928`/`30930`, stay excluded with durable `quarantine_exclusion` records. BTC rows use `Case Ref` so multiple historical cases for `8793` and `19536` are preserved. Owner-approved partial population writes unaffected identities and does not block thousands of valid items. Quarantined identities cannot enter operational sheet sync, BUSY posting, or website stock updates.

Historical Shop and Warehouse count save/submit now uses the existing `inventory_sheet_count_staging` and `inventory_sheet_sync_history` tables. Blank counts stay Not Counted, explicit zero is stored, and operational stock is unchanged. Count approval and operational apply remain blocked on the historical schema. No production migration was executed. The Google Sheets history warning now distinguishes blocking conflicts, quarantined items, and informational preview metadata.

Staff action workbook: `outputs/step43r6j-staff-correction/busy-staff-action-workbook.xlsx`. Original and reviewed BUSY workbooks stay outside Git. Missing original rejected row 4381 / BUSY code `11587` is preserved as an unresolved correction. Staff remarks remain unapproved.

Files: backend/services/busy-staff-correction-review.js, backend/services/catalog-identity-conflicts.js, backend/services/staff-correction-action-workbook.js, backend/services/google-sheets-populate.js, backend/services/google-sheets-adapter.js, backend/services/google-sheets-worksheets.js, backend/services/google-sheets-init.js, backend/services/physical-count.service.js, backend/services/website-stock-sync.service.js, backend/services/busy-adjustment.service.js, backend/scripts/step43r6i-staff-correction-review.js, backend/scripts/step43r6j-staff-action-workbook.js, backend/controllers/inventory-hij.controller.js, backend/routes/admin.routes.js, backend/test/step43r6j-population.test.js, backend/test/step43r6j-compat.test.js, backend/test/step43r6i-staff-correction.test.js, backend/test/step43r6a-google-sheets.test.js, backend/test/step43r5e-google-sheets.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/googleSheetsAdminUi.js, saas-panel/src/lib/googleSheetsAdminUi.test.js, saas-panel/src/pages/GoogleSheetsFoundation.jsx, saas-panel/src/pages/PhysicalCountWorkspace.jsx, docs/step43r6a-google-sheets-population.md, CHANGELOG.md.

Tests: R6-J population/identity/BTC/partial/quarantine/staff workbook 5/5 passed. R6-I 4/4, R6-A 4/4, R5-E 7/7, and BUSY correction 1/1 passed. Isolated R6-J compatibility 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. Q6 historical compatibility 2/2 passed on both engines after the count save/submit change. Admin UI helper 1/1. Changed admin files lint 0 errors, 1 pre-existing Physical Count hook warning. Admin production build succeeded. The staff-workbook unit test now uses a synthetic closure report so GitHub CI does not require generated workbooks. Full backend suite is left to GitHub CI. Browser click-through was not available. Remaining risks: staff remarks remain pending; genuine duplicates need owner verification; current BUSY book stock remains unverified; count approval stays blocked; staff-correction preview fails closed until the local closure report is present on the server; production population apply still needs a later approved network window after code deploy. No new production migration is required. Deployment status: not deployed.

## [Release candidate] STEP 43-R6-I staff-reviewed BUSY correction and population identity quarantine

23 December 2026. Included in the R6-K release candidate on `release/delhivery-packaging-admin-b46` from live SHA `ebaf933b0620289b56c065507aed660c4bdddccd`. Reads the genuine staff-reviewed BUSY correction workbook, classifies every staff remark, and quarantines unresolved mappings. Duplicate Google Sheets population identities stay blocked until owner verification. No production writes, BUSY posting, migration, Google API calls, stock updates, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF. Original and reviewed workbooks stay outside Git.

Staff remarks are review evidence only. The review never treats a remark as an approved mapping, never merges products, never renames SKUs, never creates products, and never changes website stock. Multiple BUSY item codes proposed for one website identity keep original codes, quantities, MRP and UOM as separate lines and do not sum quantities. Summary rejected count 266 versus 265 Correction rejected rows is the deleted original duplicate row 4381 (`11587`, MRP 3600); the remaining `11587` row 4382 stays pending. Corrected codes `40528`–`40532` are absent from the original BUSY Stock Status workbook and from the local website catalog, so they remain quarantined.

Local catalog `goldencreation_local` produced 5,758 population identities and 17 duplicate identity groups / 34 identity rows. Those duplicates stay quarantined and block population apply. This local catalog is not a production identity claim. Production population apply remains blocked while duplicate identities or unresolved staff corrections remain.

Files: backend/services/busy-staff-correction-review.js, backend/services/catalog-identity-conflicts.js, backend/services/google-sheets-populate.js, backend/services/google-sheets-adapter.js, backend/scripts/step43r6i-staff-correction-review.js, backend/test/step43r6i-staff-correction.test.js, saas-panel/src/lib/googleSheetsAdminUi.js, saas-panel/src/lib/googleSheetsAdminUi.test.js, saas-panel/src/pages/GoogleSheetsFoundation.jsx, CHANGELOG.md.

Tests: R6-I staff-correction and identity-quarantine 4/4 passed. R6-A mocked Sheets unit 4/4 passed. BUSY correction workbook 1/1 passed. Admin UI helper 1/1 passed. Genuine local read-only review used `goldencreation_local` and the gitignored workbooks. Full backend suite, isolated HTTP, admin lint, and production builds were not repeated. Browser click-through was not available. Remaining risks: 264 staff remarks remain `pending_staff_review`; 155+ products are marked not created; MRP and duplicate BUSY pairs need owner verification; corrected BUSY codes need a fresh BUSY export; production catalog identity conflicts were not re-queried. Deployment status: not deployed.

## [Release candidate] STEP 43-R6-B Inventory population and Sheets persistence

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `7cd4705d785cb03d0e852707152a96893d838a7d`. Prepares additive Google Sheets persistence, owner preview/apply for initial worksheet population, and a batched Shop/Warehouse count catalog. No production access, real Google API calls, credential reading, migration execution, deployment, or activation. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF. Google network, live synchronization, and scheduler stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

Warehouse Physical Count showed “No countable items found” because `listCountCatalog` resolved historical UOM by reloading the full unit-config context once per product. On a production-scale catalog that request can fail or time out, and the workspace treated a failed or still-loading catalog as an empty list. Catalog listing now batches stock, verified counts, variant counts, item-map UOMs, and a single unit-config context load. The workspace shows a loading state and surfaces catalog errors separately from a genuine empty result. Historical count draft save remains read-only.

The prepared migration creates only `inventory_sheet_configs`, `inventory_sheet_sync_history`, `inventory_sheet_row_versions`, and `inventory_sheet_count_staging` from the existing HIJ definitions. It does not run `ensureInventoryHijSchema`, does not create transfer, movement, or lifecycle ledgers, and does not add foreign keys. The runner stays stopped unless `GC_EXECUTE_SHEET_PERSISTENCE_MIGRATION=yes` and `GC_OWNER_APPROVAL=STEP43-R6A-SHEET-PERSISTENCE-MIGRATION-APPROVED`. Release review also requires exact `goldencreation_db` identity, checksummed backup evidence, isolated restore verification, existing-table compatibility checks, idempotent re-apply, and unchanged operational stock snapshots.

Initial population preview and apply are Super Admin only. Both require explicit owner confirmation, the network gate, and the four persistence tables, and writes go through the existing Google adapter batch operations. Item Master uses exact product and variant SKUs, brand, and verified UOM. BUSY Book Stock uses historical quantities and cutoff dates and keeps current confirmed stock unread. Shop counts stay blank when not counted. Warehouse recorded balances stay separate from verified physical counts. Shop stock is never derived from BUSY minus warehouse. Purchase and sales worksheets stay empty because genuine bill and sale-source identity is unverified. Repeated apply preserves staff-entered counts. Missing counts never become zero. Duplicate sheet or catalog identities block apply. Legacy header upgrades run only when a worksheet has headers and no data rows.

Files: backend/scripts/inventory-sheet-persistence-schema.js, backend/scripts/inventory-sheet-persistence-migration-runner.js, backend/scripts/inventory-hij-schema.js, backend/services/google-sheets-populate.js, backend/services/google-sheets-adapter.js, backend/services/google-sheets-init.js, backend/services/google-sheets-worksheets.js, backend/services/physical-count.service.js, backend/controllers/inventory-hij.controller.js, backend/routes/admin.routes.js, backend/test/step43r6a-google-sheets.test.js, backend/test/step43r6a-admin-http.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/googleSheetsAdminUi.js, saas-panel/src/lib/googleSheetsAdminUi.test.js, saas-panel/src/pages/GoogleSheetsFoundation.jsx, saas-panel/src/pages/PhysicalCountWorkspace.jsx, docs/step43r6a-google-sheets-population.md, CHANGELOG.md.

Tests: R6-A mocked Sheets unit 4/4 and R5-E 7/7 passed. Isolated historical HTTP R6-A 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. Q5 historical compatibility 2/2 passed on both engines after the catalog change. Isolated HIJ sheets preview/staging 1/1 passed on both engines. Admin UI helper 1/1. Changed admin files lint 0 errors. Admin production build succeeded. R6-B re-ran the focused mocked Sheets unit tests 4/4 after requiring backup checksum verification, isolated restore evidence, durable persistence, and the network gate. Full backend regression was not repeated. Browser click-through was not available. Remaining risks: production four-table migration is prepared and unexecuted; current BUSY book stock and physical counts remain unverified; historical count writes stay read-only; population needs a later approved network window after code deploy and migration. Deployment status: not deployed.

## [Released to branch] STEP 43-R5-E/F secure Google Sheets service account integration

23 December 2026. Release candidate on `release/delhivery-packaging-admin-b46` from production SHA `b07064b72027aa881d1ca3a9b32365fda7ad87df`. Adds a gated server-side Google Sheets service-account adapter, owner-only connection verification, idempotent ten-worksheet initialization, and preview synchronization. Live execution, scheduling, and real Google API calls stay OFF. Focused verification used isolated databases and mocked Google responses. No production access, migration, deployment, credential reading, or operational activation. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF. PR #6 is not merged. GitHub CI is required on the release commit.

The adapter authenticates with `GOOGLE_SHEETS_CLIENT_EMAIL`, `GOOGLE_SHEETS_PRIVATE_KEY`, and `GOOGLE_SHEETS_SPREADSHEET_ID` on the server only. Credential values are never returned to the frontend, logs, API responses, or Git. Connection verification, worksheet initialization, and authorized preview require Super Admin. Initialization creates missing worksheets, writes headers only when the header row is empty, and never deletes or overwrites existing staff data. Filters, frozen header rows, protected system columns, staff input validation, and green/orange/red conditional formatting are applied idempotently.

Synchronization remains backend-authoritative. Rows match exact item codes and verified variant SKUs. Existing UOM configuration and conversion factors are preserved. Batch reads, row hashes, duplicate prevention, conflict detection, and synchronization history are used when the isolated sheet tables exist. Staff count changes stay in staging and verification. Missing counts never become zero. Green is verified matching stock, orange is a verified discrepancy, and red is missing or unresolved information. Warehouse and Godown remain one physical location. Production admin screens hide synthetic development controls.

No duplicate inventory ledger was created. Historical production schema is reused. `inventory_sheet_*` persistence tables remain isolated-schema tables and are absent from the historical production fixture, so historical fake preview stays blocked and production staging stays disabled until a separately approved migration. Checkout, Razorpay, Delhivery, orders, BUSY confirmation, register posting, BTC posting, website stock synchronization, and operational stock are unchanged.

Files: backend/services/google-sheets-client.js, backend/services/google-sheets-worksheets.js, backend/services/google-sheets-init.js, backend/services/google-sheets-adapter.js, backend/controllers/inventory-hij.controller.js, backend/routes/admin.routes.js, backend/config/runtime-safety.js, backend/.env.example, backend/test/step43r5e-google-sheets.test.js, backend/test/step43r5e-admin-http.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/googleSheetsAdminUi.js, saas-panel/src/lib/googleSheetsAdminUi.test.js, saas-panel/src/pages/GoogleSheetsFoundation.jsx, docs/step43r4-google-sheets-owner-setup.md, docs/step43r5e-google-sheets-secure-integration.md, CHANGELOG.md.

Tests: R5-E unit tests 7/7 passed with mocked Google responses. R4 Sheets gate test, Q4 historical compatibility, and Q6 remaining-schema compatibility passed. Isolated historical HTTP R5-E 1/1 passed on MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. Isolated HIJ sheets preview/staging 1/1 passed on MySQL and MariaDB. STEP 38-G2 5/5 and G3 8/8 backend tests passed. Admin UI helper tests 58/58. Admin lint 0 errors, 32 warnings. Admin production build succeeded. Full backend regression was not repeated. Browser click-through was not available in this session. Remaining risks: real connection verification awaits owner credential configuration and a later approved network window; historical `inventory_sheet_*` tables are absent; live writes stay disabled. `migration_required=false` for this candidate. Deployment status: not deployed.

## [Released to branch] STEP 43-R4 consolidated inventory corrections and Google Sheets preparation

22 December 2026. Consolidated inventory corrections on `release/delhivery-packaging-admin-b46` from verified production SHA `2662540ca2d95942eaa2a80141b58062def6ea50`. Continues the existing inventory implementation. No production access, stock mutation, BUSY posting, real Google Sheets calls, credential creation, or deployment. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF. PR #6 is not merged.

Godown and Warehouse are treated as the same physical location. The separate Godown Recorded Stock tab is removed. Warehouse Stock now contains Warehouse Physical Count, Warehouse Excel Import, and Recorded Balance. Inventory UI uses Warehouse terminology. Existing godown API routes remain for compatibility, with warehouse aliases added. Shop and Warehouse are the only physical stock buckets. BUSY Main Store remains combined book stock. Recorded warehouse balances are not added to warehouse physical counts. Shop physical stock is never calculated as BUSY minus warehouse.

Warehouse, purchase, and sales correction workbooks are read-only XLSX downloads with distinct filenames. BUSY AutoFilter covers the complete populated correction range. Blank warehouse IN/OUT values are preserved. Missing, unverified zero, and confirmed zero stay distinct. Count dates and conversion factors are not invented. Purchase and sales preview state is remounted per tab. Unresolved sales stay blocked. Historical BTC screens and export read verified `bill_to_cut_records` and `bill_to_cut_history` fields and do not treat BTC quantities as current BUSY or physical stock. New BTC case creation, approval, resolution, and posting stay blocked.

The Google Sheets adapter is gated, backend-authoritative, and limited to isolated fake transport. Ten worksheets, protected columns, staff input validation, batch identity, row hashes, conflict detection, duplicate prevention, and audit history are prepared. Live synchronization and scheduling stay OFF. Website synchronization remains preview-only. Seeded or unverified zero is not shown as confirmed physical stock. Current website sellable stock is preserved. Production admin screens hide synthetic fixture controls.

No production migration or DDL. Existing historical schema is reused. Duplicate inventory, accounting, BTC, transfer, or movement ledgers were not created.

Files: backend/services/inventory-xlsx.js, backend/services/busy-stock-correction.js, backend/services/godown-warehouse-preview.js, backend/services/warehouse-stock-correction.js, backend/services/busy-register-correction.js, backend/services/busy-register-preview.js, backend/services/google-sheets-adapter.js, backend/services/inventory-q5-compat.js, backend/services/btc-reconciliation.service.js, backend/services/website-stock-sync.service.js, backend/controllers/godown-warehouse.controller.js, backend/controllers/busy-register.controller.js, backend/controllers/btc-reconciliation.controller.js, backend/controllers/inventory-hij.controller.js, backend/controllers/inventory-klm.controller.js, backend/routes/admin.routes.js, backend/test/step43r3c-correction.test.js, backend/test/step43r3c-admin-http.test.js, backend/test/step43r4-inventory.test.js, backend/test/step43r4-admin-http.test.js, backend/test/inventory-reconciliation.test.js, backend/test/step43n-godown-isolated.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/WarehouseStockWorkspace.jsx, saas-panel/src/pages/GodownWarehousePreview.jsx, saas-panel/src/pages/PhysicalCountWorkspace.jsx, saas-panel/src/pages/BusyRegisterPreview.jsx, saas-panel/src/pages/BusyStockImport.jsx, saas-panel/src/pages/BtcReconciliation.jsx, saas-panel/src/pages/GoogleSheetsFoundation.jsx, saas-panel/src/pages/WebsiteStockSync.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/pages/Godown.jsx, docs/step43r4-google-sheets-owner-setup.md, docs/step43r4-sellable-stock-policy.md, CHANGELOG.md.

Tests: R4 unit and correction workbook cases passed inside the full suites. Authenticated historical HTTP R4 1/1 and R3-C correction download 1/1 passed on isolated MySQL 8.0.46 port 3308 and MariaDB 10.11.14 port 3312. Isolated MariaDB backend suite with `--test-concurrency=1`: 1280 tests, 1274 passed, 0 failed, 6 skipped. Isolated MySQL backend suite: 1280 tests, 1272 passed, 2 failed only because the MariaDB client cases ran without the local root password; those 2 cases then passed with the isolated MariaDB root secret. Skipped Godown, print, and VPS port cases were re-run and passed on both engines. Remaining suite skips are import, sequence, and payment tests that require dedicated isolated databases. Admin lint 0 errors, 32 warnings. Admin UI helper tests 101/101. Admin production build succeeded. Frontend lint 0 errors, 1 warning. Frontend tests 24/24. Frontend production build succeeded. Focused local browser smoke on `http://127.0.0.1:5175` against a local `gc_ci` API confirmed Warehouse Stock navigation, legacy `view=godown` compatibility, Warehouse Physical Count, Warehouse Excel Import, BTC historical fields, Google Sheets preparation-only copy, hidden fake Sheets controls, and unverified/Not Counted labels. Genuine Excel testing was not repeated. STEP 38-G2/G3 uncommitted files remain intact. Remaining operational blockers: current BUSY book stock and physical counts remain unverified, sellable-stock policy awaits owner approval, Google Sheets credentials and spreadsheet sharing are not created, sale source stays Website or Unverified until Shop or Other identity is proven, and website synchronization, warehouse apply, register posting, BTC writes, live Sheets sync, and scheduling stay OFF. `migration_required=false`. Deployment status: not deployed. Production remains unchanged. GitHub CI is required on the release commit.

## [Fixed locally] STEP 43-R3-D BUSY correction workbook release

22 December 2026. Correction workbook release on `release/delhivery-packaging-admin-b46` from production/release commit `047ff40ec110d9bb4e5143386d3418cd098fd798`. Genuine BUSY Excel preview on the historical production schema succeeded, but Download correction workbook returned HTTP 503. Isolated historical MySQL reproduced the same failure: preview does not persist because STEP 43 table `inventory_import_previews` is absent, then `GET /admin/inventory/busy-stock/correction` queried that table and `sendImportError` mapped `ER_NO_SUCH_TABLE` to 503. The download did not depend on snapshot confirmation, stock posting, or an operational write gate. No production database writes, migration, catalog freeze, production restart, BUSY API, or Google Sheets writes. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF. Confirm valid snapshot remains disabled for genuine workbooks. PR #6 is not merged. Production is not deployed.

Correction download rebuilds the workbook from the validated previewed BUSY file without persisting previews or requiring confirm. The XLSX Summary sheet records Accepted, Rejected, and Warning-only counts. The Correction sheet includes only rejected and warning-only rows, with a Classification column and AutoFilter so staff can filter rejected rows without reviewing every source row. Duplicate and ambiguous SKUs are not auto-selected. Download requires the original preview `semanticSha256` and accepted/rejected counts; if catalog matching changed after preview, the API returns 409 and asks for a fresh preview. Register correction download uses the same preview-file path and requires the original `matchingSha256`; a later catalog match change also returns 409. Historical physical-count preview and correction stay fail-closed at 409 because counts remain read-only and `inventory_count_previews` is absent. Upload size and type errors return JSON 413/422. Unauthenticated correction downloads return 401 and staff without inventory permission return 403. Frontend download errors are caught and shown.

Files: backend/services/busy-stock-import.js, backend/services/busy-stock-correction.js, backend/services/busy-register-preview.js, backend/services/website-stock-sync.service.js, backend/controllers/inventory-reconciliation.controller.js, backend/controllers/busy-register.controller.js, backend/controllers/physical-count.controller.js, backend/routes/admin.routes.js, backend/test/step43r3c-correction.test.js, backend/test/step43r3c-admin-http.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/pages/BusyStockImport.jsx, saas-panel/src/pages/BusyRegisterPreview.jsx, CHANGELOG.md.

Tests: correction workbook unit 1/1; authenticated historical HTTP download 1/1 on isolated MySQL 8.0.46 port 3308 and 1/1 on isolated MariaDB 10.11.14 port 3312, including genuine BUSY Excel, register correction download, register rematch 409, count correction fail-closed, BUSY rematch 409, 8 MB limit, inventory permission, and no preview-table creation. Full backend suite is left to GitHub CI. Deployment status: not deployed.

## [Implemented locally] STEP 43-Q6 final inventory release closure, commit, and CI

22 December 2026. Inventory compatibility closure on `release/delhivery-packaging-admin-b46` from completed Q5. Production baseline remains `588a79cd4a8c2f03cdd2d28fc2cc5eed5950af8f`. Previous committed inventory candidate remains `84f52cbb8303a057116016434918edf9d4e627a4`. Production-verified remaining tables: `accounting_vouchers` 0 records, `accounting_voucher_lines` 0 records, `bill_to_cut_history` 57 records, `inventory_unit_master` 27 records, and existing `bill_to_cut_records` 26 records. No production database access, production migration, deployment, PM2 restart, catalog freeze, operational stock change, BUSY API execution, Google Sheets writes, payment or order mutation, or PR #6 merge. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

Historical schema detection now requires the verified `inventory_unit_master`, `accounting_vouchers`, `accounting_voucher_lines`, `bill_to_cut_records`, and `bill_to_cut_history` definitions, including unique voucher identity, unique voucher line numbers, unique unit `normalized_code`, and the verified foreign keys. Existing accounting voucher headers and lines are reused for read-only history and duplicate review. Existing `bill_to_cut_history` is reused as BTC audit history. The 26 BTC records and 57 history records remain preserved. No duplicate accounting, BTC, transfer, or movement ledgers were introduced. Nullable unique `external_event_key` values are not treated as sufficient idempotency. Column names and defaults such as voucher `status`, `stock_effect_status`, `posted_at`, `reversed_at`, and history `action` or `add_to_physical_count` are not treated as verified posting or lifecycle semantics. Obsolete missing-schema blockers for unit-master columns and recovered accounting voucher schema compatibility were removed from readiness evidence. Preview-only release does not require a production migration because the verified historical tables already exist, startup does not execute inventory DDL, and the production migration runner still refuses historical schemas before creating tables.

Operational write routes fail closed on the historical schema before inventory mutations. Current BUSY snapshot approval, staff physical counting, MAIN_STORE mapping review, and operational posting approvals remain activation requirements and do not block a correctly isolated preview-only release.

Files: backend/services/inventory-schema-compat.js, backend/services/inventory-unit-config.js, backend/services/inventory-q5-compat.js, backend/services/inventory-reconciliation-query.js, backend/services/btc-reconciliation.service.js, backend/services/physical-count.service.js, backend/services/stock-transfer.service.js, backend/services/website-stock-sync.service.js, backend/services/busy-adjustment.service.js, backend/services/google-sheets-adapter.js, backend/services/order-inventory-lifecycle.service.js, backend/scripts/inventory-historical-fixture.js, backend/test/step43q6-compat.test.js, backend/test/step43q6-admin-http.test.js, saas-panel/src/pages/BtcReconciliation.jsx, saas-panel/src/pages/BusyRegisterPreview.jsx, CHANGELOG.md.

Tests: Q6 focused compatibility 2/2 and authenticated admin HTTP 1/1 on isolated MySQL 8.0.46 port 3308 and on isolated MariaDB 10.11.14 port 3312. Because the historical fixture and schema detection changed, Q4 historical compatibility 3/3, Q4-B conversion 3/3, Q5 compatibility 2/2, and Q5 authenticated admin HTTP 1/1 were re-run on both engines and passed. Genuine BUSY stock, purchase, sales, and Godown workbooks previewed read-only. Isolated stock, BTC, history, and accounting counts remained unchanged after preview and refused writes. Unauthenticated inventory routes returned 401. Staff without inventory permission returned 403. Full backend suite, admin lint, and production builds were not repeated locally; GitHub CI is required on the release commit. Remaining risks: current BUSY book stock, physical-count columns, transfer header status, movement semantics, staged-import write semantics, accounting voucher posting semantics, and BTC history action semantics remain unverified. `migration_required=false` for the preview-only release. Deployment status: not deployed. Production readiness for operational activation is not claimed.

## [Implemented locally] STEP 43-Q5 unified inventory compatibility and local release readiness

22 December 2026. Local compatibility completion on `release/delhivery-packaging-admin-b46` from completed Q4 and Q4-B historical adapters. Production baseline remains `588a79cd4a8c2f03cdd2d28fc2cc5eed5950af8f`. Production-verified inventory baseline used for compatibility only: 5,791 products, 229 variants, 27 inventory units, 31 aliases, 5,255 product unit configuration versions, 5,470 conversion records, 15 BUSY snapshots, 6,201 historical snapshot lines, 39 import batches, 28,830 staged rows, and 26 `bill_to_cut_records`. No production database access, production migration, deployment, PM2 restart, catalog freeze, operational stock change, BUSY API execution, Google Sheets writes, payment or order mutation, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

Historical BUSY snapshot reads now use verified parent columns `id`, `batch_id`, `effective_cutoff`, `source_name`, `status`, `actor_id`, and `created_at`, joined to `inventory_import_batches`. Posted snapshots with zero lines are flagged as integrity exceptions and are not repaired. Superseded snapshots are excluded from current stock. Historical snapshots are not summed. Latest or partial snapshots are not treated as complete. Same-cutoff conflicting records are reported and left unresolved. Current BUSY book stock remains unverified until an approved current snapshot establishes coverage and cutoff. Existing `inventory_locations` MAIN_STORE shop-bucket mapping is review-required because BUSY Main Store is combined shop and warehouse; it was not remapped. `product_stock_counts` remains operational physical stock. Missing physical counts stay Not Counted. Shop quantity is never calculated as BUSY minus warehouse. Existing `bill_to_cut_records` are reused read-only. Six-decimal quantities are not rounded into three-decimal BTC fields. Damaged, untraceable, shortage, excess, and Bill to Cut allocations remain discrepancy-preview only. Historical staged purchase and sales batches are not posted. Duplicate file hashes and overlapping staged identities stay in review. `accounting_only` and `include_in_website` are observed without assuming historical write semantics. Existing movement and transfer tables are reused; transfer and movement execution stay disabled. Nullable `source_line_id` unique keys are not treated as sufficient idempotency. STEP 43 screens use compatibility adapters and keep unknown quantities unverified rather than verified zero. Isolated historical-schema fixtures remain fail-closed. The production migration runner still refuses historical or incompatible schemas before creating tables. STEP 43 snapshot tables without line tables remain repairable as STEP 43 synthetic schemas. No additive production tables were required.

Files: backend/services/inventory-schema-compat.js, backend/services/inventory-unit-config.js, backend/services/inventory-historical-adapter.js, backend/services/inventory-q5-compat.js, backend/services/inventory-reconciliation-query.js, backend/services/busy-stock-import.js, backend/services/busy-register-preview.js, backend/services/godown-warehouse-preview.js, backend/services/physical-count.service.js, backend/services/btc-reconciliation.service.js, backend/services/stock-transfer.service.js, backend/services/inventory-movement-history.service.js, backend/services/inventory-reports.service.js, backend/services/website-stock-sync.service.js, backend/services/busy-adjustment.service.js, backend/services/uom-mapping-proposal.js, backend/controllers/inventory-reconciliation.controller.js, backend/controllers/btc-reconciliation.controller.js, backend/scripts/inventory-historical-fixture.js, backend/scripts/inventory-production-migration-runner.js, backend/scripts/inventory-busy-schema.js, backend/scripts/inventory-count-schema.js, backend/scripts/inventory-register-schema.js, backend/scripts/inventory-btc-schema.js, backend/scripts/inventory-hij-schema.js, backend/scripts/inventory-klm-schema.js, backend/test/step43q4-historical-compat.test.js, backend/test/step43q4b-conversion.test.js, backend/test/step43q5-compat.test.js, backend/test/step43q5-admin-http.test.js, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/pages/BusyStockImport.jsx, saas-panel/src/pages/PhysicalCountWorkspace.jsx, saas-panel/src/pages/BtcReconciliation.jsx, saas-panel/src/pages/BusyRegisterPreview.jsx, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/pages/WebsiteStockSync.jsx, saas-panel/src/pages/GoogleSheetsFoundation.jsx, saas-panel/src/pages/InventoryReports.jsx, CHANGELOG.md.

Tests: Q5 focused compatibility and authenticated admin HTTP 3/3 on isolated MySQL 8.0.46 port 3308 and 3/3 on isolated MariaDB 10.11.14 port 3312. Q4 historical compatibility 3/3 and Q4-B conversion 3/3 on both engines after Q5 fixture updates. Isolated MySQL backend suite with `--test-concurrency=1`: 1269 tests, 1261 passed, 0 failed, 8 skipped. Isolated MariaDB backend suite: 1269 tests, 1261 passed, 2 failed only because the MariaDB client cases ran without the local root password; those 2 cases then passed 2/2 with the isolated MariaDB root secret. Remaining MariaDB skips matched the MySQL skip set except F77 and sequential numbering, which ran on MariaDB. Isolated Godown, print, and VPS port cases skipped by the suite environment were re-run and passed on both engines. Genuine BUSY stock, purchase, sales, and Godown workbooks previewed read-only. Authenticated admin HTTP routes and previously recorded browser workflows remained preview-only. Admin lint 0 errors, 32 warnings. Admin UI helper tests 101/101. Admin production build succeeded. Frontend lint 0 errors, 1 warning. Frontend tests 11/11. Frontend production build succeeded. Prior Razorpay, checkout, catalog, Excel import, inventory, and G2/G3 behaviour was preserved. Remaining risks: current BUSY book stock, physical-count columns, transfer header status, movement semantics, staged-import write semantics, and accounting voucher posting remain unverified. Deployment status: not deployed. Production readiness is not claimed.

## [Implemented locally] STEP 43-Q4-B existing product unit conversion integration

22 December 2026. Local conversion-compatibility implementation on `release/delhivery-packaging-admin-b46` from the completed Q4 historical adapters. Production baseline remains `588a79cd4a8c2f03cdd2d28fc2cc5eed5950af8f`. No production database access, production migration, deployment, PM2 restart, catalog freeze, operational stock change, BUSY posting, Google Sheets writes, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

Historical schema detection now requires verified `product_unit_conversions` and `inventory_transfer_lines` definitions. Current read-only conversion uses exact SKU/product identity, `products.active_unit_config_id`, configuration ownership and active status, unit master plus normalized aliases, and stored `product_unit_conversions.factor_to_base`. Entered quantities convert to base with precise decimal arithmetic that respects `quantity_precision`, `quantity_increment`, and `allow_fractional`. Base quantities convert to website quantities only through the verified website-unit factor. Missing, ambiguous, inactive, zero, or negative factors fail closed. Factor 1 is never assumed. Historical BUSY snapshot factors and stored transfer-line factors are preserved and are not recalculated from current configuration. Transfer history reads verified line fields without assuming transfer header status or movement semantics. The 5,244 UOM proposal is reconciled locally against existing configuration and conversion factors without creating mappings, writing `inventory_item_map`, or changing website prices. Unit master, aliases, configurations, conversions, prices, and historical records remain unchanged. BUSY book stock and BTC stay blocked while parent snapshot metadata and physical-count semantics remain unverified. Migration guards refuse historical schemas and preserve `product_unit_conversions`.

Files: backend/services/inventory-schema-compat.js, backend/services/inventory-unit-config.js, backend/services/inventory-historical-adapter.js, backend/services/inventory-movement-history.service.js, backend/services/uom-mapping-proposal.js, backend/scripts/inventory-historical-fixture.js, backend/scripts/inventory-production-migration-runner.js, backend/test/step43q4-historical-compat.test.js, backend/test/step43q4b-conversion.test.js, CHANGELOG.md.

Tests: Q4-B focused conversion unit and isolated compatibility 3/3 on MySQL 8.0.46 `gc_43q4b_itest` port 3308; 3/3 on MariaDB 10.11.14 `gc_43q4b_itest` port 3312. Q4 completed tests were not re-run. Full backend suite, admin lint, and production builds were not re-run. Deployment status: not deployed. Production readiness is not claimed.

## [Implemented locally] STEP 43-Q4 production-compatible unified inventory

22 December 2026. Local compatibility implementation on `release/delhivery-packaging-admin-b46` from inventory candidate `84f52cbb8303a057116016434918edf9d4e627a4`. Production baseline remains `588a79cd4a8c2f03cdd2d28fc2cc5eed5950af8f`. No production database access, production migration, deployment, PM2 restart, catalog freeze, operational stock change, BUSY posting, Google Sheets writes, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

The existing STEP 43 inventory implementation now detects the verified historical production schema and fails closed on unknown, mixed, or incomplete definitions. Historical BUSY snapshot lines, unit master, aliases, and product unit-configuration versions are reused through read adapters. Current BUSY book stock stays unread until parent snapshot completeness metadata is verified. Current conversion stays blocked because `product_unit_config_versions` has no verified conversion-factor source. Historical line conversion uses stored `factor_to_base` only. The 5,244 UOM proposal is reconciled against existing configuration without creating mappings for the 536 products that have no configuration pointer, without writing `inventory_item_map`, and without changing website prices or historical factors. New BUSY uploads stay preview-only. Repeated historical snapshots are not summed as current stock. Missing physical counts stay Not Counted. Website sales already recorded in BUSY keep movement preview 0.

The Q2 production migration runner and the six schema helpers refuse historical, mixed, unknown, and incomplete schemas before DDL. Isolated STEP 43 apply remains available only for absent or STEP 43 synthetic schemas. No additive production tables were created.

Files: backend/services/inventory-schema-compat.js, backend/services/inventory-unit-config.js, backend/services/inventory-historical-adapter.js, backend/scripts/inventory-historical-fixture.js, backend/scripts/inventory-production-migration-runner.js, backend/scripts/inventory-busy-schema.js, backend/scripts/inventory-count-schema.js, backend/scripts/inventory-register-schema.js, backend/scripts/inventory-btc-schema.js, backend/scripts/inventory-hij-schema.js, backend/scripts/inventory-klm-schema.js, backend/services/inventory-reconciliation-query.js, backend/services/busy-register-preview.js, backend/services/godown-warehouse-preview.js, backend/services/busy-stock-import.js, backend/services/physical-count.service.js, backend/services/btc-reconciliation.service.js, backend/services/uom-mapping-proposal.js, backend/controllers/inventory-reconciliation.controller.js, backend/test/step43q4-historical-compat.test.js, CHANGELOG.md.

Tests: Q4 unit 2/2; isolated MySQL 8.0.46 `gc_43q4_itest` port 3308 historical compatibility 3/3; isolated MariaDB 10.11.14 `gc_43q4_itest` port 3312 historical compatibility 3/3; inventory reconciliation unit 12/12; UOM proposal 1/1; register mapping 9/9; Q2 migration safety 5/5 on MySQL `gc_ci` port 3308; Godown isolated and genuine mapping 6/6. Full backend suite, admin lint, and production builds were not re-run. Deployment status: not deployed. Production readiness is not claimed.

## [Corrected locally] STEP 43-Q2 VPS compatibility and inventory migration safety

22 December 2026. Safety correction on `release/delhivery-packaging-admin-b46` from CI-green `f4026eec407d6f631548ac61a8bdd38078bff623`. Production baseline remains `588a79cd4a8c2f03cdd2d28fc2cc5eed5950af8f`. No production migration, backup restore into production, deployment, PM2 restart, catalog freeze, operational stock change, BUSY posting, Google Sheets API calls, or feature activation. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

VPS isolated tests set `GC_ISOLATED_TEST=true` and a dotenv `PORT=5001`. Inventory isolated servers now use a dedicated dotenv file without `PORT=5001` and keep a free local port on the `gc_ci` localhost profile so they cannot collide with STEP 41-B8E on port 5001. The production migration runner now requires explicit `DB_HOST`, `DB_PORT`, `DB_USER`, and `GC_EXPECTED_HOSTNAME`; verifies connected hostname, database, and port; stores durable lock timestamps with `UTC_TIMESTAMP()`; refuses automatic takeover of a running or failed lock; requires `STEP43-Q2-INVENTORY-MIGRATION-RECOVERY-APPROVED` for interrupted recovery; finishes a durable lock only for the owning process; refuses incompatible pre-existing inventory table definitions before additional DDL; requires backup dump identity plus independent restore-verification evidence; and returns stock-change results only with before/after operational stock evidence. Isolated schema guards still refuse `goldencreation_db` and `goldencreation_local`. Migrations remain additive `CREATE TABLE IF NOT EXISTS` only.

Files: backend/scripts/inventory-production-migration-runner.js, backend/test/step43q2-migration-safety.test.js, backend/test/step43o-catalog-and-migration.test.js, backend/test/isolated-admin-api-runtime.js, backend/test/busy-stock-import-isolated.test.js, backend/test/busy-register-preview-isolated.test.js, backend/test/busy-register-staging-isolated.test.js, backend/test/btc-reconciliation-isolated.test.js, backend/test/physical-count-isolated.test.js, backend/test/inventory-reconciliation-isolated.test.js, backend/test/inventory-hij-isolated.test.js, backend/test/inventory-klm-isolated.test.js, backend/test/step43p-release-safety.test.js, CHANGELOG.md.

Tests: Q1 VPS-style focused tests 12/12 were reused because the port correction source did not change in Q2. Q2 safety unit and isolated tests 11/11 on MySQL `gc_ci` port 3308; isolated MariaDB `gc_ci` port 3312 safety tests 5/5. GitHub CI is required on the correction commit. Deployment status: not deployed. Production migration is not executed.

## [Reviewed locally] STEP 43-Q1 production inventory migration readiness preflight

22 December 2026. Readiness review of CI-green commit `f4026eec407d6f631548ac61a8bdd38078bff623` on `release/delhivery-packaging-admin-b46`. Production baseline remains `588a79cd4a8c2f03cdd2d28fc2cc5eed5950af8f`. GitHub Actions `51032910899` remains valid only for that exact SHA. No production database access, production migration, production table change, deployment, PM2 restart, catalog freeze, operational inventory change, commit, push, or PR #6 merge. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

Confirmed VPS deploy defect on `f4026ee`: `deploy/deploy.sh` runs isolated tests with `GC_ISOLATED_TEST=true` and a dotenv file that sets `PORT=5001`. Isolated configuration overrides the spawned server port, so inventory isolated servers and STEP 41-B8E admin tests both bound 5001 under different advisory locks. A local VPS-style isolated MySQL `gc_ci` run reproduced `port 5001 was not released` and a 45000ms timeout. GitHub CI did not set `GC_ISOLATED_TEST`, so that run did not exercise the VPS listener path. Inventory isolated servers now use a dedicated dotenv file without `PORT=5001` and keep a free local port on the `gc_ci` localhost profile. The production migration runner and six schema helpers were not changed. Any later commit of this correction requires a new exact-SHA CI verification and separate owner approval.

Files: backend/test/isolated-admin-api-runtime.js, backend/test/busy-stock-import-isolated.test.js, backend/test/busy-register-preview-isolated.test.js, backend/test/busy-register-staging-isolated.test.js, backend/test/btc-reconciliation-isolated.test.js, backend/test/physical-count-isolated.test.js, backend/test/inventory-reconciliation-isolated.test.js, backend/test/inventory-hij-isolated.test.js, backend/test/inventory-klm-isolated.test.js, backend/test/step43p-release-safety.test.js, CHANGELOG.md.

Tests: Q1 source review of runner, six schema helpers, live checkout/catalog/stock/admin/order paths, and `deploy/deploy.sh`. Local VPS-style isolated MySQL `gc_ci` port 3308 reproduced the port 5001 collision on `f4026ee` (10 pass, 1 fail, 1 timeout). After the correction, release-safety and catalog/migration unit tests 6/6, and the same VPS-style inventory plus admin subset 12/12. Full GitHub CI was not repeated. Production readiness remains blocked. Deployment status: not deployed.

## [Corrected locally] STEP 43-P2 GitHub CI inventory test failures

22 December 2026. Correction on `release/delhivery-packaging-admin-b46` after inventory commit `8efffc8`. GitHub CI run `51030104602` failed on MySQL 8.0 and MariaDB 10.11 with 8 backend failures. No production database access, production migration, deployment, PM2 restart, catalog freeze, operational stock change, BUSY posting, Google Sheets API calls, or UOM persistence. STEP 38-G2/G3 finance work remains local/uncommitted. Operational stock execution gates stay OFF.

Confirmed CI failures: isolated catalog fixture inserted two categories from a two-value pair; Excel dates written at IST midnight parsed as the previous UTC day; CI `orders` schema lacked `sequential_order_no` and related payment columns; isolated inventory servers required a dotenv file and the `gc_ci_user` profile that GitHub CI does not provide. After those corrections, GitHub CI run `51031710286` failed because inventory isolated tests held the catalog fixture lock for the full API run and `catalog fixture GET_LOCK and RELEASE_LOCK use the same database session` timed out after 30000ms. Inventory isolated tests now use a separate `step43_inventory_fixture` lock. Isolated apply remains limited to `gc_ci` or `*_itest` with `GC_ISOLATED_TEST`. Production and `goldencreation_local` stay refused.

Files: backend/services/inventory-spreadsheet-reader.js, backend/services/inventory-spreadsheet-mapping.js, backend/test/d1-catalog-fixture.js, backend/config/runtime-safety.js, backend/test/runtime-safety.test.js, backend/test/isolated-admin-api-runtime.js, backend/test/busy-register-mapping.test.js, backend/test/btc-reconciliation-isolated.test.js, backend/test/busy-register-preview-isolated.test.js, backend/test/busy-register-staging-isolated.test.js, backend/test/busy-stock-import-isolated.test.js, backend/test/physical-count-isolated.test.js, backend/test/inventory-reconciliation-isolated.test.js, backend/test/inventory-hij-isolated.test.js, backend/test/inventory-klm-isolated.test.js, CHANGELOG.md.

Tests: register mapping including UTC calendar dates 9/9; runtime-safety 14/14; CI-like isolated inventory on MySQL `gc_ci` port 3308 without parent `GC_ISOLATED_TEST` 8/8; catalog fixture D1 4/4; HIJ/count/UOM/release-safety unit 12/12; parallel catalog lock plus inventory isolated tests 11/11. GitHub CI re-run pending. Deployment status: not deployed. Production readiness is not claimed.

## [Prepared locally] STEP 43-P Inventory Phase 1 final release commit and GitHub CI

22 December 2026. Local release preparation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, actual stock change, catalog freeze, BUSY posting, Google Sheets API calls, commit, push, deployment, or PM2 restart. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41, STEP 42, and completed STEP 43-A/O inventory behaviour are preserved.

Phase 1 remains preview and review only. Operational stock execution gates stay OFF, including genuine BUSY confirm, Godown apply, register posting, transfer completion, website synchronization apply, live Google Sheets, and BUSY API posting. Missing shop counts stay Not Counted. Godown balances stay unverified. BUSY Main Store stays combined book stock. Already deducted website sales keep movement preview 0. Phase 1 staging cannot update operational stock.

The bulk UOM mapping proposal reused the STEP 43-O match workbook. 5,244 exact unique identities with one valid BUSY unit were proposed. Duplicate BUSY codes `11587` and `31015` were excluded. Ambiguous identities never entered the matched UOM set. No UOM mappings were persisted and catalog records were unchanged. Future persistence requires explicit owner approval.

`backend/scripts/inventory-production-migration-runner.js` is an executable guarded runner covering BUSY, count, register, BTC, HIJ, and KLM schemas in foreign-key dependency order. Direct invocation without approval still stops. Production execution requires owner approval, `goldencreation_db` identity and port, backup SHA-256, `GET_LOCK`, durable `inventory_schema_migrations` lock, idempotent re-apply, progress and failure logs, and connection cleanup. Isolated verification applied all six schemas twice on isolated MySQL 8.0.46 `gc_ci` port 3308 and isolated MariaDB 10.11.14 `gc_ci` port 3312 with unchanged website and physical quantities. Startup on isolated MySQL succeeded before inventory tables existed and after they were applied; startup did not create inventory tables.

Files: backend/scripts/inventory-production-migration-runner.js, backend/services/uom-mapping-proposal.js, backend/scripts/step43p-uom-proposal.js, backend/scripts/step43p-verify-isolated-migration.js, backend/scripts/step43p-verify-startup.js, backend/test/uom-mapping-proposal.test.js, backend/test/step43p-release-safety.test.js, backend/test/step43o-catalog-and-migration.test.js, docs/step43p-phase1-release.md, CHANGELOG.md.

Tests: STEP 43-P focused unit 6/6. Isolated MySQL backend suite with `--test-concurrency=1`: 1252 tests, 1247 passed, 0 failed, 5 skipped. Isolated MariaDB functional inventory tests 9/9. Previously skipped MariaDB client cases F77 and sequential numbering migration passed 2/2 when `GC_MARIADB_BIN` and port 3312 were set. Import, sequence, and payment destructive cases remained skipped because dedicated databases and the required `gc-reg-mysql8` data directory were not present. Admin lint 0 errors, 32 warnings. Admin production build succeeded. G2/G3 backend 13/13 and admin UI helper suite including G3 and inventory labels 57/57. Browser UI was not verified because browser tools were not available. Deployment status: not deployed. Production readiness is not claimed.

## [Implemented locally] STEP 43-O Actual catalog matching and final release preparation

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, database migration, actual stock change, catalog freeze, commit, push, deployment, or PM2 restart. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41, STEP 42, and completed STEP 43-A/N inventory behaviour are preserved. Isolated `gc_ci` was not used as the business catalog.

Existing authorized local configuration identified `goldencreation_local` on `127.0.0.1:3306`. Read-only matching used exact SKU identity against local products and variants. Local catalog snapshot: 5,623 products, 5,622 not deleted, 3,890 active, 1,732 inactive, 193 variants. Products `updated_at` 2026-12-17 17:14:08 UTC; variants `updated_at` 2026-12-01 06:33:21 UTC. These results are not current production data. BUSY rows: 5,248 exact product SKU matches, 0 exact variant SKU matches, 255 missing from website, 17 ambiguous. Website SKUs missing from BUSY: 520. Godown: 269 exact product matches, 2 exact variant matches, 6 ambiguous, 0 missing from website, 31 missing from BUSY. Barcode mismatches: 52. Catalog inventory UOM is absent, so 5,248 matched BUSY rows are missing UOM. Negative BUSY quantities: 109. Stock difference review rows: 629. Quantity equality was not assumed. Product-name matching was not used.

The additive inventory production migration runner covering BUSY, count, register, BTC, HIJ, and KLM schemas was prepared and not executed. Isolated schema guards still refuse catalog databases. Phase 1 remains preview and review only, with operational and external integration gates OFF. Missing shop counts stay Not Counted. Godown balances stay unverified until staff confirmation.

Files: backend/services/catalog-sku-reconciliation.js, backend/scripts/step43o-catalog-match.js, backend/scripts/inventory-production-migration-runner.js, backend/controllers/inventory-klm.controller.js, backend/test/step43o-catalog-and-migration.test.js, saas-panel/src/pages/InventoryManagement.jsx, docs/step43o-catalog-matching-release.md, CHANGELOG.md.

Tests: STEP 43-O focused unit 2/2. Admin lint 0 errors, 32 warnings. Admin production build succeeded. Browser UI was not verified because browser tools were not available. Full backend suite and MariaDB isolated suite were not re-run. Deployment status: not deployed. Production readiness is not claimed.

## [Implemented locally] STEP 43-N Genuine BUSY Stock Status and Godown workbook integration

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, actual stock adjustment, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality, STEP 42 Order Print, and completed STEP 43-A/M inventory behaviour are preserved. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged. Original BUSY and Godown workbooks remain in gitignored `inputs/busy-original/` and are not committed.

Genuine BUSY Stock Status is recognized on `Sheet1`. Independent verification found the header on row 7; the claimed header row 8 is the first item row. The report period is 01-04-2026 to 19-12-2026, and the snapshot date is 2026-12-19. `Cl. Qty` is combined Main Store book stock. The parser trims item-code whitespace, preserves leading zeros, skips title, blank, and totals rows, reports 2 missing codes and 4 duplicate groups, and does not merge duplicates. Negative BUSY quantities are preserved and flagged. Product names, brands, categories, MRP, DP, HSN, weight, and dimensions are not updated from this workbook. Genuine Stock Status confirm stays preview-only.

Godown Excel `Products` uses exact `Variant SKU` matching and cached `balance` values, including shared-formula results. QTY, IN, OUT, and balance stay independent. Blank IN/OUT may mean no recorded movement. Missing or unresolved balance is not converted to zero. Count date and verification status are not invented. UOM is mapped only from an unambiguous BUSY identity. Warehouse staging preview and staff review do not apply operational stock.

Main Store is combined BUSY book stock and is not assigned to shop or warehouse. Missing shop counts remain Not Counted. Shop stock is not calculated as BUSY minus warehouse. BTC stays pending without compatible verified physical counts. Website sales matching uses website order and BUSY bill references. Already deducted website sales and dispatch-deducted physical stock keep movement preview 0. Ambiguous identity requires manual review. Register dates overlapping the 19 December 2026 snapshot are classified as pre-snapshot, same-day cut-off unknown, or post-snapshot. Pre-snapshot lines are not replayed.

Files: backend/services/inventory-spreadsheet-mapping.js, backend/services/inventory-spreadsheet-reader.js, backend/services/busy-stock-import.js, backend/services/busy-register-preview.js, backend/services/godown-warehouse-preview.js, backend/services/inventory-reconciliation.js, backend/services/inventory-reconciliation-query.js, backend/controllers/godown-warehouse.controller.js, backend/controllers/busy-register.controller.js, backend/routes/admin.routes.js, backend/scripts/step43n-inspect-genuine-workbooks.js, backend/scripts/step43n-analyze-genuine-workbooks.js, backend/scripts/step43n-genuine-preview.js, backend/test/step43n-genuine-mapping.test.js, backend/test/step43n-godown-isolated.test.js, backend/test/busy-register-mapping.test.js, backend/test/inventory-reconciliation.test.js, saas-panel/src/pages/BusyStockImport.jsx, saas-panel/src/pages/BusyRegisterPreview.jsx, saas-panel/src/pages/GodownWarehousePreview.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, docs/step43n-genuine-stock-status-godown.md, CHANGELOG.md.

Tests: STEP 43-N mapping 5/5; spreadsheet mapping 8/8; register mapping 8/8; inventory reconciliation unit 12/12; physical count unit 4/4; KLM gates 3/3; admin UI inventory labels 3/3; isolated MySQL `gc_ci` Godown staging 1/1, including leading-zero SKU, missing balance remaining missing, staff review, confirm refusal, and unchanged `product_stock_counts`. Genuine read-only parse: Stock Status 5522 rows, Godown 277 rows. Full backend suite, MariaDB isolated suite, admin lint, and production builds were not re-run in this step. Browser UI was not verified because browser tools were not available. Deployment status: not deployed. Production readiness is not claimed. Remaining blockers: authorized local catalog matching, fresh shop counts, Godown verification, duplicate and missing BUSY codes, 31 Godown SKUs absent from BUSY, negative BUSY quantities, and unknown same-day snapshot cut-off.

## [Implemented locally] STEP 43-K/L/M BUSY adjustment, website stock synchronization, and inventory reports

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, website stock synchronization, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality, STEP 42 Order Print, and completed STEP 43-A/J inventory behaviour are preserved. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged. Orders 106 and 108 were not modified.

STEP 43-K prepares BUSY adjustment proposals from approved BTC cases and register corrections. States cover draft, pending approval, approved, awaiting BUSY posting, posting confirmation pending, posted and verified, rejected, and reconciliation required. Approval does not change BUSY stock. Independent posting evidence and a subsequent BUSY snapshot or equivalent verified transaction evidence are required before a case is fully resolved. Duplicate preparation, duplicate posting confirmation, stale snapshot approval, quantity over-allocation, and unauthorized approval are rejected. Direct BUSY API integration stays disabled. The Excel proposal is labelled as an authorized operator workbook and is not claimed as an official BUSY-importable format.

STEP 43-L keeps BUSY book stock, verified shop stock, verified warehouse stock, damaged or non-sellable quantity, outstanding website commitments, current website sellable stock, and proposed website sellable stock separate. The default sellable-stock policy remains `pending_owner_approval`. Preview is idempotent. Isolated apply requires owner approval, transaction locking, version checks, and concurrent-order detection. Production website synchronization stays disabled. Negative quantities are blocked and quantities are not silently rounded.

STEP 43-M activates Inventory Reports for the 18 required reports with date, brand, category, SKU, location, and status filters and authorized Excel export. Purchase costs stay omitted unless the user has cost permission. The Inventory admin module now includes BUSY Adjustment, Website Stock Synchronization, and Inventory Reports, and displays disabled production execution gates. Isolated synthetic fixtures are labelled and are not presented as business inventory.

Files: backend/scripts/inventory-klm-schema.js, backend/scripts/step43klm-mariadb-setup.js, backend/scripts/step43klm-ui-seed-isolated.js, backend/scripts/step43klm-ui-cleanup-isolated.js, backend/scripts/step43klm-ui-verify.mjs, backend/scripts/step43klm-stock-invariance.js, backend/services/inventory-excel.js, backend/services/busy-adjustment.service.js, backend/services/website-stock-sync.service.js, backend/services/inventory-reports.service.js, backend/services/inventory-movement-history.service.js, backend/controllers/inventory-klm.controller.js, backend/routes/admin.routes.js, backend/test/inventory-klm.test.js, backend/test/inventory-klm-isolated.test.js, backend/test/inventory-reconciliation.test.js, saas-panel/src/pages/BusyAdjustmentWorkspace.jsx, saas-panel/src/pages/WebsiteStockSync.jsx, saas-panel/src/pages/InventoryReports.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, docs/step43klm-adjustment-sync-reports.md, CHANGELOG.md.

Tests: KLM unit 3/3; inventory unit set 33/33; admin UI inventory labels 3/3. Isolated MySQL `gc_ci` consolidated inventory regression 8/8 and isolated MariaDB 10.11.14 `gc_ci` consolidated inventory regression 8/8, covering BUSY snapshot to physical count to BTC to adjustment proposal to verified posting confirmation to website synchronization preview, purchase/sales duplicate protection, checkout lifecycle, stock transfer conservation, fake Google Sheets preview, reports, and unchanged website/shop/warehouse quantities. Schema applied twice on isolated MySQL 8 `gc_ci` port 3308 and isolated MariaDB `gc_ci` port 3312. Final isolated MySQL backend suite with `--test-concurrency=1`: 1240 tests, 1235 passed, 0 failed, 5 skipped. Skipped cases required an isolated import database, isolated sequence database, isolated payment database, or the isolated MariaDB 10.11 client. A prior parallel `npm test` run collided on port 5001 and the catalog fixture lock; those collisions did not reproduce in the sequential run. Admin lint 0 errors, 32 warnings. Admin production build succeeded. Isolated admin UI verified all inventory sections, website synchronization preview for `43KLM-UI` with BUSY 12, shop 4, warehouse 3, website 20 unchanged, and the complete reconciliation report on desktop 1280x900 and mobile 390x844. Isolated UI product stock remained website 20, shop 4, warehouse 3 after preview. Deployment status: not deployed. Production readiness is not claimed. Remaining owner decisions: genuine BUSY mappings, physical-count formats, sellable-stock policy, operational posting, and official BUSY adjustment import verification.

## [Implemented locally] STEP 43-H/I/J stock transfer, order inventory lifecycle, and Google Sheets foundation

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality, STEP 42 Order Print, and completed STEP 43-A/G inventory behaviour are preserved. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged. Orders 106 and 108 were not modified.

Shop to warehouse and warehouse to shop transfers use canonical physical stock only. Draft, submit, approve, complete, reject, and cancel are available with SKU or variant selection, available quantity, UOM, date, staff identity, remarks, history, filters, Excel export, and a printable slip. Completion deducts source and adds destination in one transaction, rejects same-location, incompatible UOM, insufficient or stale source quantity, duplicate approval, and duplicate execution, and keeps total physical stock conserved. Website sellable stock and BUSY book stock stay unchanged. Decimal non-variant quantities stay pending. Operational transfer execution stays disabled outside isolated tests.

Existing Full Online, Full COD, Partial COD, payment capture, failure, cancellation, dispatch, AWB, delivery, COD collection, and return inspection rules were inspected and left unchanged in production. Isolated synthetic events record durable movement identities. Website stock is deducted once, capture does not deduct again, unverified payment release is rejected, late capture cannot race with a verified release, dispatch requires an explicit shop or warehouse location, AWB booking and delivery do not deduct physical stock, and damaged returns stay non-sellable. Manual order stock policy remains `pending_owner_approval`.

Google Sheets is a controlled staff input and reporting foundation with fake transport only. Proposed worksheets cover Item Master, BUSY Book Stock, Shop and Warehouse Physical Stock, BTC Reconciliation, Purchase and Sales Registers, Stock Transfers, Inventory Summary, and Sync History. Preview preserves leading-zero SKUs, detects duplicate rows and hash conflicts, and stages counts without changing operational stock. Live execution, scheduling, and credentials stay disabled. Stock Movement History is active and separates applied movements from proposed, staged, and pending records.

Files: backend/scripts/inventory-hij-schema.js, backend/scripts/step43hij-mariadb-schema.js, backend/scripts/step43hij-ui-seed-isolated.js, backend/scripts/step43hij-ui-cleanup-isolated.js, backend/scripts/step43hij-ui-verify.mjs, backend/services/stock-transfer.service.js, backend/services/order-inventory-lifecycle.service.js, backend/services/google-sheets-adapter.js, backend/services/inventory-movement-history.service.js, backend/controllers/inventory-hij.controller.js, backend/routes/admin.routes.js, backend/test/inventory-hij.test.js, backend/test/inventory-hij-isolated.test.js, backend/test/inventory-reconciliation.test.js, saas-panel/src/pages/StockTransferWorkspace.jsx, saas-panel/src/pages/GoogleSheetsFoundation.jsx, saas-panel/src/pages/StockMovementHistory.jsx, saas-panel/src/pages/OrderInventoryLifecycle.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, docs/step43hij-transfer-lifecycle-sheets.md, CHANGELOG.md.

Tests: HIJ unit 4/4; admin UI inventory labels 3/3; inventory reconciliation unit 12/12; physical count unit 4/4; BTC unit 2/2; register mapping 8/8; isolated MySQL `gc_ci` HIJ 1/1, including catalog SKU lookup, same-location and UOM rejection, RBAC, duplicate approval, concurrent complete 200/409, conservation shop 10 to 7 and warehouse 4 to 7, website deduct once, capture with no second deduction, unverified release 409, verified release, late capture 409, dispatch location required, AWB/delivery/COD with no physical change, return inspection restrictions, fake sheet leading zeros and duplicate rows, movement history SKU, and Excel export. Schema applied twice on isolated MySQL 8 `gc_ci` port 3308 and isolated MariaDB 10.11.14 `gc_43hij_itest` port 3312. Admin lint 0 errors, 32 warnings including existing-style hook warnings on the new transfer and history workspaces. Admin production build succeeded. Isolated admin UI saved a transfer draft for `43HIJ-UI` with available shop stock 8, previewed fake Sheets rows `001242` and `43UI-MATCH`, and showed movement history on desktop 1280x900 and mobile 390x844. Isolated UI product stock remained website 20, shop 8, warehouse 5 after draft save. Deployment status: not deployed. Remaining owner decisions: production transfer execution, manual order stock policy, live Google Sheets credentials and scheduler, and accepted-return restore after inspection.

## [Implemented locally] STEP 43-D/E/F/G remaining physical count, BTC, and register staging

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality, STEP 42 Order Print, and completed STEP 43-B/C/D inventory behaviour are preserved. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged.

STEP 43-D shop and warehouse counting was already complete and was re-verified on the isolated admin UI. STEP 43-E now opens BTC cases from the latest confirmed BUSY snapshot and verified shop plus warehouse counts. Positive, negative, and zero differences keep exact snapshot and count-session references. Quantity-wise allocations use damaged, untraceable, Bill to Cut, excess, and other. Approval requires Super Admin or `inventory_approve` and does not change BUSY or website stock. A non-zero case cannot be resolved until independent posting is confirmed. STEP 43-F and STEP 43-G reuse the verified genuine-format parser. Synthetic fixtures can be confirmed into isolated staging batches, bills, and lines. Duplicate file hashes and overlapping bill lines are rejected. Purchase history filters by supplier and date. Sales history filters by customer, date, and unmatched review. Website orders already deducted keep movement preview 0. Sales lines whose website identity cannot be established require manual review. SKU match does not invent an inventory UOM from the register unit. `Main Store` stays unresolved. Delivery Challan stock impact stays pending. Operational stock posting stays disabled. Genuine workbooks remain preview-only.

Files: backend/scripts/inventory-btc-schema.js, backend/scripts/inventory-register-schema.js, backend/scripts/step43-ui-seed-isolated.js, backend/scripts/step43-ui-cleanup-isolated.js, backend/scripts/step43-ui-verify.mjs, backend/services/btc-reconciliation.service.js, backend/services/busy-register-preview.js, backend/controllers/btc-reconciliation.controller.js, backend/controllers/busy-register.controller.js, backend/routes/admin.routes.js, backend/test/btc-reconciliation.test.js, backend/test/btc-reconciliation-isolated.test.js, backend/test/busy-register-mapping.test.js, backend/test/busy-register-preview-isolated.test.js, backend/test/busy-register-staging-isolated.test.js, saas-panel/src/pages/BtcReconciliation.jsx, saas-panel/src/pages/BusyRegisterPreview.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, docs/step43efg-btc-and-registers.md, CHANGELOG.md.

Tests: BTC unit 2/2; register mapping 8/8 including the new UOM assertion; admin UI inventory labels 3/3; isolated MySQL `gc_ci` BTC 1/1, including positive/negative/zero cases, quantity-wise allocation, unauthorized approval, resolve blocked until independent posting confirmation, Excel export, and unchanged website/BUSY quantities; isolated register preview 1/1; isolated purchase/sales staging 1/1, including duplicate confirm 409, supplier and unmatched-review history, correction workbook, Excel export, Delivery Challan pending stock impact, and unchanged website stock. Admin lint 0 errors, 30 warnings. Isolated admin UI verified Shop Stock, Warehouse Stock, BTC Reconciliation, Purchase Register, and Sales Register on desktop 1280x900 and mobile 390x844, including draft save, BTC case open, synthetic preview, staging confirm, history, and exports. Deployment status: not deployed. Remaining gaps: Main Store location, explicit inventory UOM maps, Delivery Challan samples and stock rules, genuine physical-count workbook compatibility, and operational register posting.

## [Implemented locally] STEP 43-E Genuine BUSY workbook format integration

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality, STEP 42 Order Print, and STEP 43-B/C/D inventory behaviour are preserved. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged.

Genuine BUSY purchase and sales registers are parsed with the existing configurable mapping engine. Import type must be Purchase, Sales, or Delivery Challan; worksheet name `Sales Register` is not used to infer direction. Date, Bill No, Particulars, and Material Centre carry forward only inside a valid bill group. Orphan continuation rows are rejected. Item code, quantity, barcode, and item amount are never carried forward. Numeric item codes and barcodes are normalized without scientific notation; text codes keep leading zeros. `Pcs.`, `SET`, `PKT`, `BOX`, and `PAD` stay distinct. `Main Store` remains an unresolved material-centre mapping. Bill Total is taken once per bill and is not summed with Item Amount. Sales `Sheet1` is not imported as a second register. Delivery Challan remains a separate type with stock impact pending. Website orders already deducted by checkout or dispatch are flagged. Preview does not post purchase, sales, challan, BUSY, or website stock. Original workbooks stay in gitignored `inputs/busy-original/` and are not committed.

Files: backend/services/inventory-spreadsheet-reader.js, backend/services/inventory-spreadsheet-mapping.js, backend/services/busy-register-preview.js, backend/controllers/busy-register.controller.js, backend/routes/admin.routes.js, backend/scripts/step43e-write-synthetic-register-fixtures.mjs, backend/scripts/step43e-genuine-register-preview.js, backend/test/busy-register-mapping.test.js, backend/test/busy-register-preview-isolated.test.js, saas-panel/src/pages/BusyRegisterPreview.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/lib/adminApi.js, saas-panel/src/lib/inventoryReconciliationUi.js, docs/step43e-busy-register-format.md, .gitignore, CHANGELOG.md.

Tests: register mapping 7/7; spreadsheet mapping 8/8; admin UI inventory labels 3/3; isolated MySQL `gc_ci` register preview 1/1, including unauthorized 403, explicit import type, purchase/sales grouping, Sheet1 rejection, website-order flag, repeated-upload duplicate review, confirm 409, and unchanged website stock. Genuine read-only parse: purchase 77 item rows / 4 bills; sales 23 item rows / 15 bills. Admin lint 0 errors, 28 warnings. Browser UI was not re-verified in this step because no browser tools were available. Deployment status: not deployed. Remaining gaps: Main Store location, catalog match of genuine numeric codes against live SKUs, stable voucher-line identity, Delivery Challan samples and stock rules, and STEP 43-F/G posting.

## [Implemented locally] STEP 43-D Shop and warehouse physical stock counting

22 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality and STEP 42 Order Print are unchanged. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged. STEP 43-B/C dashboard and BUSY import behaviour is preserved.

Shop Stock and Warehouse Stock are verified physical-count workspaces. Staff save drafts and submit sessions; operational `product_stock_counts` change only after Super Admin or `inventory_approve` approval. Blank quantity means not counted. Explicit zero is allowed. Decimal counts that cannot be stored in the existing integer operational column stay in `inventory_verified_product_counts` with operational application pending. Variant products require explicit variant counts; historical aggregate counts are retained and never copied onto variant rows. Excel import reuses the STEP 43-C spreadsheet reader and mapping engine. Partial workbooks do not treat missing rows as zero. Confirm creates a pending session only. Duplicate file hashes, equivalent sessions, stale overlapping approvals, stock movement after counting, unauthorized approval, negative counts, and unverified UOM conversions are rejected. Production operational application stays disabled. Dashboard BTC uses verified compatible counts when present and otherwise falls back to STEP 43-B/C `product_stock_counts`. GREEN requires complete current compatible verified counts and zero difference. BTC cases store BUSY snapshot and count-session references for STEP 43-E. Damaged, untraceable, and Bill to Cut adjustments are not implemented.

Files: backend/scripts/inventory-count-schema.js, backend/services/physical-count.service.js, backend/controllers/physical-count.controller.js, backend/services/inventory-spreadsheet-mapping.js, backend/services/inventory-reconciliation.js, backend/services/inventory-reconciliation-query.js, backend/routes/admin.routes.js, backend/test/physical-count.test.js, backend/test/physical-count-isolated.test.js, backend/test/inventory-spreadsheet-mapping.test.js, backend/test/inventory-reconciliation.test.js, backend/test/busy-stock-import-isolated.test.js, saas-panel/src/pages/PhysicalCountWorkspace.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/adminApi.js, docs/step43d-physical-count-schema.md, CHANGELOG.md.

Tests: physical count unit 4/4; spreadsheet mapping 8/8; inventory reconciliation unit 12/12; isolated MySQL `gc_ci` physical count 1/1, including manual entry, Excel import, shop/warehouse separation, missing versus explicit zero, decimal pending application, partial import, duplicate confirmation, approval/rejection, unauthorized approval, stale stock-movement conflict, concurrent approval lock, rollback, audit history, dashboard BTC GREEN, and unchanged website/BUSY quantities; isolated STEP 43-C BUSY import 1/1; isolated STEP 43-B dashboard 1/1; inventory status 9/9; product import 6/6; order print 17/17; Delhivery admin UI 54/54; admin UI inventory labels 3/3. Schema applied twice on isolated MySQL 8.0.46 `gc_ci` port 3308 and isolated MariaDB 10.11.14 `gc_43d_itest` port 3312. Admin lint 0 errors, 28 warnings including one existing-style hook warning on the new count workspace. Admin production build succeeded. Isolated admin UI saved a shop draft without changing operational stock and was verified on desktop and mobile. Deployment status: not deployed. Genuine physical-count workbook compatibility remains unverified until official files are available.

## [Implemented locally] STEP 43-C BUSY Stock Status Excel import with synthetic workbooks

21 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, `goldencreation_local` migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality and STEP 42 Order Print are unchanged. Checkout, payment, dispatch, Delhivery, and accounting records are unchanged. STEP 43-B read-only dashboard behaviour is preserved when no confirmed snapshot exists.

BUSY Stock Import is active on the local inventory dashboard. Workbooks are mapped by worksheet, header row, and column names. Column letters are not hardcoded. Synthetic fixtures under `outputs/step43c-synthetic-fixtures/` are development files and are not verified official BUSY export formats. Item codes are stored as text so leading zeros survive. Numeric Excel item codes are rejected when the original identity cannot be established. Matching uses exact product or variant SKU, or an explicit item map. Product name is never used. Ambiguous, duplicate, unmatched, missing, and invalid rows stay rejected and are not silently imported. Confirming a snapshot writes BUSY book stock only. Website sellable stock, variant stock, and physical shop/warehouse counts are unchanged. Duplicate file hashes, equivalent semantic snapshots, stale older snapshot dates, changed confirmation files, and concurrent imports are rejected. Dashboard BTC uses confirmed BUSY closing quantity minus verified shop plus warehouse counts. Missing values stay missing. GREEN, ORANGE, and RED follow complete compatible verified counts. Purchase and sales registers remain fixtures only; stock mutations, automatic BUSY posting, and Google Sheets sync are not activated.

Files: backend/scripts/inventory-busy-schema.js, backend/scripts/step43c-write-synthetic-fixtures.mjs, backend/services/inventory-spreadsheet-reader.js, backend/services/inventory-spreadsheet-mapping.js, backend/services/busy-stock-import.js, backend/services/inventory-reconciliation-query.js, backend/controllers/inventory-reconciliation.controller.js, backend/routes/admin.routes.js, backend/test/inventory-spreadsheet-mapping.test.js, backend/test/busy-stock-import-isolated.test.js, backend/test/inventory-reconciliation.test.js, saas-panel/src/pages/BusyStockImport.jsx, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, saas-panel/src/lib/adminApi.js, docs/step43c-busy-stock-import-schema.md, CHANGELOG.md.

Tests: spreadsheet mapping 7/7; inventory reconciliation unit 11/11; admin UI inventory labels 3/3; isolated MySQL `gc_ci` BUSY import 1/1, including unauthorized 403, leading zeros, product and variant matching, duplicate and concurrent protection, stale snapshot rejection, rollback, and unchanged website/physical quantities; isolated STEP 43-B dashboard 1/1. Schema applied twice on isolated MySQL 8.0.46 `gc_ci` port 3308 and isolated MariaDB 10.11.14 `gc_43c_itest` port 3312. Admin lint 0 errors, 27 pre-existing warnings. Admin production build succeeded. Isolated admin UI imported the synthetic Stock Status workbook and showed GREEN, ORANGE, and RED dashboard rows. Deployment status: not deployed. Genuine BUSY compatibility remains unverified until official exports are available.

## [Implemented locally] STEP 43-B Inventory foundation and read-only reconciliation dashboard

21 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `588a79c`. No production database access, production writes, migration, deployment, PM2 restart, catalog freeze, BUSY API, Google Sheets API, commit, or push. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality and STEP 42 Order Print are unchanged. Checkout, payment holds, manual orders, dispatch, Delhivery, Razorpay, and accounting records are unchanged.

Inventory Overview is a read-only reconciliation dashboard. Website sellable stock stays in `products.stock_quantity` and `product_variants.stock`. Physical counts stay in `product_stock_counts`. BUSY book stock is shown as Not Imported and is not copied from website stock. Missing physical counts stay Not Recorded. A recorded zero without audit evidence stays Unverified. Product-level physical counts are not copied onto variant rows. BTC difference is calculated only when genuine BUSY stock and verified compatible physical counts exist; live rows stay RED until BUSY snapshots and inventory UOM are configured. Future inventory modules are labelled Coming Soon or Pending Configuration. Existing operational stock, Warehouse, and Shop Products screens remain available. The reconciliation XLSX export is authorized, read-only, preserves item-code text, and omits purchase cost.

Files: backend/services/inventory-reconciliation.js, backend/services/inventory-reconciliation-query.js, backend/controllers/inventory-reconciliation.controller.js, backend/routes/admin.routes.js, backend/test/inventory-reconciliation.test.js, backend/test/inventory-reconciliation-isolated.test.js, saas-panel/src/pages/InventoryManagement.jsx, saas-panel/src/pages/InventoryReconciliationDashboard.jsx, saas-panel/src/lib/inventoryReconciliationUi.js, saas-panel/src/lib/inventoryReconciliationUi.test.js, saas-panel/src/lib/adminApi.js, docs/step43b-inventory-reconciliation-schema.md, CHANGELOG.md.

Tests: inventory reconciliation unit tests 11/11; inventory status and stock detail 16/16; admin UI inventory labels 3/3; order print UI 4/4; order print backend 17/17; product import 6/6; isolated MySQL `gc_ci` read-only dashboard and export 1/1, including unauthorized 403 and unchanged stock quantities. Admin lint 0 errors, 27 pre-existing warnings. Admin production build succeeded. Isolated admin UI was verified on desktop and mobile against synthetic `gc_ci` data. Deployment status: not deployed.

## [Corrected locally] STEP 42-D2 VPS isolated port test coordination

21 December 2026. Correction on `release/delhivery-packaging-admin-b46` from candidate `d575876`. No production database access, production writes, migration, deployment, PM2 restart, catalog freeze, or provider API calls. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality and catalog freeze state are unchanged.

VPS isolated deployment runs the backend suite with `GC_ISOLATED_TEST=true` and `PORT=5001`. `step41b8e-admin-integration.test.js` and `step41b8e-isolated-port.test.js` both spawn `server.js` on that port. The port test spawned before taking the catalog fixture lock and treated a listener log as readiness, then issued one health fetch. The competing server could answer that fetch, or exit and leave `ECONNREFUSED` while the port-test child was still alive. Isolated admin API tests now take the existing catalog fixture lock before spawning, wait for HTTP health from the intended child PID, strip `NODE_TEST_CONTEXT` from the server child, and release port 5001 before unlocking. Production PORT and startup are unchanged. Order Print business logic is unchanged.

Files: backend/test/isolated-admin-api-runtime.js, backend/test/step41b8e-admin-integration.test.js, backend/test/step41b8e-isolated-port.test.js, CHANGELOG.md.

Tests: local VPS-style isolated full suite reproduced `fetch failed` / `ECONNREFUSED` on `step41b8e-isolated-port.test.js`. After the correction, isolated port + admin integration + print fixture passed 5/5 consecutive runs with port 5001 released and no leftover `server.js` children; full isolated suite 1191 tests, 1186 passed, 0 failed, 5 skipped, including the previously failing VPS-style health check and isolated print read-only verification. GitHub CI is required on the correction commit. Deployment status: not deployed.

## [Release candidate] STEP 42-C Admin Order Print verification

21 December 2026. Release preparation on `release/delhivery-packaging-admin-b46` from production baseline `22d391f`. No production database access, production writes, migration, deployment, PM2 restart, or provider API calls. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality and catalog freeze state are unchanged.

Order print PDFs now embed bundled Noto Sans Regular and Bold under the SIL Open Font License 1.1, including the Indian Rupee sign, without Windows font paths. Trusted synthetic thumbnails embed; missing, oversized, malformed, and unavailable images fall back to a placeholder. Isolated `gc_ci` Order Detail uses the existing admin-modules, commerce, orders, and shipping-snapshot schema initialization. Authenticated Orders list Print, Order Detail Print Order, and bulk preview were verified locally. Print remains a read-only GET path during catalog freeze.

Files: backend/assets/fonts/NotoSans-Regular.ttf, backend/assets/fonts/NotoSans-Bold.ttf, backend/assets/fonts/OFL.txt, backend/services/order-print-pdf.js, backend/test/order-print.test.js, CHANGELOG.md.

Tests: backend order-print 17/17; isolated MySQL gc_ci fixture 1/1; admin UI order-print 4/4; Delhivery admin UI 54/54. Admin lint 0 errors; admin production build succeeded. GitHub CI is required on the release commit. Deployment status: not deployed.

## [Implemented locally] STEP 42-B Admin Order Print Management

21 December 2026. Local implementation on `release/delhivery-packaging-admin-b46` from production baseline `22d391f`. No production database access, production writes, migration, deployment, PM2 restart, commit, push, or provider API calls. STEP 38-G2/G3 finance work remains local/uncommitted. STEP 41 catalog functionality is unchanged.

Admins with orders permission can print an Order Sheet or Packing Slip from Order Detail, each Orders list row, or a bulk selection of up to 25 orders. Preview is authenticated, print-only, and outside the admin sidebar. Documents use the official logo and verified business identity, IST timestamps, stored payment amounts, historical item snapshots, and packing/checking signature fields. Order Sheets are marked “Not a tax invoice”. Packing slips omit prices, discounts, GST, totals, paid amounts, and COD amounts. Print GET JSON/PDF routes are read-only, send `Cache-Control: private, no-store`, and never expose purchase cost or margin. Existing GST/proforma billing PDFs, customer invoices, Delhivery labels, and manifests are unchanged.

Files: backend/services/order-print.service.js, backend/services/order-print-images.js, backend/services/order-print-pdf.js, backend/controllers/order-print.controller.js, backend/routes/admin.routes.js, backend/test/order-print.test.js, backend/test/order-print-isolated.test.js, saas-panel/src/pages/Orders.jsx, saas-panel/src/pages/OrderDetail.jsx, saas-panel/src/pages/OrderPrint.jsx, saas-panel/src/components/OrderPrintDocument.jsx, saas-panel/src/lib/orderPrint.js, saas-panel/src/lib/orderPrint.test.js, saas-panel/src/lib/adminApi.js, saas-panel/src/App.jsx, saas-panel/src/styles/order-print.css, CHANGELOG.md.

Tests: backend order-print 14/14; isolated MySQL gc_ci fixture 1/1; admin UI order-print 4/4; GST/order packing/cancellation 22/22; Delhivery B75 plus G2/G3 17/17; Delhivery admin UI 54/54. Admin production build succeeded. Deployment status: not deployed.

## [Corrected locally] STEP 41-D6C18 VPS isolated admin API health-check port

21 December 2026. Correction on `release/delhivery-packaging-admin-b46` from candidate `39ee9e5`. No production DB connection, production SQL, migration, deployment, or restart. STEP 38-G2/G3 finance work remains local/uncommitted.

VPS isolated deployment runs `npm test` with `GC_ISOLATED_TEST=true`, `PORT=5001`, and an isolated dotenv file that also sets `PORT=5001`. Isolated configuration loading overrides inherited values, so the spawned admin API bound `127.0.0.1:5001`. The B8E test still chose a random port and health-checked that other port, which is why GitHub CI passed and the VPS isolated suite failed. The test now uses port 5001 in isolated mode, waits for the listener log, and health-checks that same port. Child processes are stopped on success and failure. Isolated `PORT=5001` safety is unchanged.

Files: backend/test/step41b8e-admin-integration.test.js, backend/test/step41b8e-isolated-port.test.js, CHANGELOG.md.

Tests: local VPS-style isolated MySQL 8 `gc_ci` reproduced `isolated admin API did not become healthy` with `Server running on 127.0.0.1:5001`. After the correction, normal admin integration plus port regressions 3 passed / 1 skipped; VPS-style admin integration plus port regressions 4/4. GitHub CI is required on the correction commit. Deployment status: not deployed.

## [Corrected locally] STEP 41-D6C15 MySQL CI catalog fixture lock and cleanup

20 December 2026. Correction on `release/delhivery-packaging-admin-b46` from candidate `57f8567`. No production DB connection, production SQL, migration, deployment, or restart. STEP 38-G2/G3 finance work remains local/uncommitted.

GitHub MySQL 8.0 CI failed because catalog fixture files ran in parallel against shared `gc_ci` tables. `ensureD1CatalogSchema` released `step41_d1_schema` after backfilling `product_categories`, so another file could insert memberships for a newly created product before the fixture wrote the same primary key, and cleanup could delete memberships only for the migration to restore them before `DELETE FROM products`. The order-protected `Product.delete` path was not reached on the first failure. A later cleanup foreign-key error skipped `connection.end()`, leaked the atomic-save `GET_LOCK` session, and left `node --test` alive until the 10-minute CI timeout. Catalog fixture tests now hold one advisory lock for schema setup, membership writes, and cleanup; `GET_LOCK`/`RELEASE_LOCK` stay on the same session; connections close even when cleanup fails. Product deletion rollback, foreign keys, and D6C13/D6C14 Promise compatibility are unchanged.

Files: backend/test/d1-catalog-fixture.js, backend/test/d1-catalog-fixture-lock.test.js, backend/test/product-delete-membership.test.js, backend/test/product-import-membership.test.js, backend/test/public-inactive-category.test.js, backend/test/product-save-atomic.test.js, backend/test/product-save-atomic-setup.test.js, backend/test/step41b8e-admin-integration.test.js, CHANGELOG.md.

Tests: isolated MySQL 8.0.46 `gc_d6c15_itest` on port 3308 reproduced Duplicate entry and `fk_product_categories_product` cleanup failure, then hung after the leaked connection. After the correction, focused catalog/D6C13 tests 31/31; parallel delete/import/inactive/atomic/setup/lock runs 5/5 at 15/15; authenticated admin integration 1/1. GitHub CI is required on the correction commit. Deployment status: not deployed.

## [Corrected locally] STEP 41-D6C13 production catalog migration Promise/callback compatibility

20 December 2026. Correction on `release/delhivery-packaging-admin-b46` from approved catalog candidate `81d1ec7`. No production DB connection, production SQL, migration, deployment, or restart. STEP 38-G2/G3 finance work remains local/uncommitted.

The production `product_categories` migration uses a mysql2 Promise connection, while freeze-state read/write wrapped `connection.query()` with callbacks. mysql2 Promise `query(sql, values, callback)` ignores that callback and returns `[rows, fields]`, so the migration hung before `migrationLock` activation. A shared query helper now supports callback and Promise connections/pools and executes each SQL statement once. It follows only real Promises, because mysql2 callback Query objects expose throwing `then`/`catch` methods. The schema helper no longer re-runs callback queries. Migration lock acquisition is compare-and-swap and release requires the owning lock id, so a second process cannot overwrite or clear another migration's active lock. The migration logs bounded progress, and CLI processes close database connections before exit.

Files: backend/services/mysql-query.js, backend/services/catalog-write-freeze.service.js, backend/scripts/product-categories-b8-schema.js, backend/scripts/product-categories-production-migrate.js, backend/scripts/catalog-write-freeze.js, backend/test/mysql-query-compat.test.js, backend/test/catalog-write-freeze.test.js, CHANGELOG.md.

## [Corrected locally] STEP 41-D5A catalog confidentiality and write-freeze corrections

20 December 2026. Local correction on `release/delhivery-packaging-admin-b46` from CI-green `be44996`. No production DB writes, production migration, deployment, restart, or PR merge. STEP 38-G2/G3 finance work remains local/uncommitted.

Public brand, category, collection, tag, homepage, bundle, and wishlist responses now apply the same recursive purchase-cost stripping already used on live security baseline `fc6792b`. Authorized admin product reads still return variant purchase cost. Selling price, MRP, stock, GST, checkout, and payment calculations are unchanged.

A durable catalog-write freeze is stored in `store_settings` so it survives PM2 restarts and code rollback. Catalog mutations return HTTP 503 while frozen. Public reads, admin reads, checkout, payment callbacks, order processing, and Delhivery operations remain available except during the short migration lock, which pauses checkout and stock-changing order writes because `CREATE TABLE product_categories` takes metadata locks on `products` and `categories`. The production migration now verifies the durable freeze and drain state. Failed migration or deployment does not unfreeze writes.

Files: backend/controllers/brand.controller.js, backend/controllers/bundle.controller.js, backend/controllers/category.fallback.controller.js, backend/controllers/customer.controller.js, backend/controllers/homepage-bestsellers.controller.js, backend/controllers/merchandising.controller.js, backend/controllers/admin-modules.controller.js, backend/controllers/removal-requests.controller.js, backend/services/catalog-write-freeze.service.js, backend/scripts/catalog-write-freeze.js, backend/scripts/product-categories-production-migrate.js, backend/app.js, backend/server.js, backend/test/public-catalog-cost.test.js, backend/test/catalog-write-freeze.test.js, docs/step41-d5a-catalog-release.md, CHANGELOG.md.

## [Corrected locally] STEP 41-D1 catalog safety correction

20 December 2026. Local correction on `release/delhivery-packaging-admin-b46` from CI-green `2a64a9c`. No production DB writes, production migration, deployment, or PR merge. STEP 38-G2/G3 finance work remains local/uncommitted.

Product delete now removes `product_categories` memberships and the product in one transaction, rolls membership deletion back when orders or another dependency block the delete, and no longer reports every foreign-key failure as an order constraint. Databases without `product_categories` still delete the product. Foreign-key checks stay enabled and no broad cascade was added.

Product import now validates category IDs and writes additional-category memberships in the same transaction as the product create or update. A membership failure rolls that product back. Explicit additional categories are rejected with a migration-required error when `product_categories` is absent. Single-category editing remains available.

Public `getAllByCategory` listings return no products for inactive categories. Admin listings can still read those scopes. Paginated public category filters already ignored inactive categories.

The authenticated STEP 41 admin integration test now starts an isolated API when needed, uses synthetic admins and normal login, and no longer skips in CI. A guarded production migration script and read-only identity procedure are prepared and were not executed.

D1 catalog tests now initialize the isolated schema instead of creating incomplete stub tables, and the authenticated admin test always closes its database connection and isolated API. Atomic-save fixtures backfill product columns required by empty CI schema initialization.

Files: backend/models/product.model.js, backend/services/category-membership.service.js, backend/services/product-import-catalog.service.js, backend/controllers/admin-modules.controller.js, backend/scripts/product-categories-production-migrate.js, docs/step41-d1-catalog-safety-release.md, backend/test/d1-catalog-fixture.js, backend/test/product-delete-membership.test.js, backend/test/product-import-membership.test.js, backend/test/public-inactive-category.test.js, backend/test/missing-membership-table.test.js, backend/test/step41b8e-admin-integration.test.js, backend/test/catalog-pagination.test.js, backend/test/product-save-atomic.test.js, backend/test/product-save-atomic-setup.test.js, CHANGELOG.md.

Tests: focused catalog regressions 25/25; isolated MariaDB committed-set backend suite 1137 tests, 1132 passed, 0 failed, 5 skipped on populated `gc_ci` and empty `gc_d1_empty_itest`; Product.delete 3/3 plus absent-table delete on isolated `gc_d1_absent_itest`; import create/update rollback 2/2; inactive public listing 1/1; missing-table additional-category rejection 3/3; authenticated admin integration 1/1 and executed rather than skipped. Frontend and admin suites were not rerun. GitHub CI is required on the correction commit. Deployment status: not deployed.

## [Corrected locally] STEP 41-C1 backend GitHub CI hang correction

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No production DB writes, production migration, or deployment. STEP 41-A through 41-C and pending finance G2/G3 preserved.

GitHub backend CI timed out because `product-save-atomic.test.js` opened a MySQL connection and then failed on the empty CI `gc_ci` database before the test `finally` block could close it. The leaked connection kept `node --test` alive, so the suite never printed a TAP summary. Local B8F passed because isolated `gc_ci` already had catalog tables. The atomic-save test now creates the minimum isolated fixture schema, seeds two active categories when needed, and closes the connection if setup fails. A focused regression asserts that the atomic-save file exits cleanly.

The first CI correction stopped the hang, but the stub `product_variants` table omitted `weight`, so schema initialization failed, and the spawn regression reused the parent fixture prefix, which raced the atomic-save tests. The fixture now includes the variant columns required by schema initialization, backfills those columns on an existing stub table, serializes atomic-save setup with `GET_LOCK`, and uses a distinct spawn prefix.

Files: backend/test/product-save-atomic.test.js, backend/test/product-save-atomic-setup.test.js, CHANGELOG.md.

Tests: empty isolated `gc_c1_hang_itest` with schema initialization: focused atomic/setup/schema-init 9/9, exit 0; full backend suite 1140 tests, 1134 passed, 0 failed, 6 skipped, exit 0. Frontend and admin suites were not rerun. GitHub CI is required on the correction commit. Deployment status: not deployed.

## [Corrected locally] STEP 41-C0 final CI corrections before commit

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, production migration, or deployment. STEP 41-A through 41-B8F and pending finance G2/G3 preserved.

Storefront CI blockers are corrected without changing catalog, checkout, or announcement styling. `shouldIncludeProductsMeta` no longer uses a redundant Boolean conversion. ConnectedHome no longer loads an unused product list; homepage sections still supply bestsellers and writing, desk, and art products. CollectionDetail visible-product memo dependencies match the client-side filters. WritingEssentials URL sync includes `landingCategoryIds` so scoped brand and category-group landings keep the intended selected category. The announcement-bar test now asserts `--gc-ribbon: #FF6600` and white ribbon text. The pre-existing Profile `refreshReferralWallet` warning is unchanged.

Files: frontend/src/lib/productListShape.js, frontend/src/pages/ConnectedHome.jsx, frontend/src/pages/CollectionDetail.jsx, frontend/src/pages/WritingEssentials.jsx, frontend/test/announcement-bar.test.js, CHANGELOG.md.

Tests: storefront lint 0 errors, 1 pre-existing Profile warning; storefront CI tests 11/11; storefront library tests 24/24; storefront production build passed, including loopback API rejection and the CI reCAPTCHA site key. Isolated MariaDB backend suite remains the B8F result 1138/1133/0/5 and was not rerun. GitHub CI, including the mandatory MySQL 8.0 backend job, was not run. Isolated MySQL 8 on port 3308 was not installed. HEAD `92c42a9` and live `5229158` both expose variant purchase cost, so neither is a safe confidentiality rollback; security-preserving rollback patches are in `outputs/step41c0-purchase-cost-rollback-92c42a9.patch` and `outputs/step41c0-purchase-cost-rollback-5229158.patch`. Deployment status: not deployed.

## [Corrected locally] STEP 41-B8F final consolidated release gate

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, production migration, or deployment. STEP 41-A through 41-B8E and pending finance G2/G3 preserved.

Release verification reused B8E atomic, purchase-cost, brand-dropdown, category-sidebar, and Menu Management evidence. Isolated MariaDB 10.11.14 `gc_ci` on port 3312 ran the backend suite without touching `goldencreation_local`. STEP 41 tests now refuse the catalog database and run on isolated `gc_ci`. Storefront lint ignores generated `dist` and `dist-*` folders. The stale catalog pagination assertion now checks membership SQL and the absent-table `products.category_id` fallback.

Files: backend/test/product-save-atomic.test.js, product-categories-migration.test.js, step41b8e-admin-integration.test.js, catalog-pagination.test.js; frontend/eslint.config.js; CHANGELOG.md.

Tests: isolated MariaDB backend suite 1138 tests, 1133 passed, 0 failed, 5 skipped. Atomic save 4/4, purchase-cost 6/6, public cost 3/3, authenticated isolated admin integration 1/1. Storefront CI tests 10/11; storefront lib tests 24/24; storefront lint 3 pre-existing errors and 3 warnings. Admin lint 0 errors / 27 warnings, admin library tests 94/94, and admin production build remain the B8E results. Authenticated admin UI was not browser-verified. Isolated MySQL 8 on port 3308 is absent. GitHub CI was not run. Verdict: BLOCKED. Deployment status: not deployed.

## [Corrected locally] STEP 41-B8E admin lint configuration and unused homepage import

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, production migration, or deployment. STEP 41-A through 41-B8E navigation work and pending finance G2/G3 preserved.

Admin `npm run lint` now ignores generated `dist` and `dist-*` folders while still checking maintained source and configuration files. The unused `slotsFromConfig` import was removed from Homepage Management; section drafts still load through `emptyHomepageSectionDraft`. Existing build folders were left in place.

Files: saas-panel/eslint.config.js, saas-panel/src/pages/HomepageManagement.jsx, CHANGELOG.md.

Tests: admin `npm run lint` 0 errors, 27 pre-existing warnings, 0 new warnings; admin library tests 94/94; admin production build passed. Navbar, public Parker cost omission, and homepage writing product IDs reconfirmed. Atomic save, purchase-cost, brand dropdown, and category sidebar checks from earlier B8E were not repeated because this correction did not touch those paths. Authenticated admin UI, full isolated backend suite, and GitHub CI remain outstanding. Deployment status: not deployed.

## [Corrected locally] STEP 41-B8E atomic save, purchase cost and brand-only navigation

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, production migration, or deployment. STEP 41-A through 41-B8D and pending finance G2/G3 preserved.

Product create/update now writes product fields, category memberships and variants in one transaction and rolls back on failure. Authorized admins can save Purchase Cost, including 0 and decimals; public catalog APIs still omit cost keys. Customer navbar brand dropdowns reuse the production Shop by Brand layout: logos, A-Z names, scrollable columns and the green View All panel. Alphabet buttons, brand expansion arrows and nested category trees are removed from the storefront dropdown. Category menus open canonical category listings with scoped sidebars. Saved Menu Management configuration is preserved.

Files: backend/services/product-save.service.js, purchase-cost.service.js, variant.service.js, menu-navigation.service.js, product.fallback.controller.js, product.routes.js, product.model.js, admin-modules.controller.js; saas-panel AddProduct.jsx, AddEditProduct.jsx, ProductVariantEditor.jsx; frontend Navbar.jsx, BrandShopMegaMenu.jsx, brandCatalog.js, catalogListingContext.js, WritingEssentials.jsx, api.js; related tests; CHANGELOG.md.

Tests: purchase-cost 6/6; atomic save and authenticated admin integration previously passed in this B8E step; focused menu/navigation tests 16/16 backend and 17/17 storefront; storefront and admin production builds passed. Browser: Branded Pen and Shop by Brand dropdowns, Parker 230 catalog and scoped sidebar, Art & Craft/Office/School category listings, Clear All, genuine search, desktop and mobile. Admin UI remains a manual checklist because no authenticated admin browser session was used. Full isolated backend suite and GitHub CI were not rerun. Deployment status: not deployed.

## [Corrected locally] STEP 41-B8D browser session and release readiness verification

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No new functionality, commit, push, production DB writes, production migration, or deployment. STEP 41-A through 41-B8C and pending finance G2/G3 preserved. Isolated MariaDB 10.11.14 migration compatibility and absent-table fallback reconfirmed. Storefront and admin production builds passed. Parker Branded Pen 203 versus branded-pens 188 confirmed as different scopes. Authenticated Menu, Product, and Homepage admin UI checks remain blocked because the verification browser stayed on login. Verdict: BLOCKED.

## [Corrected locally] STEP 41-B8C universal dynamic menu, brand and category navigation

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, deployment, or schema migration. STEP 41-A through 41-B8A and pending finance G2/G3 preserved. Dropdown display type, data source and brand landing persist in existing `store_settings.menu_navigation_config`. Branded Pen lists eligible scoped brands A–Z and opens each brand’s complete catalog by default. Shop by Brand lists every active brand A–Z with alphabet grouping. The same category can be placed under multiple menus without duplicate category records.

## [Corrected locally] STEP 41-B8A local catalog migration verification

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. Additive `product_categories` migration applied to `goldencreation_local` after a verified local backup. Primary memberships backfilled from existing `products.category_id`. Suggested additional mappings were not applied. No production access, commit, push, or deployment.

## [Corrected locally] STEP 41-B6 public purchase-cost confidentiality

19 December 2026. Local only. Public product and variant APIs omit `cost_price`, `costPrice`, `purchase_price`, and related confidential cost keys. Admin requests keep cost fields when authorized. Checkout continues to charge selling price and variant or product stock.

## [Corrected locally] STEP 41-B8 multiple category mapping and unified category counts

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, deployment, or production migration. STEP 41-A through 41-B7 and pending finance G2/G3 preserved. Suggested additional categories were not applied.

Parent category counts now use shared descendant-inclusive distinct product membership across brand mega menus, category menus, listing sidebar facets, homepage Browse All, and combined filters. `products.category_id` remains the authoritative primary category for checkout, GST, Android, and legacy clients. Additive `product_categories` mapping is prepared and tested on isolated fixture tables only. Admin Add/Edit Product can save primary and additional categories together. Staff review lists 151 pending additional-category candidates without applying them.

## [Corrected locally] STEP 41-B7 fully dynamic brand category mega menu

19 December 2026. Local only on `release/delhivery-packaging-admin-b46`. No commit, push, production DB writes, deployment, or schema migration. STEP 41-A through 41-B6 and pending finance G2/G3 preserved.

Shop by Brand still lists every visible brand. Clicking a brand name opens `/brand/:slug`. Hovering or tapping the brand arrow lazy-loads that brand’s category tree from active product assignments and the existing category hierarchy. Category links use `/brand/:slug?category=:id` and keep brand scope through filters, pagination, and Clear All. Trees are computed live from Manage Brands, Manage Categories, and Product Management; no brand-category table and no automatic product reassignment. Empty brands show “No products available”.

## [Corrected locally] STEP 41-B3 final category mapping and homepage scope closure

18 December 2026. Local only on `92c42a9` (+ local 41-A/B/B2). No commit, push, production DB writes, deployment, or PM2 restart. STEP 38-G2/G3 finance and unrelated dirty work preserved. Existing homepage slot memberships are not silently replaced.

Final browse defaults: Writing → Branded Pen **440** + Pencil **71** + Mechanical Pencil **3** (multi-root union); Desk Supplies → Table Accessories **16**; Art → Art & Craft **429**; Bestsellers Browse All → `/collections/our-bestsellers`. Office Stationery **454** and School Stationery **424** remain navbar/listing reference scopes. Admin Homepage Management supports multi-category mapping with hierarchy, product counts, scoped product lookup (SKU/name/brand), Save & Publish rejection of out-of-scope picks, mismatch warnings, and suggested Replace candidates (owner-approved only). Overlapping category trees dedupe product results. Category mapping + slot membership write inside one DB transaction. No schema migration (`store_settings.homepage_section_browse_categories`).

## [Corrected locally] STEP 41-B2 category-to-product mapping correction

18 December 2026. Local only on `92c42a9` (+ local 41-A/B). No commit, push, production DB writes, deployment, or PM2 restart. STEP 38-G2/G3 finance and unrelated dirty work preserved. Homepage curated product slots and dynamic images untouched (Browse All destinations corrected separately).

Homepage section Browse All no longer uses keyword `q=` searches. Defaults map Writing→Branded Pen **440**, Desk/Office Essentials→Office Stationery **454**, Art→Art & Craft **429**; Bestsellers remains unscoped curated. Mappings persist in `store_settings.homepage_section_browse_categories` (no schema migration) with Admin Homepage Management hierarchical category picker, product counts, and slot scope-mismatch reports (no silent product reassignment). Invalid/inactive category requests return empty listings (not All Products). Category-covered navbar parents prefer category listing URLs over `?q=` / unrelated collections while preserving Branded Pen / Brands / Bundles / Corporate customs.

## [Corrected locally] STEP 41-B dynamic mega menu and context-aware product filters

18 December 2026. Local only on `92c42a9` (+ local 41-A). No commit, push, production DB writes, deployment, or PM2 restart. STEP 38-G2/G3 finance and unrelated dirty work preserved. Homepage images / product assignments / prices / stock untouched.

Category navbar parents with children use the Shop by Brand mega-menu layout (responsive columns + View all) without hardcoding category names/IDs. `/brand/:slug` reuses WritingEssentials with brand landing context, breadcrumb, and server-scoped category facets; category listings expose brand facets from matching products only. Product search returns `facets.categories` / `facets.brands` with accurate counts across the full filtered catalog (not page-local). Clear All restores brand/category landing URLs. 41-A Hidden backfill remains Hidden until admin Show; visibility preview script reports candidates without auto-publish. No schema migration.

## [Corrected locally] STEP 41-A synchronize Manage Categories, menus and navbar

17 December 2026. Local only on `92c42a9`. No commit, push, production DB writes, deployment, or PM2 restart. STEP 38-G2/G3 finance work remains local/uncommitted. Homepage images / product sections untouched.

Manage Categories remains SSOT for category hierarchy. Category create/update syncs category-linked `menus` rows by stable `reference_id` without converting custom/collection/page links (title/URL cover detection skips duplicates). Custom titles and visibility are preserved. Bulk backfill creates Hidden category-linked rows (admin Show to publish); brand-new categories create Visible linked menus. Admin Menu Management loads sync + merged subcategory tree with Category-linked vs Custom badges. Public navbar merges active subcategories under category-linked or title/URL-covered parents and enables desktop/mobile dropdowns for items with children (Brands mega-menu unchanged). No schema migration.

## [Released to branch] STEP 40-A / 40-B dynamic homepage hero and curated bundle images

17 December 2026. Commit/push to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, image uploads, or PM2 restart. Parent baseline `1d21c64`. STEP 38-G2/G3 finance work remains local/uncommitted.

Extends Homepage Management with independent Hero Banner and Curated Bundles image tabs (upload / library / preview / restore default / Save & publish). Persists in existing `store_settings` (`homepage_hero_banner_image`, `homepage_curated_bundles_image`) with Spaces/`media_assets` uploads under `homepage/*` folders — no schema migration. Public `GET /api/homepage/images`; storefront ConnectedHome uses published URLs with `a2.webp` / `curated.webp` defaults. Four product section memberships are not reseeded or overwritten. Frontend + saas-panel production builds verified.

## [Released to branch] STEP 39-M / 39-N / 39-O / 39-O2 homepage sections and admin list state

17 December 2026. Commit/push to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, or PM2 restart. Parent baseline `90ea012`. STEP 38-G2/G3 finance work remains local/uncommitted.

Homepage Management curates four independent five-slot sections via reserved `collections` / `collection_products` (`our-bestsellers`, `homepage-writing-essentials`, `homepage-desk-supplies`, `homepage-art-craft-picks`). Section-local atomic save; cross-section product reuse allowed; production never auto-seeds empty membership (admin first-time publish required for new empty sections). Storefront ConnectedHome renders published IDs only. Admin Product/Brand list state preserved across edit/save/back (39-N/O). Focused tests and frontend/admin builds verified locally.

## [Released to branch] STEP 39-I / 39-J prevent automatic storefront refresh on admin updates

17 December 2026. Commit/push to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, or PM2 restart. Parent baseline `2b77b25`. STEP 38-G2/G3 finance work remains local/uncommitted.

Root cause: no admin→storefront WebSocket/SSE/polling/service-worker/`location.reload()` path exists. The confirmed refresh-like reset was `RouteContainer` remounting the entire route tree whenever `location.search` changed (filters, pagination, variant query), plus `ScrollToTop` firing on search changes — fade-in, scroll jump, remounted page data fetches. SPA HTML also used `Cache-Control: public, max-age=300`, which could serve stale shells to new/manual loads. Fix: pathname-only route transition key + scroll-to-top; SPA HTML `Cache-Control: no-cache`. Catalog/menu APIs stay `no-store`. Checkout continues server-side price/stock validation with inline messages (no full-page reload). Colours, hover, Shop Bundles, Corporate Orders preserved.

Focused tests: `routeTransitionKey` + productListShape + menuBrandDropdown **9/9 pass**. Frontend production build OK. Two-session local verify: Session A (`127.0.0.1:5174` writing-essentials with Parker filter) kept `reloadCount=0`, session marker, scroll, and cart across local product/menu writes; fresh API GETs returned updated published name/title; local product/menu titles restored after verify.

## [Released to branch] STEP 39-E / 39-F bundles and corporate orders white-screen fix

17 December 2026. Commit/push to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, or PM2 restart. Parent baseline `69f6edf`. STEP 38-G2/G3 finance work remains local/uncommitted.

Fixes blank white pages on Shop Bundles and Corporate Orders: `getProducts({ limit })` no longer returns `{ products, pagination }` for bare limit (still returns meta for `withMeta` / `page` / `paginate` / branded-pens). `asProductArray` hardens BundleShopping, CorporateOrders, and product-detail fallbacks. Announcement ribbon text set to `#FFFFFF` on `#FF6600` background. Green palette and hover states preserved. Focused product-shape + menu tests pass; frontend production build OK.

## [Released to branch] STEP 39-A2 / 39-A storefront colours, hover states and menu navigation

17 December 2026. Commit/push of STEP 39-A + 39-A2 to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, or PM2 restart. Parent baseline `a337c27`. STEP 38-G2/G3 finance work remains local/uncommitted.

Storefront palette: surface `#93C57287`, ink/primary `#1B332F`, ribbon `#FF6600`; remaining yellow/gold hover and interactive states remapped (nav/dropdown/mobile, product cards, cart/checkout CTAs, filters/tabs). Shop Bundles canonical `/bundles` (legacy aliases); Corporate Orders `/corporate-orders` + client validation. Admin `staticPages` + storefront URL aliases; dynamic menus remain SSOT. Focused menu/corporate tests pass; frontend production build OK. Finance/Delhivery/Razorpay/checkout logic untouched.

## [Released to branch] STEP 38-C / 38-B / 38-A finance duplicate protection for AWB-less invoice charges

17 December 2026. Commit/push of STEP 38-A/B source to `release/delhivery-packaging-admin-b46` only. No production SQL, migration execution, deployment, PM2 restart, provider calls, COD collection/settlement, or gate activation. Parent baseline `706bb05`.

Enforces duplicate protection for missing-AWB courier invoice charge lines: app stores `''` (never NULL) with `COALESCE` pre-INSERT; additive migration `delhivery-invoice-charge-line-awb-unique-f38a-migration.sql` preflight-aborts on conflicts (`F38A_ABORT_CONFLICTING_CHARGE_LINES_<n>` / ER_NO_SUCH_TABLE) before any UPDATE/ALTER — mysql client must not use `-f`/`--force`. No automatic DELETE/MERGE. F78 not re-run. Validated on isolated MariaDB 10.11.14; focused tests **11/11**. Gates remain OFF. Order 108 / AWB 48351010003194 protected. Production migration awaits separate approval after conflict inventory is empty.

## [Released to branch] STEP 34-B / 34-A production dependency security remediation

17 December 2026. Commit/push of STEP 34-A overrides to `release/delhivery-packaging-admin-b46` only. No production SQL, install, deployment, PM2 restart, provider calls, or gate activation. Website baseline on branch remains STEP 33-A (`f41b187` parent).

Resumes STEP 30-B1 (not restarted). HEAD `npm audit --omit=dev` before: backend **8** (6 moderate, 2 high); saas-panel **7** (5 moderate, 2 high); frontend **0**. Fixes: `exceljs.unzipper` → **0.12.5** (GHSA-2756-j7rr-9464); `archiver-utils.glob` → **14.0.8** (GHSA-c6wh-w8c3-cv3g); backend `semver` → **7.8.6**; saas-panel `semver` → **6.3.2**. ExcelJS stays **4.4.0**. No `npm audit fix --force`, no ExcelJS downgrade, no Node major upgrade. After: backend / frontend / saas-panel → **0** vulnerabilities. Engine check vs production Node **20.20.2**: `glob@14.0.8` (`18 || 20 || >=22`), `semver@7.8.6` (`>=10`), ExcelJS (`>=8.3.0`) — compatible. Validation reused from STEP 34-A: focused Excel/import/packaging **139 pass / 0 fail / 1 skipped**; accounts/weight **14/14**; saas-panel build OK. Full isolated backend regression required in production deployment pipeline against combined website+security release. Files: `backend/package.json`, `backend/package-lock.json`, `saas-panel/package.json`, `saas-panel/package-lock.json`, `CHANGELOG.md`.

## [Released to branch] STEP 33-A / STEP 32 homepage UI, catalog pagination and storefront colour alignment

17 December 2026. Commit/push of STEP 32 (with STEP 31-E3 already on branch) to `release/delhivery-packaging-admin-b46` only. No production SQL execution, schema migration, deployment, provider calls, or gate activation.

Homepage hero: Shop All Products button `#1B332F` / white text; announcement ribbon `#FFA500`; left hero logo white-corner root cause fixed via oval `clip-path` (source JPEG has opaque white corners outside the oval). Shop by Category no longer slices to 10 — all **15** active top-level categories; brands carousel retains all **108** active brands with View All Brands. Tailored for Your Workflow section restyled to `#1B332F` with white titles. Selling price colour token `--gc-price: #1B332F` via `PriceOffer` and storefront price surfaces (MRP strikethrough preserved). All Products reuses server-side pagination (`paginate` / page / limit, max 120) with descendant category filters and `Cache-Control: no-store`; local eligible active products **3890**. Branded Pen pagination preserved (**1244**). Focused tests **11 pass**; backend **1066 / 1057 pass / 0 fail / 9 skipped**; frontend production build OK. Screenshots: `outputs/step32-screenshots/`. Delhivery/checkout/Razorpay/inventory/accounts untouched. STEP 30-B1 and STEP 31 navbar work preserved.

## [Released to branch] STEP 31-E3 / 31-E4 admin-controlled dynamic navbar management

17 December 2026. Commit/push of STEP 31-E3 to `release/delhivery-packaging-admin-b46` only. No production SQL execution, schema migration, deployment, provider calls, or gate activation.

Completes Admin Menu Management as the single navbar control plane: add/edit/mapping, drag + move up/down reorder, show/hide, parent/child, soft-delete + restore, Visible-only preview, persistent `sort_order`. Storefront reads `menus` by DB order only (no hardcoded names/positions/IDs/Branded Pen slot). Shop By Brand dropdown identified by stable `mega_menu` + `/brands` config. `PUT /admin/menus/reorder` transactional with duplicate/unknown/cycle checks; `POST /admin/menus/:id/restore` added. Navbar `Cache-Control: no-store`; empty DB menus stay empty. Production activation SQL rewritten for verified active ID 37 “Branded Pens” (guarded/idempotent; does not restore 33–36 or reset full order) — not executed. Local admin→DB→storefront E2E verified (reorder/rename/hide/show/add/soft-delete/restore) then intended local order restored; order persisted across backend restart. Screenshots: `outputs/step31e3-screenshots/`. Focused menu tests 11 pass; full backend **1064 / 1055 pass / 0 fail / 9 skipped**; frontend + saas-panel production builds OK. Schema migration: not required. Delhivery/checkout/Razorpay/inventory/accounts untouched. STEP 30-B1 overrides remain local/uncommitted.

## [Released to branch] STEP 31-D dynamic navbar and branded pen catalog navigation

17 December 2026. Commit/push of STEP 31-A/B/C to `release/delhivery-packaging-admin-b46` only. No production SQL execution, schema migration, deployment, provider calls, or gate activation.

Website navbar: dropdowns limited to Shop By Brand; other items are direct links. Branded Pen route `/branded-pens` with dynamic category+brand eligibility (excludes pencils/notebooks/refills/cartridges/inks/nibs/markers/highlighters; includes fountain/ballpoint/rollerball/gel/fineliner/calligraphy/pen sets). Server-side branded-pens pagination `{ products, pagination }` with brand/category/price/availability/search/sort; max page size remains 120. Local activation verified on `goldencreation_local` (eligible **1244**, brands **108**). Production activation SQL prepared (identity-guarded, no hardcoded local IDs): `backend/scripts/branded-pen-menu-activation-production.sql` — not executed. Validation reused: backend **1060 / 1051 pass / 0 fail / 9 skipped**; frontend/admin builds OK. Delhivery/checkout/Razorpay/inventory/accounts untouched. STEP 30-B1 dependency overrides remain local/uncommitted.

## [Corrected locally] STEP 31-C dynamic menu activation and Branded Pen corrections

17 December 2026. Local only on `goldencreation_local` until 31-D commit/push. No production SQL, schema migration, or deployment.

Activated local Branded Pen → `custom` `/branded-pens`; hid legacy Brand Pen; reordered visible top nav. Eligibility excludes cartridges/inks/nibs; actual eligible count **1244**. Branded-pens API pagination + filters. Image mismatch report only.

## [Corrected locally] STEP 31-A dynamic menu bar and Branded Pen navigation

17 December 2026. Local only until 31-D commit/push. No production SQL or deployment.

Website navbar dropdowns limited to Shop By Brand. Added `/branded-pens` listing and eligibility service. Dev navbar fallback includes Branded Pen after School Stationery.

## [Corrected locally] STEP 30-B1 targeted production dependency security remediation

17 December 2026. Local only. No commit, push, production install, SQL, deployment, provider calls, or gate activation.

Resolves production `npm audit --omit=dev` findings (8: 6 moderate, 2 high) without downgrading ExcelJS. Targeted npm overrides only: `exceljs.unzipper` → `0.12.5` (GHSA-2756-j7rr-9464), `archiver-utils.glob` → `14.0.8` (GHSA-c6wh-w8c3-cv3g), backend `semver` → `7.8.6` (GHSA-rfgr-cjwv-66j6), saas-panel `semver` → `6.3.2` (Babel major line). ExcelJS remains `4.4.0`. `npm audit fix --force` not used. Frontend unchanged (already clean). After: backend and saas-panel `npm audit` / `--omit=dev` → **0 vulnerabilities**. Focused Excel/packaging tests **45/45**; courier/finance Excel **10 pass / 1 skip**; full backend **1055 / 1046 pass / 0 fail / 9 skipped**; saas-panel production build OK. Delhivery gates unchanged (booking/tracking/label ON; pickup/recon/notifications/finance/cancel/NDR/reverse/accounts/checkout OFF; Order 106 blocked). Files: `backend/package.json`, `backend/package-lock.json`, `saas-panel/package.json`, `saas-panel/package-lock.json`.

## [Released to branch] STEP 29-F81-B checkout shipping integration and pricing alignment

17 December 2026. Commit/push of F81 + F81-A to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, checkout activation, or financial posting.

F81 gate hardening plus F81-A authoritative customer shipping: Standard ₹99 below ₹1000 / ₹0 from ₹1000; Express = Standard + max(0, verified Express − Surface); Porter ₹0; COD handling borne by GC; signed `gcContribution` is accounting residual only (not billing authority or auto-posting). Checkout activation/execution remain OFF with emergency kill-switch. No migration. Validation reused: backend **1055 / 1046 pass / 0 fail / 9 skipped**; focused pricing **69/69**; frontend checkout **3/3**; admin UI **82/82**; frontend/admin builds OK. Dist/reports/outputs excluded.

## [Corrected locally] STEP 29-F81-A checkout pricing alignment release candidate

Local only until F81-B commit/push. Aligns commercial customer shipping to the approved Golden Creation formula; removes ₹99 contribution-cap billing from customer payable.

## [Corrected locally] STEP 29-F81 final checkout shipping integration release candidate

Local only until F81-B commit/push. Gate hardening, kill-switch, legacy preservation while gates closed, customer UI hides internal courier costs.

## [Released to branch] STEP 29-F80-A consolidated cancellation/NDR/RTO/returns release candidate

16 December 2026. Commit/push of F80 + F80-A tracking hardenings to `release/delhivery-packaging-admin-b46` only. No production SQL, deployment, provider calls, refunds, inventory writes, or gate activation.

F80-A validates server-side cancellation/NDR/reverse/returns write gates remain false; expands tracking coverage so RTO Delivered, Delivered to Origin (including DL + origin text), reverse DL never mark customer Delivered while forward Delivered continues; multi-parcel partial delivery blocked; missing/ambiguous shipment type stays fail-safe for origin-delivery text and still allows plain forward DL. No migration required. Full backend suite: **1041 tests, 1032 pass, 0 fail, 9 skipped**. Admin UI suite: **82 pass / 0 fail**. Dist/reports/outputs excluded from commit.

## [Corrected locally] STEP 29-F80 consolidated cancellation, NDR, RTO, reverse and returns

Local only on 16 December 2026 until F80-A commit/push. No production SQL, provider calls, refunds, inventory writes, or gate activation.

Reuses cancellation operations (`delhivery-shipment-lifecycle.js`), NDR/RTO/reverse helpers (`delhivery-returns.js`), returns tables, and tracking scheduler. Adds F80 operations module with execution gates default OFF; unbooked vs booked cancellation distinction; NDR/reverse/inspection previews; RTO phases that never count as customer delivery; protected Order 106/108 guards. **Tracking safety fix:** `mapProviderStatusToLifecycleEvent` no longer treats “RTO Delivered” / reverse DL as customer `delivered`; order sync skips reverse/RTO lanes; multi-parcel partial delivery still blocked. No new migration (existing returns/cancellation tables sufficient). Focused tests `delhivery-returns-lifecycle-f80.test.js` + related returns/tracking.

## [Released to branch] STEP 29-F79-A final pickup reconciliation release candidate

16 December 2026. Commit/push of F79 + F79-A hardenings to `release/delhivery-packaging-admin-b46` only. No production SQL, provider call, pickup retry, claim release, deployment, or gate activation.

F79-A: `provider_confirmed_absent` requires portal screen/ticket evidence anchored to the request (reference/AWB/manifest), `authorizedReviewConfirmed`, and rejects empty portal search / generic support / arbitrary refs / attestation-alone. Isolated MariaDB 10.11 (`127.0.0.1:3312`) dual-applied F79 migration with pre-seeded pickup requests/attempts; seed rows, active location claims, and indexes preserved. Live isolated checks cover write-gate denial, stale evidence rejection, unresolved claim retention, exists without picked-up/order mutation, concurrent single-winner, admin authorization, authoritative absence claim release + audit columns. Source gates remain OFF for pickup execution and reconciliation write.

## [Corrected locally] STEP 29-F79 final pickup reconciliation and operational closure

Local only on 16 December 2026 until F79-A commit/push. No production DB write, provider call, pickup retry, claim release, or gate activation.

Completes gated manual pickup reconciliation for uncertain requests (production request id 1 / `PU-1797419946890-1`, Order 108 AWB `48351010003194`). Reuses durable pickup request/attempt tables, `/fm/request/new/` create contract only (no invented lookup API), and shipping-role admin routes. Adds evidence-validated outcomes: provider confirmed exists / confirmed absent / unresolved; portal Delhivery One workflow copy; atomic persist behind `DELHIVERY_PICKUP_RECONCILIATION_WRITE_ENABLED=false`; concurrency via `WHERE request_status='reconciliation_required'`; history preserved; no blind claim release; no shipment picked-up marking; booking/tracking preserved; notifications/finance persist/auto settlement/accounts/checkout shipping remain OFF. Additive migration `delhivery-pickup-reconciliation-f79-migration.sql` prepared locally (not executed on production).

## [Released to branch] STEP 29-F78-A gated courier finance and COD reconciliation

16 December 2026. Commit/push of F78 + F78-A finance safety to `release/delhivery-packaging-admin-b46` only. No production migration, deployment, provider API call, financial posting, or gate activation.

F78-A safety: separate manual finance import persist gate `DELHIVERY_FINANCE_IMPORT_PERSIST_ENABLED=false`; server-owned `DELHIVERY_FINANCE_PROVIDER_FORMAT_VERIFIED=false` (client boolean ignored; controllers never forward `isolatedFake`); persist rejected with `PROVIDER_FORMAT_UNVERIFIED` / `FINANCE_IMPORT_PERSIST_DISABLED`; atomic import TX via `withFinanceImportTransaction`; INR-only currency; previews remain for `requireFinanceAccess`; automatic import and accounts posting remain OFF. Collision: operational ledger stays `delhivery_courier_expenses`; invoice lines use non-colliding `delhivery_invoice_charge_lines` (accounts-migration sketch that reused the ledger name must not overwrite production ledger). Order 106 blocked; Order 108 AWB 48351010003194 protected from estimate/wallet-as-actual; Delivered alone never marks COD collected. Migration SHA256 `72DEEC6BDB2DE84B685F64F740CB31088EC0DBA2C0EECC306FD0DCBBBDDA7446`, 18418 bytes; additive only, no historical backfill. Full backend suite: **1022 tests, 1013 pass, 0 fail, 9 skipped**. Admin UI suite: **80 pass / 0 fail**. Production admin build OK. Dist/reports/outputs excluded from commit.

## [Corrected locally] STEP 29-F78 courier expenses, wallet and COD reconciliation

Local only on 16 December 2026 until F78-A commit/push. No production DB access, provider API calls, accounts posting, or gate activation.

Reuses B111 preview math (`delhivery-accounts.js`), courier expense ledger (`courier-expenses.js`), finance-gated admin routes, and closed posting gates. Implements operational gaps: additive F78 migration (`delhivery-finance-reconciliation-f78-migration.sql`) for wallet/COD/settlement/invoice charge-line columns; wallet import/list/export; COD receivable lifecycle (Delivered ≠ Collected ≠ Settled); settlement/invoice import preview+persist with duplicate protection; finance posting preview with duplicate refs blocked; admin finance UI sections; Order 108 / AWB 48351010003194 protected from estimate/wallet-as-actual backfill. Accounts posting, automatic settlement import, pickup, notifications, and checkout shipping remain OFF. Focused tests: `delhivery-finance-reconciliation-f78.test.js` + accounts/courier-expenses → **17 pass / 0 fail** including isolated MariaDB dual-apply.

## [Released to branch] STEP 29-F77-B commit verified notification migration corrections

16 December 2026. Commit/push of F77-A migration hardenings to `release/delhivery-packaging-admin-b46` only. No production migration, deployment, real customer messages, API access, or gate activation.

Safety before commit: durable workers stamp `NOTIFICATION_DISPATCH_IN_FLIGHT` under the claim before provider I/O; expired in-flight / `provider_accepted_at` / claim-lost-after-accept paths quarantine to `reconciliation_required` only (no automatic duplicate send). Full backend suite: **1013 tests, 1005 pass, 0 fail, 8 skipped**. UI suites reused (no UI file changes). All notification gates remain false.

## [Corrected locally] STEP 29-F77-A isolated MariaDB notification migration verification

Local only on 16 December 2026 until F77-B commit/push. No production access, production migration, real messages, or notification gate activation.

Isolated MariaDB **10.11.14** on `127.0.0.1:3312` (`D:\gc-test-environments\mariadb-10.11.14-step370`, datadir under that tree; separate from local app DB on 3306). Recreated known production outbox schema (`delivery_status VARCHAR(20)`) in dedicated `gc_notif_f77_itest`, applied `delhivery-notification-outbox-f76-migration.sql` twice (both exit 0). Existing seed row preserved; unique `event_reference` still rejects duplicates; claim/failure columns present; concurrent claims single-owner; expired pre-dispatch claims recoverable; no historical backfill.

**Defect found and fixed locally:** `reconciliation_required` (23 chars) did not fit `delivery_status VARCHAR(20)`. Migration now widens to `VARCHAR(40)` via `information_schema` length check. Claim path quarantines expired rows with `provider_accepted_at` set to `reconciliation_required` instead of reclaim/resend; claim-lost mark after provider accept also quarantines. Greenfield lifecycle CREATE aligned to VARCHAR(40). Durable workers stamp `NOTIFICATION_DISPATCH_IN_FLIGHT` under the claim **before** provider I/O so a crash after provider acceptance but before DB acknowledgement cannot auto-resend (expired in-flight → reconciliation-only). Consent + approved SMS template still mandatory; all notification gates remain false.

Focused tests: `delhivery-notification-outbox-migration-f77.test.js` + `delhivery-notification-integration-f76.test.js` (plus in-flight stamp coverage). Production migration still optional until worker activation; prerequisite: apply F76 SQL (incl. status widen) on production outbox before enabling multi-process worker claims.

## [Released to branch] STEP 29-F77 finalize gated notification package and push

16 December 2026. Commit/push of F76 notification integration plus F77 verification fixes to `release/delhivery-packaging-admin-b46` only. No production deployment, real customer messages, production migration, or notification activation.

F77 verification: rewritten outbox migration to MariaDB 10.11 idempotent `information_schema` ADD COLUMN pattern (safe double-apply; preserves rows and unique `event_reference`). Durable multi-process worker claims via `claim_owner` / `claim_expires_at` with expired-claim recovery and claim-guarded mark writes (lost claim → reconciliation_required; no blind resend). Worker refuses production multi-process path without claim columns (`claim_schema_required`). Consent required before email/SMS send; SMS refuses missing DLT template (no `test-template` fallback). Quota exhaustion remains blocked. All notification execution gates stay false. Isolated MariaDB live apply skipped when local 10.11 server is unreachable; static SQL + fake durable-claim tests pass.

## [Corrected locally] STEP 29-F76 customer notification final integration package

Local only on 16 December 2026. Not committed, pushed, or deployed. No real customer notifications, production API/DB access, production migrations, dependency upgrades, commit, push, or deployment.

Completes production-ready automatic customer notification integration on top of B110 outbox + MailerCloud + Nimbus SMS adapters and F72/F73 tracking automation. Adds verified-event enqueue helpers (shipment booked / picked up / in transit / OFD / delivered / NDR / RTO), durable outbox repository list/claim/retry, MailerCloud quota vs auth vs network classification (451 plan limit is non-retryable / blocked), channel-separated source gates (enqueue/worker/email/SMS/WhatsApp) all remaining **OFF**, runtime `DELHIVERY_NOTIFICATION_GATE_CLOSED` kill-switch, historical suppression, admin notification management API/UI (IST times, sanitized failures, authorized retry, no credentials). WhatsApp stays unimplemented: no Nimbus WhatsApp API evidence in repo. Booking/tracking success paths call enqueue helpers but cannot send while gates are closed. Optional additive outbox columns documented in `backend/scripts/delhivery-notification-outbox-f76-migration.sql` (not executed). Preserves all-eligible booking, tracking persist/scheduler/sync, Order 106 block, Order 108 AWB protection, closed pickup/accounts/checkout/cancellation/automatic booking.

## [Released to branch] STEP 29-F73 finalize tracking automation verification and push

16 December 2026. Commit/push of F72 activation plus F73 wiring fixes to `release/delhivery-packaging-admin-b46` only. No production deployment, provider call, production DB write, migration, or dependency upgrade.

F73 verification found two genuine production wiring gaps and fixed them without rewriting modules: (1) scheduler ticks now pass repository `loadDueRows` results as `due` so pre-selected AWB rows are not dropped by a second `booking_status` filter; (2) `runTrackingCycle` returns locked poll `rows` into persist/order-sync so production does not poll without applying results or double-fetch when `fetchImpl` is injected. Durable `delhivery_scheduler_lock` remains inside `runTrackingCycle` and is exercised via production `query` wiring. Due-window `maxAgeMs` aligns with the configured poll interval (default 30 minutes). Official Delhivery track API documents **750 requests / 5 minutes / IP** and **up to 50 waybills per request**; 30-minute polling stays inside that envelope. Kill-switch `DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED` closes scheduler, persist, and order sync; manual live tracking execution remains available as read-only when automation is closed. Delivered order-status updates touch only `orders.order_status` (no inventory, payment, COD collection, accounts, or notifications).

## [Corrected locally] STEP 29-F72 automatic tracking and order status sync activation

Local only on 16 December 2026. Not committed, pushed, or deployed. No production API call, production DB access, SQL write, migration, dependency upgrade, commit, push, or deployment.

Opens source gates `DELHIVERY_TRACKING_PERSIST_ENABLED`, `DELHIVERY_TRACKING_SCHEDULER_ENABLED`, and `DELHIVERY_ORDER_STATUS_SYNC_ENABLED` using existing B109/F55 scheduler, repository, manual live tracking, and lifecycle mapping. Scheduler still requires runtime `DELHIVERY_TRACKING_ENABLED=true` to arm; default poll interval 30 minutes (`DELHIVERY_TRACKING_INTERVAL_MS`, minimum 30s). Immediate kill-switch: `DELHIVERY_TRACKING_AUTOMATION_GATE_CLOSED=true` + worker restart. Durable close: set the three source gates false, commit, push, redeploy. Tracks only booked real AWBs (MOCK excluded). Overlap protected via in-process tick lock + due selection. Persist uses duplicate-key protection and chronological event order; IST display unchanged in admin UI. Status map: Manifested→shipment_booked (no order change); Picked Up→Dispatched; In Transit/Out for Delivery→In Transit; Delivered→Delivered; NDR/RTO/Cancelled→tracking events only (no invented order statuses). No backward transitions; no mock/stale/ambiguous delivered; payment/COD/inventory/accounts untouched; COD not auto-collected. Preserves all-eligible manual booking, Order 106 block, Order 108 AWB protection. Pickup execution remains false; pickup request id 1 stays reconciliation_required. Notifications, accounts posting, checkout shipping, automatic booking, inventory-on-AWB, and cancellation execution remain disabled.

## [Corrected locally] STEP 29-F71-B align B2/B75 fixtures with all-eligible activation

Local only on 16 December 2026. Not committed, pushed, or deployed. No provider call, production DB write, or live booking.

Root cause of 9 deploy failures: F69 opened source `ALL_ELIGIBLE=true`, so legacy B2 fixtures that injected only `singleOrderBookingEnabled` inherited the activated default and advanced past authorization into eligibility/serviceability (`ORDER_ITEMS_MISSING`, `SERVICEABILITY_MOCK_FORBIDDEN`, `SYNTHETIC_ORDER_REJECTED`). Fix: `mockDeps` defaults `allEligibleOrdersBookingEnabled=false`; single-order unauthorized fixtures set trusted gate config explicitly; `liveDeps` opts into all-eligible for injected live paths; `stagingDeps` forces all-eligible/single closed so staging cannot inherit production permission; B75 expects eligible-order workflow while preserving Packaging Master independence and Order 106 block. No production security regression.

## [Released to branch] STEP 29-F70 / F69 all-eligible orders manual booking activation

16 December 2026. Commit/push of F69 activation to `release/delhivery-packaging-admin-b46` only. No production deployment, provider call, production DB write, pickup retry, claim release, or live shipment booking from Cursor.

Opens `DELHIVERY_ALL_ELIGIBLE_ORDERS_BOOKING_ENABLED=true` for routine manual Book Shipment of genuine eligible orders. Keeps `SINGLE_ORDER_BOOKING_ENABLED=false`, `BLOCKED=["106"]`, and independent duplicate/AWB/unresolved-attempt protection (blocks rebooking Order 108 once an AWB or active attempt exists). Adds runtime `DELHIVERY_BOOKING_GATE_CLOSED` kill-switch plus durable source-closure procedure. Pickup execution remains `false`; pickup request id 1 stays `reconciliation_required`. Tracking persist/scheduler, order-status sync, notifications, accounts, inventory-on-AWB, checkout shipping activation, automatic booking, and cancellation stay closed. Customer shipping policy unchanged. Admin UI copy updated for all-eligible path; eligibility and disabled-button reasons retained.

## [Released to branch] STEP 29-F67 finalize pickup diagnostics and closed-gate release

16 December 2026. Commit/push of F66 corrections to `release/delhivery-packaging-admin-b46` only. No production deployment, provider retry, claim release, SQL write, or new booking.

Verifies `error_code` fits `VARCHAR(80)` via `formatPickupAttemptErrorCode` (`DELHIVERY_REQUEST_FAILED:HTTP_<status>`). `sanitizeProviderDetail` strips tokens, Authorization headers, phones, emails, and address-like spans before logs/API fields. Source `DELHIVERY_PICKUP_EXECUTION_ENABLED=false`; runtime `DELHIVERY_PICKUP_GATE_CLOSED` kill-switch retained. Pickup request id 1 and its active claim preserved. Booking/tracking-persist/scheduler/notifications/accounts/checkout/cancellation gates remain closed. AWB “Ready to ship” alone must not infer provider pickup absence — reconcile only with authoritative Delhivery confirmation for the registered facility and requested date.

## [Corrected locally] STEP 29-F66 pickup reconciliation diagnostics and source gate closure

Local only on 16 December 2026 until F67 commit/push. No provider retry, claim release, or production DB write from Cursor.

Production pickup request id 1 ended `reconciliation_required` with attempt error `DELHIVERY_REQUEST_FAILED` after a durable pre-provider claim. Trace: provider transport was invoked; `delhiveryRequest` throws `DELHIVERY_REQUEST_FAILED` on non-2xx (not 401/403); HTTP status and provider body were discarded so the exact Delhivery remark could not be reconstructed from DB alone. JSON `POST /fm/request/new/` matches the documented contract. Fixes: persist `DELHIVERY_REQUEST_FAILED:HTTP_<status>` plus short sanitized `providerDetail` on future attempts; emit sanitized reconciliation log line; always enforce frozen activation scope even while the source gate is closed; set `DELHIVERY_PICKUP_EXECUTION_ENABLED=false`. Existing claim id 1 untouched.

## [Corrected locally] STEP 29-F64-C enable Submit Pickup UI for controlled activation

Local only on 16 December 2026. Not committed, pushed, or deployed. No provider call, production DB write, or pickup submission from Cursor.

Root cause: `DelhiveryManagement.jsx` hard-coded `Submit pickup` as `disabled` with a stale title (“pending separate owner approval”), ignoring `status.pickupExecutionEnabled`. Minimal fix: `evaluateSubmitPickupUi` + `submitDelhiveryPickup` wire the button to effective gate, facility match, date/time (HH:MM→HH:MM:SS), manifest, and one booked real AWB; visible disabled reason in UI; server still enforces authorized scope and duplicate protection.

## [Corrected locally] STEP 29-F63-B align pickup status with controlled activation

Local only on 16 December 2026 until commit/push. No production deployment, provider call, database change, booking, or pickup submission.

Root cause: B107 still expected `Pickup scheduling=implemented_gated` while F61/F62 opened controlled pickup (`DELHIVERY_PICKUP_EXECUTION_ENABLED=true`), so admin status correctly reported `active`. Status calculation now uses `isPickupExecutionEnabled(env)` so the emergency kill-switch returns `implemented_gated` / `pickupExecutionEnabled=false` without weakening other safety assertions. B107 expectations updated for enabled + kill-switch-closed cases.

## [Corrected locally] STEP 29-F61 controlled production pickup activation

Local only on 16 December 2026 until F62 commit/push of this activation package. No production database connection, SQL execution, provider API call, or pickup submission was performed in Cursor during packaging.

Opens `DELHIVERY_PICKUP_EXECUTION_ENABLED=true` with server-owned restriction to manifest `GC-MF-20261216T09250`, shipment `4`, AWB `48351010003194`, order `108`, IST window `2026-12-17` / `12:00:00`, package count `1`. Scope validation runs before provider submission. Durable pre-provider claim uses `reconciliation_required` + `active_location_key` uniqueness so concurrent callers cannot both dispatch; the loser returns `PICKUP_DUPLICATE` with zero provider call. Ambiguous or interrupted responses stay `reconciliation_required` / fail-closed with `retried: false` and never auto-retry (`DELHIVERY_PICKUP_CONTRACT.retry=false`). Confirmed `pickup_id` is written only after acceptance. Pickup never marks the shipment picked up or dispatched. Production `pickupRequest` composes `createProductionBookingRunTransaction` plus `createServerOwnedProductionFetch`. Immediate closure: set `DELHIVERY_PICKUP_GATE_CLOSED=true` and restart workers (no code redeploy). Durable closure: set `DELHIVERY_PICKUP_EXECUTION_ENABLED=false`, commit, push, redeploy. Booking, tracking persist/scheduler/sync, notifications, accounts, checkout, and cancellation gates remain closed. Existing AWB/shipment/manifest/packing/payment/inventory/financial records preserved.

## [Verified locally] STEP 29-F56 final pre-deployment verification

Local only on 16 December 2026. Not committed, pushed, or deployed. No production database connection, SQL execution, provider API call, pickup submission, booking, recovery, or AWB creation was performed in Cursor.

F56 consolidated verification of F55: full Delhivery regression `node --test test/delhivery-*.test.js test/order-shipping-schema.test.js` → **529 pass / 0 fail**; saas-panel `delhiveryAdminUi` → **47 pass**; focused pickup/tracking/policy/cost/accounts → **29 pass**. Backend syntax OK on F55 files. saas-panel and frontend production builds OK. Mid-verification companion fixes: null/empty estimate must not coerce via `Number(null)===0`; B2 unauthorized-order tests inject `singleOrderBookingEnabled: true` so closed SINGLE gate is asserted separately; B2 UPDATE harnesses accept optional `estimated_courier_cost`. Unintended worktree noise (saas-panel/dist churn, dist-* archives, reports/, outputs/) excluded from activation package. Gates remain closed: SINGLE=false, ALL=false, AUTH=108, BLOCKED=[106], pickup/tracking-persist/order-sync/scheduler/notifications/accounts/checkout/cancellation disabled. Shipping policy ₹99 below ₹1,000 / free standard from ₹1,000 preserved. No new DB migration required (`estimated_courier_cost` / `actual_courier_cost` already in shipment schema). Production shipment 4 / AWB 48351010003194 / order 108 / manifest GC-MF-20261216T09250 not touched. Verdict: **CONDITIONAL GO** for closed-gate code packaging after owner commit approval; **NO-GO** for opening booking/pickup/tracking or production deploy without separate activation.

## [Corrected locally] STEP 29-F55 consolidated Delhivery operational completion

Local only on 16 December 2026. Not committed, pushed, or deployed. No production database connection, SQL execution, provider API call, pickup submission, booking, or recovery was performed in Cursor.

Consolidated post-booking operational fixes after successful production Order 108 / shipment 4 / AWB 48351010003194 verification: admin UI horizontal scroll and responsive action toolbars; post-booking preview merge preserves order/customer/payment/address/estimate and selects the booked shipment identity; mock tracking preview separated from Fetch Live Tracking; manifest timestamps shown in IST. Phone/address mapping audited (phone is sent unmasked in the provider CMU payload; official PDFs untouched; phone redacted from transport error text). Successful booking now persists `estimated_courier_cost` separately from `actual_courier_cost` (no automatic financial backfill; wallet 114 is not treated as final billed charge). Production pickup dependency composition added with fake-only one-request + duplicate rejection regression; pickup execution remains disabled and never marks picked up from a request alone. Manual live tracking composition added with fake-only mapping/persist/duplicate/order-sync-gated tests; tracking persist/scheduler/order sync stay closed. Source `SINGLE_ORDER_BOOKING_ENABLED` restored to false; ALL_ELIGIBLE false; Order 106 blocked; checkout/accounts/notifications/cancellation remain disabled. Existing production shipment 4 / AWB / manifest / packing / payment / inventory / financial records preserved.

## [Corrected locally] STEP 29-F42 controlled live booking activation candidate

Local only on 16 December 2026 until commit/push of this activation packaging step. No production database connection, SQL execution, recovery execution, provider API call, deployment, or real booking was performed in Cursor.

Opens `DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED=true` for authorized Order 108 only. Preserves `AUTHORIZED=108`, `ALL_ELIGIBLE=false`, `BLOCKED=["106"]`, and F33–F37 production composition (transaction repository, fresh quote transport, dispatch grant, AWB persistence/reconciliation). Pickup, automatic booking, tracking scheduler, notifications, accounts posting, and checkout activation remain disabled. Fake-only F42 regression confirms recovered historical rows (shipment 3 `failed`/`108-1-abandoned-3`, attempt 1 `failed`, audit `not_sent`, packing 2 intact, keys NULL) do not block a fresh `108-1` reservation. Recovery CLI execute still refuses while the booking gate is open; fake recovery tests use `isolatedTestClosedGates` only. Focused activation + F33 composition tests run in this step.

## [Corrected locally] STEP 29-F37 finalize recovery executor and commit package

Local only on 16 December 2026 until commit/push of this packaging step. No production database connection, SQL execution, recovery execution, provider API call, deployment, or booking was performed in Cursor.

F37 finalizes the restricted recovery CLI: static/injected dry-run stays read-only; separately authorized execute wires `createProductionBookingRunTransaction`, requires owner token, provider-absence verification, exact target confirmation, and closed booking gates; schema/terminal-status/rebooking-clearance checks are explicit; no HTTP route and no startup/deploy auto-recovery or auto-booking. Focused F36+F37 fake-only tests: 15 pass. F33 production booking dependency wiring and closed gates remain included in the same commit package.

## [Corrected locally] STEP 29-F36 guarded pre-dispatch orphan recovery

Local only on 16 December 2026. Not committed, pushed, or deployed. No production SQL, provider API, or booking retry was executed.

Implemented a restricted one-time recovery service for the confirmed Order 108 pre-dispatch orphan (shipment 3 / attempt 1 / ref 108-1) left by `RESERVATION_REPOSITORY_REQUIRED` before dispatch grant. Recovery requires owner Symbol authorization, verified provider absence, closed booking gates, exact identity checks, and a trusted `runTransaction` with row locks. It audits the original booking reference, closes the `in_flight` attempt to `failed`, renames the reference to `108-1-abandoned-3`, sets shipment status to `failed` (releasing `active_parcel_key`), preserves packing shipment 2, and rejects AWB/provider-reference/dispatch-grant/ambiguous/repeat cases with atomic rollback. Operational command `backend/scripts/run-pre-dispatch-orphan-recovery-f36.mjs` is unrouted and hard-blocks real DB execution in this step. Fake-only tests: 10 pass. F33 wiring and closed gates preserved. Payment, inventory, accounts, checkout untouched.

## [Corrected locally] STEP 29-F33 production booking dependency audit

Local only on 16 December 2026. Not committed, pushed, or deployed. No production DB, provider API, or AWB request was made.

Production `postBookShipment` left `runTransaction` undefined after the quote-transport fix, so controlled live booking failed at dispatch claim with `RESERVATION_REPOSITORY_REQUIRED` after reservation. The production dependency composition is now centralized in `buildProductionPostBookShipmentDeps` / `createProductionBookingRunTransaction`: trusted MySQL transaction runner for reserve/claim/finish, server-owned provider transport for fresh quotes and dispatch, fail-closed before reserve when the repository is missing, and reserve clock binding via `nowMs`. `DELHIVERY_SINGLE_ORDER_BOOKING_ENABLED` restored to `false` with companions; `AUTHORIZED=108`, `ALL_ELIGIBLE=false`, `BLOCKED=["106"]` preserved. Fake-only F33 integration exercises the real production deps builder through synthetic AWB persistence, duplicate rejection, provider rejection, and ambiguous response. Files: `backend/controllers/delhivery-admin.controller.js`, `backend/services/delhivery-admin-booking-flow.js`, `backend/services/delhivery-booking-save.js`, `backend/services/delhivery-live-booking-adapter.js`, companion tests, `backend/test/delhivery-production-booking-deps-f33.test.js`. Checkout shipping, payment, inventory, and accounts were not changed.

## [Corrected locally] Legacy checkout and CI sequence guard

Local only on 08 December 2026. Not committed, pushed, or deployed. No production request was sent.

With Delhivery checkout disabled, standard delivery again uses the live release rule: ₹99 below ₹1,000 and no standard delivery charge at ₹1,000 or above. Enabling Delhivery checkout still requires a verified courier quote. The CI sequence database `gc_ci_seq` is accepted only on the CI data directory. Catalog and local isolated databases stay refused. Checkout shipping stays disabled.

## [Verified locally] Isolated MariaDB regression

Local only on 08 December 2026. Not committed, pushed, or deployed. Port 3306 was not used.

MariaDB 10.11.14 on `127.0.0.1:3312` ran the audit, payment-policy, import, sequence, payment-finalizer, schema, and MariaDB migration tests. The full backend suite was 335 tests: 332 passed, 0 failed, 3 skipped. Those three already passed in separate guarded runs. `gc_restore_drill` still has 5,623 products. Checkout shipping stays disabled.

## [Corrected locally] Shipping regression expectations and OTP default

Local only on 08 December 2026. Not committed, pushed, or deployed. No production request was sent.

Shipping tests now expect the ₹1,000 / ₹99 contribution rule. A missing courier quote stays blocked. A pickup preview still returns `pickedUp: false` and does not request pickup. OTP is not returned when `EXPOSE_DEV_OTP` is missing. Checkout shipping stays disabled.

## [Configured locally] Production volumetric divisors

Local only on 08 December 2026. Not committed, pushed, or deployed. No shipment was created.

The Delhivery One dashboard confirmed divisor 5000 for Surface and Express. Those values are stored in the existing production divisor settings. A 40 × 30 × 20 cm parcel at 500 g has a volumetric weight of 4800 g, which is the chargeable weight. Billing slabs are not confirmed. The ₹1,000 threshold and ₹99 contribution cap are unchanged. Checkout shipping stays disabled.

## [Corrected locally] Shipment invoice value

Local only on 08 December 2026. Not committed, pushed, or deployed. No production request was sent.

The Delhivery create payload now sends the stored merchandise `subtotal` as documented `total_amount`. COD stays in `cod_amount`. Shipping is not copied into either field. Missing recipient, invoice, weight, or dimension fields fail before a provider request. Dimensions are still refused while the volumetric divisor is unset. Checkout shipping stays disabled.

## [Corrected locally] Registered pickup and origin PIN

Local only on 08 December 2026. Not committed, pushed, or deployed. No production API request was sent.

`DELHIVERY_PICKUP_LOCATION` is the registered facility name, including its spelling and trailing comma. `DELHIVERY_ORIGIN_PIN` is 122011 and is the only origin used for courier quotes. A caller-supplied origin PIN is ignored. Customer PINs and the NCR allowlist, including 122003, were not replaced. Booking and pickup requests use the configured facility name. A missing origin PIN or pickup name blocks shipment eligibility. Dimensions cannot be quoted while the production volumetric divisors stay unset. Checkout shipping stays disabled. The contribution rule and stored order snapshots were not changed.

## [Corrected locally] Mock label dispatch warning

Local only on 07 December 2026. Development closure. Not committed, pushed, or deployed. Delhivery was not called. The mock label now shows "TEST ONLY — NOT FOR COURIER DISPATCH" as well as "MOCK AWB. This is not a Delhivery label." The corrected PDF was opened and read on screen. Checkout authentication and database settings were not changed. Checkout shipping stays disabled.

## [Verified locally] Dispatch rejection message

Local only on 07 December 2026. Not committed, pushed, or deployed. A mock AWB sent to the dispatch manifest now returns "A mock AWB cannot enter a dispatch manifest." A delivered mock shipment stayed delivered when cancellation was attempted. Temporary rows were removed.

## [Connected locally] Admin shipment controls

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called.

The admin booking button now sends a local mock serviceability result through the existing validator and stores a server-generated MOCK AWB. The test label downloads from the existing PDF endpoint. Cancel, reconciliation review, and expense edit use the existing APIs. Mock AWBs can be saved only on the separate test manifest, which is refused in production. Dispatch manifests still reject mock AWBs. Temporary rows were removed. Checkout OTP was not changed.

## [Applied locally] Same-day parcel expense identity

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called.

Backup `D:\gc-handover-backups\goldencreation_local-pre-parcel-expense-20261207.sql`, 13,686,429 bytes, SHA-256 `b69910624b02364880382b43bceaddab0d9c627053f09c040bb69bb8f3e35503`. The order-level expense unique key was replaced with `charge_identity`. Existing rows, if any, would keep `record:<id>` and no invented AWB. Two same-date parcels persisted at ₹100 and ₹80. The duplicate parcel was rejected. Excel showed actual ₹180, difference ₹30, customer shipping ₹51, and net ₹129. Temporary rows were removed.

## [Fixed locally] Admin compile and parcel expenses

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called.

The admin expense download function header and the missing documents state were restored. The admin production build completed. Two genuine parcel expenses now total separately, while the same parcel identity is counted once. Customer shipping and the order estimate stay once per order. Temporary rows were removed. Checkout shipping stays disabled.

## [Applied locally] Order shipping snapshot

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called.

Nullable shipping snapshot columns were added to `orders` after backup `D:\gc-handover-backups\goldencreation_local-pre-order-snapshot-20261207.sql` (13,626,720 bytes, SHA-256 `5449ec33b75c44e85166a0548d417875477a27c2a97686c572fe2155b09bd882`). Products stayed 5,623. Temporary orders and expenses were deleted. A settings change did not alter the stored contribution. Checkout shipping stays disabled.

## [Applied locally] Shipping contribution settings

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called.

Five shipping contribution columns were added to `payment_settings` after backup `D:\gc-handover-backups\goldencreation_local-pre-shipping-settings-20261207.sql` (13,617,016 bytes, SHA-256 `31dcf7551cdc0e6c78eaf710cc9d4ed930c1799589343e850736db7f289c3b27`). Products stayed 5,623. A temporary ₹50 cap persisted across a backend restart and was restored to ₹99. Standard checkout stays blocked until a server-side courier charge exists. Order snapshot columns were not added.

## [Changed locally] Shipping contribution policy

Local only on 07 December 2026. Not committed, pushed, or deployed. Checkout shipping stays disabled and Delhivery was not called.

The flat ₹99 charge and unconditional free shipping no longer come from `standardDeliveryCharge`. Customer shipping is the courier charge minus a Golden Creation contribution of up to ₹99 from ₹1,000 merchandise. The thresholds live in one settings object. Saving them in the database needs approval. A delivered mock shipment cannot move to RTO.

## [Applied locally] Tracking event storage

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called.

`delhivery-tracking-migration.sql` was applied to `goldencreation_local` after backup `D:\gc-handover-backups\goldencreation_local-pre-tracking-20261207.sql` (13,557,790 bytes, SHA-256 `ff6bb08a760d543e60efdb170e86d36ece6e790a151ec6b8d55f8f19804372d2`). Products stayed 5,623 and orders stayed 0. Mock tracking events were saved, reloaded, and deleted. Checkout shipping stays disabled.

## [Added locally] Mock cancellation and reconciliation

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called. Tracking storage was not created.

Mock cancellation updates only the shipment. Orders stayed Processing. Failed and ambiguous cancellation do not mark the shipment cancelled. Reconciliation review records an attempt and does not retry booking. Mock AWBs are blocked from dispatch manifests. `delhivery_tracking_events` is still absent, so tracking persistence returned 503.

## [Added locally] Mock shipment booking

Local only on 07 December 2026. Not committed, pushed, or deployed. Delhivery was not called and no migration was added.

Admin booking now reserves a shipment and attempt before a mock result is applied. AWB `MOCK-PREPAID`, `MOCK-COD`, and `MOCK-PART` were stored only after a successful mock response, then the temporary rows were deleted. Pickup location `Golden Creation` was set in local `.env` and is not treated as provider-approved. Checkout shipping stays disabled.

## [Applied locally] Internal dispatch manifests

Local only on 07 December 2026. Not committed, pushed, or deployed. Production was not accessed and Delhivery was not called.

The existing manifest migration added `delhivery_manifests`, `delhivery_manifest_entries`, and `delhivery_manifest_events` on `goldencreation_local` after backup `D:\gc-handover-backups\goldencreation_local-pre-manifest-20261207.sql` (13,470,033 bytes, SHA-256 `5012cc4cf4ffec8255ddb309643af837b8749515b98cff8c7b19c2bbe3b7d73c`). Products stayed 5,623. Three temporary mock booked shipments were saved into one internal A4 manifest, downloaded, reprinted, and deleted. Orders, shipments, and manifests are 0 again. Checkout shipping stays disabled.

## [Applied locally] Step 372.3 courier expense table

Local only on 07 December 2026. Not committed, pushed, or deployed. Production was not accessed.

`delhivery_courier_expenses` was created on `goldencreation_local` after a checksummed backup. Products stayed 5,623, variants 193, and orders 0. A temporary verified expense was saved, edited, filtered, exported, and deleted. Included GST was not added again. Customer shipping rules were not changed. Checkout shipping stays disabled.

## [Added locally] Step 372.3 courier expense entry

Local only on 07 December 2026. Not committed, pushed, or deployed. The new expense table was not created on the catalog.

Admin finance users can enter a verified courier expense, filter by state and mode, and export the state report to Excel. Customer shipping remains ₹99 below ₹1,000, ₹0 from ₹1,000, and ₹0 for Porter. Checkout shipping stays disabled. Migration file: `backend/scripts/delhivery-courier-expense-migration.sql`.

## [Applied locally] Step 372.2 local shipment tables

Local only on 07 December 2026. Not committed, pushed, or deployed. Production was not accessed.

`goldencreation_local` on port 3306 was backed up, then `delhivery-shipment-migration.sql` was applied. Products stayed 5,623, variants 193, orders 0, and payment transactions 0. One temporary packing row was saved, edited, reloaded, and deleted. No AWB was created. Checkout shipping stays disabled.

## [Reviewed locally] Step 372.2 packing mode safety

Local only on 07 December 2026. Not committed, pushed, or deployed. The catalog migration was not applied.

`delhivery_shipments.shipping_mode` cannot be left empty. A packing row still stores `surface` only to satisfy that column. Booking, quotes, labels, manifests, and the shipment list ignore `packing_saved` rows. A booking payload now requires an explicit Surface or Express mode. `goldencreation_local` has no Delhivery shipment tables. Applying the migration stays NO-GO until a catalog backup is approved.

## [Added locally] Step 372.2 admin order packing

Local only on 07 December 2026. Not committed, pushed, or deployed. The catalog database was not changed.

Admin order detail can save packed weight in grams and parcel length, width, and height. The values use the existing `delhivery_shipments` columns. The row status is `packing_saved`, with no AWB and no booking attempt. Positive numbers are required. A second save updates the same order row. The existing migration was applied on isolated MySQL port 3308, database `gc_import_359`, and the test rows were removed. Checkout shipping stays disabled. Product measurements were not changed.

## [Verified locally] Step 372.2 Phase 1 measurement columns

Local only on 07 December 2026. Not committed, pushed, or deployed. The catalog was not updated.

`Product Weight (g)`, `Product Length (cm)`, `Product Width (cm)`, and `Product Height (cm)` now map to the existing `weight`, `weight_unit`, and `dimensions` fields. Grams and centimetres are implied by those headers. There is no measurement-remarks column, so that text is not stored. A 20-product test workbook planned updates only. Invalid zero, negative, and text values were rejected. The catalog checksum was unchanged. Reports: `backend/reports/step-372-2-phase1/`.

## [Prepared locally] Step 372.1 Cursor account handover

Local only on 06 December 2026. Not committed, pushed, or deployed. No application behaviour or database was changed.

Handover documents are `docs/CURSOR_PROJECT_HANDOVER.md`, `docs/PROJECT_CURRENT_STATUS.md`, `docs/PROJECT_PENDING_TASKS.md`, and `docs/PROJECT_RESUME_INSTRUCTIONS.md`. The always-apply rule is `.cursor/rules/project-continuity.mdc`. A backup of the working tree, excluding `node_modules`, is `D:\gc-handover-backups\golden-creation-20261206-123045`. HEAD remains `e49a6c356f3472c69a7795b14d28b36d992f6392` on `integration/goldencreation-safe`. The next step is staff measurement of 154 products and 2 variants. Staging Delhivery and MCP startup stay blocked.

## [Prepared locally] Step 370.5.3-A staff measurement handover

Local only on 06 December 2026. Not committed, pushed, or deployed. No measurement was invented and no workbook was imported.

The verified reconciliation workbook is unchanged. A staff copy is on the Desktop as `Golden_Creation_154_Products_Measurements.xlsx`. Blank product-measurement cells are yellow, packed-carton cells are green, and the two Montex variant rows are purple. Identifier and existing-value columns are locked. The Summary sheet counts completed and pending product measurements. Reports: `backend/reports/step-370-5-3/`.

## [Reviewed locally] Step 370.5.3 shipping workbook reconciliation

Local only on 06 December 2026. Not committed, pushed, or deployed. No product row was updated and no workbook was imported.

The 154-row shipping correction workbook still matches the active catalog on MySQL port 3306, database `goldencreation_local`. Counts stayed 5,623 products, 3,890 active, 3,736 complete, and 154 incomplete. None of those 154 had been corrected, and no new active product was incomplete. Two variant overrides remain incomplete. A new workbook was written for staff measurement. Import stays blocked. Reports: `backend/reports/step-370-5-3/`.

## [Recorded] Step 370.4.1.3-C.3 Delhivery MCP hold

Local only on 06 December 2026. Not committed, pushed, or deployed. The MCP server was not started and no application source was changed.

Delhivery One MCP is on hold as an optional future integration. The user configuration, startup guard, verified wheel, and dependency lock remain in place. Cursor Allowlist confirmation and a read-only tool filter are still required before any start. Staging booking stays blocked on the empty staging token. The next safe task is a read-only check of the 154-product shipping workbook. Reports: `backend/reports/step-370-4-1-3-c-3/`.

## [Reviewed locally] Step 370.4.1.3-C.2 Delhivery MCP clearance

Local only on 06 December 2026. Not committed, pushed, or deployed. The MCP server was not started and no package was installed.

`uv` locked `d1-mcp-mint` 1.0.7 and its dependencies, including `certifi` 2026.11.20, `httpx` 0.29.0, `mcp` 1.30.0, and `pydantic` 2.14.4. OSV returned no advisory for those versions. Cursor 3.33.23 still defaults to Auto-review, and that mode was not verified off. No local filter blocks live-account write tools. Startup remains NO-GO. Reports: `backend/reports/step-370-4-1-3-c-2/`.

## [Reviewed locally] Step 370.4.1.3-C Delhivery MCP integrity

Local only on 06 December 2026. Not committed, pushed, or deployed. The MCP server was not started and `GC_D1_MCP_START` was not set.

The saved user MCP file still contains `REPLACE_BEFORE_USE` for all six fields. The pinned wheel and source archive match the expected SHA-256 values. The package proxies the live account gateway and does not define a staging mode or a local tool block list. Cursor Auto-review could not be verified as disabled. Startup is NO-GO. Reports: `backend/reports/step-370-4-1-3-c/`.

## [Prepared locally] Step 370.4.1.3-B Delhivery One MCP configuration

Local only on 06 December 2026. Not committed, pushed, or deployed. The MCP package was not downloaded or started. No credential was entered.

User-level `mcp.json` now points at the installed `uvx` and pins `d1-mcp-mint@1.0.7`, with placeholder values only. A start guard refuses to launch the package until a separate approval flag is set. The file is outside the Git repository and is limited to the current user, Administrators, and SYSTEM. Cursor cannot disable the exception write tool from this file. No project MCP file was created.

## [Reviewed locally] Step 370.4.1.3-A Delhivery One MCP readiness

Local only on 06 December 2026. Not committed, pushed, or deployed. No package was installed and no MCP file was changed. No Delhivery request was sent.

`uv` and `uvx` 0.13.6 are already installed from WinGet. No Delhivery MCP server is configured. PyPI lists `d1-mcp-mint` 1.0.7. The documented server uses the connected Delhivery One account, not the Express staging token, and it includes a write tool for delivery exceptions. A project `.cursor/mcp.json` would not be Git-ignored. Reports: `backend/reports/step-370-4-1-3-a/`.

## [Verified locally] Step 370.7.6 browser gallery and storefront

Local only on 06 December 2026. Not committed, pushed, or deployed. No application source, dependency, or `.env` file was changed.

The admin editor dropped 10 images, then 20, appended them to an existing six-image gallery, kept two copies of the same file, and left a failed mid-batch file out. Later reordered the gallery. Save stored 40 images, alt text `Browser alt 37076`, price 800, and website stock 25.123456. Reopen and reload showed the same gallery. The storefront page decoded the images at 1366 and 390 pixels, and a thumbnail changed the selected image. A separate stock confirmation moved website stock from 25.123456 to 30.123456. Header checks still do not decode compressed image data. Reports: `backend/reports/step-370-7-6/`.

## [Verified locally] Step 370.7.5 product image content checks

Local only on 06 December 2026. Not committed, pushed, or deployed. No dependency or `.env` file was changed.

Product folders on the shared media upload now reject empty files, files over 5 MB, and content that is not a JPEG, PNG, WebP, or GIF with a matching type and extension. Documents in other folders still upload. A signed-in admin dropped one JPEG and then five JPEGs onto the product editor, and a renamed text file was rejected. Ten-image and twenty-image browser batches, reorder, storefront rendering, and the inventory confirmation screenshot were not completed. Each full suite was 320 tests, 316 passed, 0 failed, 4 skipped. Reports: `backend/reports/step-370-7-5/`.

## [Verified locally] Step 370.7.4 loopback gallery storage

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source, dependency, or `.env` file was changed.

A test-only S3 server on `127.0.0.1:5390` checked SigV4 and stored objects outside the application. The isolated admin upload stored JPEG, PNG, WebP, and GIF bytes that matched on read. A bad signature was rejected. A synthetic gallery save kept price 800, stock 25.123456, and the original images. A stock confirmation updated one product from 25.123456 to 30.123456 and rejected the same preview afterward. The media route still accepts non-image bytes. The admin drag-and-drop screen was not driven. Synthetic rows and objects were removed. Reports: `backend/reports/step-370-7-4/`.

## [Reviewed locally] Step 370.7.3 gallery upload test preparation

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source, dependency, storage software, database, or `.env` file was changed.

The admin gallery batch can be tested with an injected upload function. That does not prove stored bytes. The server uploads with the AWS SDK `PutObject` and `public-read`, and no approved loopback S3 service is installed. MinIO and SeaweedFS were not downloaded. Actual drag-and-drop remains NO-GO until the owner approves a storage method. A separate plan records the still-pending successful stock confirmation. Reports: `backend/reports/step-370-7-3/`.

## [Verified locally] Step 370.7.2 synthetic payment lifecycle

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source or `.env` file was changed. No live Razorpay or Delhivery call was made.

An isolated server on MariaDB port 3312 answered Razorpay HTTP inside the test process only. Signature checks stayed on. Prepaid totals of 899, 1500, and 5000, a 1000/4000 partial COD order, and a Porter order with shipping 0 were stored from backend quotes. Invalid signatures, failed payments, changed amounts, duplicate confirmation, and a repeated webhook did not create a second order or deduct stock again. Website stock moved by 1.000000 and one cancellation restored it once. A delivered order stayed blocked. Reports: `backend/reports/step-370-7-2/`.

## [Verified locally] Step 370.7.1 website stock initializer

Local only on 05 December 2026. Not committed, pushed, or deployed. No production schema change was run.

`ensure-admin-modules-schema.js` now adds a missing `products.stock_quantity` as `DECIMAL(20,6) NOT NULL DEFAULT 0`. Warehouse, shop, variant, and order quantities stay integers. A fresh column on MySQL 3308 and MariaDB 3312 stored 0.25, 1.5, 7.9, 10.75, and 25.123456 exactly. 7.900000 minus 2 plus 2 stayed 7.900000. Each full suite was 318 tests, 314 passed, 0 failed, 4 skipped. An existing integer column is not altered by this initializer. Reports: `backend/reports/step-370-7-1/`.

## [Accepted locally] Step 370.6.2 dependency risk acceptance

Local only on 05 December 2026. Not committed, pushed, or deployed. No package or application source was changed.

Option C is recorded for GHSA-c6wh-w8c3-cv3g. ExcelJS stays 4.4.0 and glob stays 7.2.3. The six backend and six admin audit rows are one advisory counted through the dependency chain. The storefront audit has no finding. The advisory is not marked fixed. The review date is 4 January 2027. Production deployment remains NO-GO. Reports: `backend/reports/step-370-6-2/`.

## [Reviewed locally] Step 370.6.1 dependency security audit

Local only on 05 December 2026. Not committed, pushed, or deployed. No package, lockfile, or application source was changed.

`npm audit` found 6 moderate findings in the backend and 6 in the admin panel, all through ExcelJS 4.4.0 and `glob` 7.2.3, advisory GHSA-c6wh-w8c3-cv3g. The storefront audit was clean. There were no critical or high findings. The latest ExcelJS release is still 4.4.0. The npm fix target 0.3.0 is a downgrade and was not applied. Reports: `backend/reports/step-370-6-1/`.

## [Verified locally] Step 370.5.2 shipping-only import validation

Local only on 05 December 2026. Not committed, pushed, or deployed. The populated catalog was not modified and the 154-product workbook was not imported.

The 5,623 count includes one deleted row, product 3839 SKU `G-CRTN-TEST`. The non-deleted count remains 5,622. Shipping corrections now reject zero, negative, text, and unsupported units instead of storing null. Blank cells keep the existing measurement. A matched variant SKU updates only that variant. Synthetic checks passed on isolated MySQL 3308 and MariaDB 3312. Each full suite was 317 tests, 313 passed, 0 failed, 4 skipped. Reports: `backend/reports/step-370-5-2/`.

## [Reviewed locally] Step 370.5.1 shipping data readiness

Local only on 05 December 2026. Not committed, pushed, or deployed. The populated catalog was read only. No application source, database row, or import was changed.

`goldencreation_local` on port 3306 has 5,623 products, 112 brands, and 42 categories. Active products are 3,890. Of those, 3,736 have complete shipping data and 154 do not. Two variant overrides are incomplete. The correction workbook is `backend/reports/step-370-5-1/Golden_Creation_Shipping_Data_Correction.xlsx`. No weights or dimensions were invented. A shipping-only import was not run.

## [Verified locally] Step 370.4.1.2 mode-specific weight and quote mapping

Local only on 05 December 2026. Not committed, pushed, or deployed. No `.env` file or database was changed. No Delhivery request was sent.

Surface and Express now use separate staging and production volumetric divisors. The old single divisor is ignored. A 30 x 20 x 10 cm parcel at 500 g is chargeable at 1500 g with divisor 4000 and 1200 g with divisor 5000. Staging quotes with a positive total and a zero breakdown are non-commercial and cannot set a customer charge or book a shipment. A production total of 129 can still be valid. COD, CCOD, RTO, and DTO stay separate. Missing tax is not stored as zero.

MySQL and MariaDB each ran 313 tests: 309 passed, 0 failed, 4 skipped. Dedicated payment, import, sequence, and replay suites passed. Admin lint had 0 errors and 26 warnings. Storefront lint had 0 errors and 1 warning. Both production builds completed. Reports: `backend/reports/step-370-4-1-2/`.

## [Reviewed] Step 370.4.1.1 Delhivery portal response audit

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source, database, or `.env` file was changed. No Delhivery request was sent.

Owner-provided staging PINs 122003 and 560087 are serviceable for prepaid, COD, and pickup. `repl` was not treated as reverse pickup. Six quotes from 122011 to 560087 at 500 g each returned total 129 with every charge component at 0. Surface used divisor 4000 and zone C2. Express used divisor 5000 and zone C. The application has one divisor per environment, so those modes are not calculated separately. The 129 totals are staging observations and are not customer rates. Reports: `backend/reports/step-370-4-1-1/`. NO-GO for Step 370.4.2.

## [Stopped] Step 370.4.1 Delhivery staging read-only verification

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source or `.env` file was changed.

`DELHIVERY_STAGING_API_TOKEN` is empty. No staging or production request was sent. PIN serviceability and shipping quotes were not run. Pickup location, KYC, bank, wallet, rates, and the volumetric divisor remain unverified. Reports: `backend/reports/step-370-4-1/`. NO-GO for Step 370.4.2.

## [Recorded] RN-06 showroom full cash payment discount

Recorded on 05 December 2026. Not implemented, committed, pushed, or deployed. No application source or database was changed.

Owner-approved rule: only a 100 percent cash payment for an in-person showroom sale qualifies for an additional 3 percent discount. It does not apply to website orders, online advances, full COD, partial COD, Porter, showroom UPI, showroom card, or mixed or partial cash. Status: OWNER APPROVED BUSINESS RULE — IMPLEMENTATION PENDING. Calculation and accounting details need a separate approval. Register and proposal: `backend/reports/rn-06-showroom-cash-discount/`. Delhivery remains the first priority. RN-05, BUSY-BTC, and Warehouse Transfer stay on hold.

## [Verified locally] Step 370.3.3.11.3 full regression

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed.

MySQL 8.0.46 on port 3308 and MariaDB 10.11.14 on port 3312 each ran 311 backend tests: 307 passed, 0 failed, 4 skipped. The skips are the dedicated import, sequence, and payment tests, plus the MariaDB-only replay. Those dedicated runs passed on both engines: payment 1, import 11, sequence 8. The MariaDB replay passed 2. Delhivery SQL was applied twice on both isolated `gc_ci` databases and left 46 unique indexes on each. Admin tests 7 passed, lint 0 errors and 26 warnings, build completed. Storefront tests 13 passed, lint 0 errors and 1 warning, build completed. Signed-in admin orders had no horizontal overflow at six widths. Checkout showed the signed-in customer and the ₹1,500 cart, and payment controls were not opened. Reports: `backend/reports/step-370-3-3-11-3/`.

## [Verified locally] Step 370.3.3.11.2.1 checkout referral schema and HTTP COD

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed.

`ensure-referral-affiliate-schema.js` created `order_referrals` on `gc_ci`. A second run did not change counters. `POST /api/orders` then returned 201 for order 7: COD due 1500.00, sequential number 4, stock 7.900000 to 5.900000. Cancellation returned stock to 7.900000. A second cancel returned 409. Excel preview and confirm stored 0.25, 0.5, 1.5, 2.25, 7.9, and 10.75 exactly. Partial, prepaid, and Porter HTTP orders were not sent because that path calls Razorpay. Browser checkout was not opened. Reports: `backend/reports/step-370-3-3-11-2-1/`.

## [Verified locally] Step 370.3.3.11.2 isolated schema correction

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed.

On `gc_ci` only, `ensure-commerce-media-schema.js` and `ensure-orders-schema.js` added the payment columns, `payment_transactions`, `sequential_order_counters`, and `checkout_attempts`. A second run assigned no sequential numbers. `products.stock_quantity` is now `decimal(20,6)` and kept 0.25, 1.5, 7.9, and 10.75. Warehouse and order quantities stayed integers. `7.9 - 2` stored 5.9.

Authorized order, payment, shipping, and report APIs returned 200. A service-created COD order is number 1 with COD due 1500. A synthetic capture marked a 5000 order Partially Paid, 1000 paid and 4000 due, sequential number 2. A Porter order is Paid with shipping 0 and is blocked from Delhivery booking. Delivered cancellation returned 409.

HTTP checkout still returns 400 because `order_referrals` is missing. Browser payment screens were not captured. Reports: `backend/reports/step-370-3-3-11-2/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped. The pre-change dump remains in the isolated backup folder.

## [Reviewed locally] Step 370.3.3.11.1 schema reconciliation plan

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source or database schema was changed.

`gc_ci` is missing payment columns and `payment_transactions`, `sequential_order_counters`, and `checkout_attempts` because `ensure-commerce-media-schema.js` and `ensure-orders-schema.js` were not run. The populated catalog on port 3306 already has those order columns. Its website stock is `decimal(20,6)`; the repository initializer still declares `INT`. Delhivery tables are present on `gc_ci` and absent on the populated catalog. Port 3308 was not listening. The correction is proposed and not executed. Reports: `backend/reports/step-370-3-3-11-1/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Verified locally] Step 370.3.3.10 checkout and shipping policy

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed.

`payment-policy-migration.sql` was applied on isolated `gc_ci`. Quote snapshot and delivery method columns are present. `payment_status`, `amount_paid`, `cod_due`, and `sequential_order_no` are still missing, and no approved migration adds them. Authorized order, payment, shipping, and report APIs still return 500.

Payment, checkout total, Delhivery policy, and cancellation tests passed: 50 tests. Merchandise below ₹1,000 is online only with ₹99 shipping. ₹1,000 to ₹3,000 can be full COD on an approved PIN. Above ₹3,000 the advance is 20%. An outside PIN stays online only. Porter does not add a Delhivery charge. Express preview charges were ₹118.50 and ₹19.50, and a lower Express cost did not become a negative surcharge. A delivered cancellation plan returns 409. Delhivery checkout stayed disabled. No payment or provider call was made.

Reports: `backend/reports/step-370-3-3-10/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Verified locally] Step 370.3.3.9 admin security and Delhivery access

Local only on 05 December 2026. Not committed, pushed, or deployed.

On isolated `gc_ci`, missing, invalid, and expired admin tokens were rejected. A customer token and a disabled administrator were rejected. Staff without a module received 403. Shipping staff could open Delhivery previews while the integration stayed disabled. A caller-supplied provider URL was rejected. Status responses did not include the API token. A bad Razorpay webhook signature returned 400. Super admin reconciliation is still the only role allowed to reconcile captured payments.

An invalid PIN had returned an HTML stack trace. `serviceability` now returns HTTP 400 JSON. `delhivery-admin.test.js` passed. The signed-in product staff menu hid Delhivery and a direct `/delhivery` URL returned to products. Shipping staff opened the Delhivery page. Logout returned to the login page.

Files: `backend/controllers/delhivery-admin.controller.js`, `backend/test/delhivery-admin.test.js`. Reports: `backend/reports/step-370-3-3-9/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Verified locally] Step 370.3.3.8.1 preview tokens and fractional stock

Local only on 05 December 2026. Not committed, pushed, or deployed.

Signed product previews confirmed a real `CSV-NEW` row. A tampered token, a changed price, another administrator, a shop preview token, and a second confirm were rejected without a further write. Expired tokens are rejected by `readImportPreview`. Barcode serial `BC-CSV-NEW` updated product 21. An unknown serial and a SKU that conflicted with that barcode were rejected. Two products can share a barcode, and the import then reports more than one match.

Browser confirms updated brand to Parker, status to Inactive, price to 65, and stock to 9, each with `1 updated`. A file over 8 MB showed `Spreadsheet is larger than 8 MB.`

Excel values 0.25, 0.5, 1.5, 2.25, and 10.75 were parsed exactly and stored as 0, 1, 2, 2, and 11 because `gc_ci.products.stock_quantity` is `int(11)`. The populated catalog column is `decimal(20,6)`, and 12 products there have a fractional quantity. No column was changed. Error CSV reasons that start with a formula character now get a leading apostrophe.

Files: `saas-panel/src/lib/spreadsheetImport.js`, `backend/test/product-import.test.js`, `backend/test/import-preview-guard.test.js`. Reports: `backend/reports/step-370-3-3-8-1/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Verified locally] Step 370.3.3.8 remaining product import checks

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed. MinIO and SeaweedFS were not installed.

On isolated `gc_ci`, CSV and XLS new products with blank or missing stock were created at stock 0. HTML and corrupt workbooks were rejected. A 5,001-row file hit the 5,000-row limit. Unknown brand, unknown category, and a duplicate SKU were not created. Whitespace stock left `BROWSER-KEEP` at 25. `GAL-KEEP` stayed at price 800, MRP 1000, 20 percent, website 25, warehouse 40, and shop 15 after category, description, and SEO updates. A mixed confirm reported 0 created, 1 updated, 1 skipped, and 1 error, and the error CSV quoted the `=1+1` category text. Export and reimport kept one `CSV-NEW`.

`FRAC-1` sent stock 1.5 and `stock_quantity` int stored 2. Tampered and other-administrator preview calls were rejected for an empty product list before the token was checked. Reports: `backend/reports/step-370-3-3-8/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Reviewed locally] Step 370.3.3.7.3 SeaweedFS storage option

Local only on 05 December 2026. Not committed, pushed, or deployed. No software was downloaded and no application source was changed.

SeaweedFS 4.56 Windows zip is published at `https://github.com/seaweedfs/seaweedfs/releases/download/4.56/windows_amd64.zip` and returned HTTP 200. The publisher supplied MD5 `f66d3e7c0f50ff9104080dc55620dc21` and did not publish a SHA256. The license at that tag is Apache 2.0. Drag-and-drop storage stays an open release blocker. Reports: `backend/reports/step-370-3-3-7-3/`.

## [Stopped locally] Step 370.3.3.7.2 MinIO setup

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed.

The approved download `https://dl.min.io/server/minio/release/windows-amd64/minio.exe` returned HTTP 410. The matching SHA256 URL also returned HTTP 410. The binary was not downloaded, MinIO was not started, and the gallery upload tests were not run. Port 3306 still had 5,622 products, 112 brands, and 42 categories. Reports: `backend/reports/step-370-3-3-7-2/`.

## [Verified locally] Step 370.3.3.7.1 isolated media and offer protection

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed.

No MinIO, Docker, or LocalStack binary is installed, so drag-and-drop files were not stored. Production Spaces was not used. The supported price model is `products.price` plus `specifications.__product_offer`. `GAL-KEEP` stayed at selling price 800, MRP 1000, and 20 percent after an image-only import. Website stock stayed 25, warehouse 40, and shop 15.

Gallery, remote-image, media-storage, product-import, and admin image-batch tests passed. Admin lint reported 0 errors and 26 warnings. Full MySQL and MariaDB suites remain pending for Step 370.3.3.11. Reports: `backend/reports/step-370-3-3-7-1/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Verified locally] Step 370.3.3.7 gallery import and drag-and-drop

Local only on 05 December 2026. Not committed, pushed, or deployed.

Signed-in gallery imports on admin port 5301 created `GAL-5` with 5 images, `GAL-10` with 10, and `GAL-20` with 20. Alt text and titles stayed with the matching images. The separator remains ` | `. An image-only import left `GAL-KEEP` at price 800, website stock 25, warehouse 40, and shop 15, and a blank gallery cell did not delete images. Duplicate URLs did not add rows. A loopback URL and a `.txt` path were rejected after the fix. Reorder of `GAL-10` saved `g03` first and kept alt text `Gallery Ten alt 3`.

Three defects were fixed. A gallery-only import no longer replaces the primary image. A new product now stores its primary image. Remote URL safety runs before the owned-storage shortcut, local imports accept PNG, JPG, WEBP, and GIF, and a reorder save no longer keeps a bare primary string ahead of the image metadata. Drag-and-drop upload of two files did not store them because isolated mode has no Spaces bucket. Reports: `backend/reports/step-370-3-3-7/`.

Targeted tests passed: gallery guards, remote image policy, product import, and admin image batch. Admin production build passed. Full MySQL and MariaDB suites were not repeated and should be repeated before final release clearance. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped.

## [Verified locally] Step 370.3.3.6.1 outstanding inventory and shop browser tests

Local only on 05 December 2026. Not committed, pushed, or deployed. No application source was changed, so the full backend suites were not repeated.

The same isolated admin on port 5301, backend on port 5300, and MariaDB `gc_ci` on port 3312 were used. `PRD-12` matched `BROWSER-KEEP` and website stock moved from 25 to 30. A stale inventory preview was rejected and left the later stock of 40. A second inventory confirmation was not available after the first write, and stock stayed 30. The inventory error file downloaded with row 3 and the negative-stock reason. Website Excel confirmation did not add a stock audit row. Shop stock moved from 15 to 20 with the banner `0 created, 1 updated, 0 skipped`. Non-numeric shop stock was rejected. A stale shop preview left shop stock at 18. A second shop confirmation was not available, and shop stock stayed 20. Website stock stayed 25 and warehouse stock stayed 40. No new shop product was created.

The earlier missing inventory error button was the test sequence: the control is shown only while the current result still has errors. Reports: `backend/reports/step-370-3-3-6-1/`. After shutdown, port 3306 still had 5,622 products, 112 brands, and 42 categories. Port 3312 was stopped. Ports 5193 and 5173 were not changed.

## [Verified locally] Step 370.3.3.6 inventory and shop browser imports

Local only on 05 December 2026. Not committed, pushed, or deployed. Ports 5193 and 5173 were left running.

The signed-in admin on port 5301 used backend port 5300 and MariaDB `gc_ci` on port 3312. Inventory blank stock left website stock at 25. Explicit zero set it to 0. A negative row was rejected. An XLS file without a stock column left stock at 25. Shop blank stock left shop stock at 15. Shop explicit zero set shop stock to 0 and left website stock at 25 and warehouse stock at 40. Unknown and duplicate shop SKUs were written to `shop-failed-rows.csv` and did not change stock.

Stale preview, repeated confirmation, inventory error-file download, and stock audit history were not run. Reports: `backend/reports/step-370-3-3-6/`. Catalog on port 3306 stayed 5,622 products, 112 brands, and 42 categories.

## [Verified locally] Step 370.3.3.5 isolated browser import

Local only on 05 December 2026. Not committed, pushed, or deployed. The admin already on port 5193 was not used.

A new backend listened on `127.0.0.1:5300` with `DB_PORT=3312` and database `gc_ci`. Admin ran on 5301 and the storefront on 5302, both proxied to that backend. MariaDB reported 10.11.14. A synthetic super admin signed in. Unauthenticated `/products` returned to login.

Product import on that admin created two products, updated one, skipped one, and reported one error. Existing `BROWSER-KEEP` stayed at stock 25. New blank stock was stored as 0. Explicit 0 was stored as 0. Text stock was not created. Catalog on port 3306 stayed 5,622 products, 112 brands, and 42 categories.

Inventory, shop, gallery, checkout, and the other viewport widths were not opened. Reports: `backend/reports/step-370-3-3-5/`.

## [Verified locally] Step 370.3.3.4 destructive test isolation

Local only on 05 December 2026. Not committed, pushed, or deployed.

The full suite inherited `GC_PAY_DB_TEST=1` and `payment-finalizer-db.test.js` tried to drop `orders` on `gc_ci`. The foreign key stopped the drop. `orders`, `products`, and `product_reviews` were still present afterward.

Drops now require the matching flag, host `127.0.0.1`, port 3308 or 3312, an approved datadir, and `gc_pay_359`, `gc_import_359`, or `gc_359_seq`. `gc_ci` and `goldencreation_local` are refused. Full suites run in a child process that does not receive those flags.

Clean MySQL and MariaDB suites: 306 tests, 302 passed, 0 failed, 4 skipped. Dedicated payment, import, sequence, audit, payment-policy, and MariaDB replay tests passed. Admin and storefront lint, tests, and builds passed. Catalog on port 3306 stayed 5,622 products, 112 brands, 42 categories.

The admin login page on the already running port 5193 was opened and not used, because that server was not proven to be isolated `gc_ci`. Import, gallery, checkout, and responsive browser checks were not run.

Files: `backend/test/destructive-target.js`, `backend/test/destructive-target.test.js`, `backend/test/payment-finalizer-db.test.js`, `backend/test/import-preview-guard.test.js`, `backend/test/order-number-safety.test.js`, `.cursor/rules/regression-protection.mdc`. Reports: `backend/reports/step-370-3-3-4/`.

## [Fixed locally] Step 370.3.3.3 approved stock policy and import count

Local only on 05 December 2026. Not committed, pushed, or deployed. Owner approved Option A: a new product with blank, whitespace, or missing stock is created at stock 0. An existing product keeps its stock. Explicit 0 is valid. Negative and non-numeric stock are rejected.

The explicit-zero update reported `updated: 0` because the guarded stock write was not included in the result count. A successful guarded stock, price, or shop-stock write is now counted once. MariaDB and MySQL both returned `updated: 1` and stored stock 0.

The MySQL audit and payment-policy tests failed because an empty `DB_PASSWORD` is not passed on Windows, so they loaded the catalog password from `.env` and sent it to port 3308. Those tests no longer load that password when `DB_PORT` is 3308. Both tests passed afterward. `.env` and the MySQL root password were not changed.

The full suites were stopped after a leftover payment-test flag tried to drop tables on `gc_ci`. They have no final pass count. Browser checks were not run. Catalog on port 3306 stayed 5,622 products, 112 brands, 42 categories.

Files: `backend/controllers/admin-modules.controller.js`, `backend/test/admin-audit.test.js`, `backend/test/payment-policy-migration.test.js`, `.cursor/rules/regression-protection.mdc`. Reports: `backend/reports/step-370-3-3-3/`.

## [Verified locally] Step 370.3.3.2 import database verification

Local only on 05 December 2026. Not committed, pushed, or deployed. The catalog on port 3306 stayed at 5,622 products, 112 brands, and 42 categories.

Production revision `5229158c1ca1ca88c508dffdda088ed039009e2b` was fetched read-only. It still inserts `nextStock || 0`, so the blank-stock defect is in that source. The VPS was not accessed.

Isolated MySQL 8 on port 3308 and MariaDB 10.11.14 on port 3312 both kept stock 25 for blank, whitespace, and missing stock cells. Explicit 0 became 0. Negative, non-numeric, duplicate, stale, and tampered rows did not change stock. A new product with a present blank stock cell was not created. A new product with no stock column was created at stock 0. Shop blank stock did not write. Shop explicit 0 changed shop stock only.

MariaDB suite: 299 passed, 0 failed, 4 skipped of 303. MySQL suite: 297 passed, 2 failed, 4 skipped. The two MySQL failures were `root@localhost` access denied in audit and payment-policy migration tests. Dedicated import, sequence, payment, and MariaDB migration replay passed. Admin and storefront lint, tests, and builds passed. Signed-in browser checks were not run.

Reports: `backend/reports/step-370-3-3-2/`.

## [Fixed locally] Step 370.3.3.1 blank stock import

Local only on 05 December 2026. Not committed, pushed, or deployed.

`importAdminProducts` stored a blank stock cell as 0 because `importNumber` used 0 as its fallback and the new-product insert used `nextStock || 0`. Preview and confirmation shared that path. A present blank stock cell on a new product is now an error and is not written. An existing product keeps its stock when the cell is blank, whitespace, or the column is missing. Explicit 0 is still written. Negative and non-numeric stock are rejected.

Files: `backend/services/product-import.js`, `backend/controllers/admin-modules.controller.js`, `backend/test/product-import.test.js`.

Tests: product, shop, and preview-guard tests, 24 passed, 0 failed, 1 skipped. Full backend, MySQL, MariaDB, and browser passes were not run. Reports: `backend/reports/step-370-3-3-1/`.

## [Verified] Step 370.3.3 isolated browser import checks

Local only on 05 December 2026. The signed-in checks used isolated MariaDB `gc_ci` on port 3312. The populated catalog was not written. Delhivery stayed disabled. Nothing was committed, pushed, or deployed.

A staff account without product permission was returned to the dashboard. Product import rejected a duplicate SKU and a stale preview after the product price changed. Explicit zero stock stayed 0. A blank stock row was still saved as stock 0. Mobile checkout did not mention Delhivery. Screenshots are in `backend/reports/step-370-3-3/`.

## [Verified] Step 370.3.2 MariaDB Delhivery migration and regression

Local only on 05 December 2026. Delhivery stayed disabled. No migration SQL or product code was changed. Nothing was committed, pushed, or deployed.

Seven Delhivery migration files were applied twice on isolated MariaDB 10.11.14, port 3312, database `gc_ci`. Both passes matched. 26 Delhivery tables remained. Real two-connection checks rejected duplicate active bookings, AWBs, manifest entries, open pickups, settlement references, notification events, quote keys, and reverse-item quantities. An expired scheduler owner could not release the current lock. A cancelled booking could be replaced.

Three backend suites each passed 300 of 303 tests, with 0 failures and 3 skips. The previously skipped MariaDB migration replay passed. Dedicated import 9, sequence 8, and payment 1 passed. Admin and storefront lint, tests, and production builds passed.

MariaDB was shut down. Port 3312 is closed. MySQL remained on `127.0.0.1:3306`, process 9392. Catalog counts stayed 5,622 products, 112 brands, and 42 categories.

Step 370.3.3 can run the isolated Excel browser checks. Live Delhivery API testing remains NO-GO. Reports are in `backend/reports/step-370-3-2/`.

## [Added] Step 370.3.1 portable MariaDB 10.11 test environment

Owner approval: 05 December 2026. Local only. Nothing was committed, pushed, or deployed. Delhivery stays disabled.

The official ZIP `mariadb-10.11.14-winx64.zip` was downloaded from `https://archive.mariadb.org/mariadb-10.11.14/winx64-packages/`. Its SHA256 matched `838b7d91b871a30c2e42e5ceff9c6859ddd061b57328fb7cb51154af9bd8ddf4`. Size 91,221,022 bytes. The MSI was not used.

A fresh server was initialized at `D:\gc-test-environments\mariadb-10.11.14-step370`. It listened only on `127.0.0.1:3312` as MariaDB 10.11.14 and was not installed as a service. Smoke tests passed, including decimal precision, rollback, duplicate-key rejection, and a denied cross-database query. The server was then shut down. Port 3312 is closed.

Existing MySQL stayed on `127.0.0.1:3306`, process 9392. `goldencreation_local` stayed at 5622 products, 112 brands, and 42 categories. No `.env` file was changed. Passwords are outside the repository.

Step 370.3.2 can use this environment. Live Delhivery API testing remains NO-GO. Reports are in `backend/reports/step-370-3-1/`.

## [Verified] Step 370.3 MariaDB environment check

Local check on 05 December 2026. Delhivery stays disabled. No database was started and no package was upgraded.

The old isolated MariaDB 10.11.14 data directories remain in the local temp folder, but the server binary is gone. No MariaDB service or Docker install was found. Port 3306 was left untouched. Migration replay, the MariaDB suite, concurrency checks, and Excel browser tests were not run.

Recommendation: NO-GO until the owner approves extracting official MariaDB 10.11.14 and running it on `127.0.0.1:3312` with empty test databases. The setup plan is in `backend/reports/step-370-3/mariadb-environment-report.md`.

## [Verified] Step 370.2 remaining blocker clearance

Local verification on 05 December 2026. Delhivery stays disabled. No product row was changed. No dependency was upgraded. Nothing was committed, pushed, or deployed.

Read-only audit of `goldencreation_local`: 5622 products, 3890 active, 1732 inactive, 154 active products not ready for a reliable courier calculation, 1461 issue rows. Reports are in `backend/reports/step-370-2/`.

The six moderate findings come from ExcelJS 4.4.0 through old `glob` (GHSA-c6wh-w8c3-cv3g). No upgrade was applied. The four skipped suite tests are the isolated import, payment, and sequence cases, plus MariaDB. The first three passed in their dedicated runs. MariaDB 10.11 is still not installed.

The brand page showed 3M and Zoook on desktop and mobile. Checkout did not show Delhivery. Excel import clicks were not run against the populated catalog.

Backend suite: 303 tests, 299 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Recommendation remains NO-GO for live API testing.

## [Verified] Step 370.1 regression and Delhivery readiness audit

Local verification on 05 December 2026. Nothing was committed, pushed, deployed, or enabled. No live Delhivery request was made.

`.cursor/rules/project-changelog.mdc` was not in Git history. It was recreated with the approved changelog duties. The regression-protection rule is still present and always applied.

The Step 369 pool timeout came from a connection opened when `backend/config/db.js` was imported. The test runner closed the pool while that connection could still be connecting. The startup connection is now skipped during tests. Three consecutive backend suites then passed: 303 tests, 299 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Admin and storefront lint, tests, and production builds passed. MariaDB 10.11 is not installed and is not marked passed. The isolated catalog has no products, so the weight audit does not represent the live catalog.

Recommendation: NO-GO for controlled live API testing. Reports are in `backend/reports/step-370-1/`.

## [Added] Step 369 approved Delhivery shipping policy foundation

Approved on 05 December 2026. Local only. Nothing was committed, pushed, or deployed. Delhivery and checkout integration stay disabled. No live courier request was made.

Existing checkout still uses `standardDeliveryCharge`: ₹99 below ₹1,000 and ₹0 from ₹1,000. Payment bands, the 20% merchandise advance, NCR PIN checks, Porter, GST, and coupons stay in `payment-policy.js` and `commerce.service.js`. Those files were not changed. Shipping and tax already follow that engine: full COD includes them in the COD balance, and Partial COD includes them in the online amount. An Express surcharge is treated as shipping and does not change the 20% merchandise split. Express stays unavailable when a quote cannot separate COD handling.

The new preview calculates the customer Express charge as the existing standard charge plus the positive difference between verified Express and Surface courier costs. A lower Express cost produces a ₹0 surcharge. A missing quote does not invent a price. Customer checkout is unchanged while `DELHIVERY_CHECKOUT_ENABLED` is false. The flag was added to `.env.example` only.

Samples and screenshots are in `backend/reports/step-369/`. The quote table replayed twice on isolated MySQL 8. A duplicate quote key returned `ER_DUP_ENTRY`. MariaDB 10.11 is not installed. The first full suite hit a pool shutdown timeout. The rerun passed: 303 tests, 299 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Admin lint has 0 errors and 26 existing warnings. Storefront lint has 0 errors and 1 existing warning. Admin image test 7 and storefront tests 13 passed. Both production builds passed.

## [Added] Step 368 Delhivery order lifecycle and notification foundation

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request was made. No email, SMS, or WhatsApp message was sent. Automatic order synchronization stays off.

Existing behaviour remains in place. Checkout still deducts available stock when the order is placed. Admin dispatch in `admin-modules.controller.js` and `expansion.controller.js` is the only later stock deduction, and it records `physical_stock_deducted_at` once. Payment confirmation stays in `payment-finalizer.js`. Cancellation stays in `order-cancellation.js`. Sequential numbers stay in `sequential-order.service.js`. Customer email and SMS stay in `email.service.js` and `sms.service.js`. WhatsApp is still the existing staff link helper. No Nimbus endpoint was added.

The new preview can propose Dispatched, In Transit, or Delivered from a known shipment event. Booking, AWB allocation, labels, manifests, and pickup requests do not deduct stock or mark an order dispatched. One delivered parcel does not complete a multi-parcel order. Unknown, stale, cancelled, and Porter events do not change the order. RTO and reverse pickup do not restore stock, refund a payment, change commission, or change the order number. Partial COD keeps the stored `codDue`.

Notification previews cover the ten requested events and use only `https://track.delhivery.com` links. The outbox table rejects a repeated event reference. The notification worker is disabled.

Samples and screenshots are in `backend/reports/step-368/`. The outbox migration replayed twice on isolated MySQL 8. A duplicate event returned `ER_DUP_ENTRY`. MariaDB 10.11 is not installed. Backend suite on `gc_ci`: 298 tests, 294 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Admin lint has 0 errors and 26 existing warnings. Storefront lint has 0 errors and 1 existing warning. Admin image test 7 and storefront tests 13 passed. Both production builds passed.

## [Added] Step 367 Delhivery COD settlement and courier accounts foundation

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request, bank transfer, wallet recharge, refund, or settlement was made. Existing Sales Register, Purchase Register, Razorpay, and Busy records were not modified.

The scheduler release already requires the current owner. A test now confirms an expired owner cannot release another process's lock. RTO tracking still ends only when the documented `ReturnedDate` is present.

The Express API used here has no documented COD remittance, invoice, or wallet endpoint. Settlement work is a local synthetic import preview, and the sample states that the provider file format is still unverified.

Partial COD uses the stored `codDue`. The Razorpay advance is not added to the courier receivable. Parcel allocations cannot exceed that balance. A provider report is not treated as a verified bank receipt, and orders are not marked paid. GST is stored once. When an RTO total already includes forward shipping, that forward charge is not added again. Wallet recharge stays outside courier expense. Customer shipping charges are unchanged.

Financial preview and CSV export require the existing `reports` permission. Shipping access alone is rejected. Samples and screenshots are in `backend/reports/step-367/`.

Account tables replayed twice on isolated MySQL 8. A duplicate settlement reference returned `ER_DUP_ENTRY`. MariaDB 10.11 is not installed. Backend suite on `gc_ci`: 291 tests, 287 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Admin lint has 0 errors and 26 existing warnings. Storefront lint has 0 errors and 1 existing warning. Admin image test 7 and storefront tests 13 passed. Both production builds passed.

## [Added] Step 366 Delhivery NDR, RTO and reverse pickup foundation

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request was made. No NDR action, RTO request, or reverse shipment was submitted. Stock, refunds, payments, orders, and commissions were not changed.

The tracking review found two defects and both were corrected before the new work. Any `RT` or `RTO` status was treated as a completed return and tracking stopped. A return now stays in transit until the documented `ReturnedDate` is present. An unknown status still cannot mark a shipment delivered or returned. The scheduler lock lived in one process. It now uses `delhivery_scheduler_lock`, so another process cannot run while the lock is unexpired, and an expired lock can be recovered after a crash.

Documented NDR actions are only `DEFER_DLV`, `EDIT_DETAILS`, and `RE-ATTEMPT` on `POST /api/p/update`. The official API does not include an RTO action, so an RTO request is not sent. A timeout requires reconciliation and is not retried. No customer notification is sent.

RTO in transit and RTO delivered to origin are separate. Neither restores stock or issues a refund. Reverse pickup requires admin approval, a delivered non-Porter order, a pickup address, and a quantity that does not exceed the remaining delivered quantity. It does not book a shipment. When a provider RTO total already includes the forward charge, that forward charge is not added again. The customer is not charged.

References: [NDR package action](https://delhivery-express-api-doc.readme.io/reference/asynchronous-ndr-package-action-api) and [reverse pickup](https://help.delhivery.com/docs/reverse-ordersdto).

Return migrations replayed twice on isolated MySQL 8. A second open NDR action returned `ER_DUP_ENTRY`. MariaDB 10.11 is not installed. Backend suite on `gc_ci`: 284 tests, 280 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Admin lint has 0 errors and 26 existing warnings. Admin image test 7 passed. Storefront lint has 0 errors and 1 existing warning. Storefront tests 13 passed. Admin and storefront production builds passed. Samples and screenshots are in `backend/reports/step-366/`.

## [Added] Step 365 Delhivery pickup scheduling and tracking foundation

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request was made. No pickup was created and no order, payment, stock, or commission was changed. Automatic tracking stays disabled and is not started by the server.

The documented pickup request is `POST /fm/request/new/` with `pickup_location`, `pickup_date`, `pickup_time`, and `expected_package_count`. It returns `pickup_id`. Individual AWBs and the internal manifest reference are stored locally and are not sent, because the documented request does not accept them. A timeout or ambiguous response requires reconciliation and is not retried. One open request per pickup location is enforced by a generated unique key. A requested pickup is not a completed pickup.

Tracking is `GET /api/v1/packages/json/?waybill=` for up to 50 AWBs. Documented status types `UD`, `DL`, `RT`, `RTO`, and `PP` are kept separate from the raw provider text. Any other type stays unknown and is not treated as delivered. Duplicate scans are ignored. An older scan does not replace a newer one. Delivered and return statuses are not polled again. The scheduler does not run unless tracking and the integration are both enabled, and it does not run during automated tests unless a test asks for it. Overlapping runs are skipped.

References: [pickup request](https://delhivery-express-api-doc.readme.io/reference/pickup-request-creation-api) and [shipment tracking](https://one.delhivery.com/developer-portal/document/b2c/detail/order-tracking).

Pickup and tracking migrations replayed twice on isolated MySQL 8. A second open pickup for the same location returned `ER_DUP_ENTRY`. MariaDB 10.11 is not installed. New tests passed. Backend suite on `gc_ci`: 280 tests, 276 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Samples and screenshots are in `backend/reports/step-365/`. Admin lint has 0 errors and 26 existing warnings. Admin image test 7 passed. Storefront lint has 0 errors and 1 existing warning. Storefront tests 13 passed. Admin and storefront production builds passed.

## [Added] Step 364 Delhivery labels and internal handover manifests

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request was made. No AWB was allocated and no shipment was marked dispatched. Checkout, payments, stock, and commissions were not changed.

The booking review found one defect and it was fixed before this work: bulk waybill allocation is a GET that creates waybill numbers, so it no longer uses the ordinary read retry. A failed allocation is attempted once.

Official packing-slip documentation is `GET /api/p/packing_slip?wbns=waybill` and returns JSON, not a PDF. The official FAQ says the client renders that JSON. A4 and 4 by 6 inch sizes are documented as print layouts, not as extra API fields, so those sizes are local print choices. The preview does not invent a provider barcode. It is marked TEST ONLY and does not call Delhivery while the integration is disabled. Responses larger than 1 MB are rejected, and the token is not placed in the label URL.

There is no documented provider endpoint for a multi-order handover manifest. Shipment creation remains the existing CMU request. The new manifest is an internal Golden Creation handover document. `delhivery_manifests`, `delhivery_manifest_entries`, and `delhivery_manifest_events` are additive. An active entry is unique per shipment, so the same shipment cannot sit on two active manifests. A cancelled entry releases it. Mixed pickup locations and mixed Surface/Express modes are rejected. Generating a preview does not update the shipment, order, payment, or stock.

Both shipment and manifest migrations replayed twice on isolated MySQL 8. A second active manifest entry returned `ER_DUP_ENTRY`. MariaDB 10.11 is not installed. Label tests passed. Backend suite on `gc_ci`: 276 tests, 272 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Screenshots and samples are in `backend/reports/step-364/`. Admin lint has 0 errors and 26 existing warnings. Admin image test 7 passed. Storefront lint has 0 errors and 1 existing warning. Storefront tests 13 passed. Admin and storefront production builds passed.

## [Fixed] Step 364 booking review stopped before labels

Local only. Nothing was committed, pushed, or deployed. Label and manifest work was not started.

The bulk waybill request is a GET that allocates waybill numbers. It was sent through the ordinary read client, which retries a failed GET. A lost response could therefore allocate another set of waybills. Waybill allocation now sets `retry: false`, so a 503 is attempted once. The booking tests passed, including that check. Duplicate active bookings, unresolved attempts, AWB and booking-reference uniqueness, cancelled rebooking, Partial COD advance, Porter rejection, fresh serviceability, and the read-only preview were already enforced and were not defects.

## [Added] Step 363 Delhivery shipment booking foundation

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request was made. No AWB, shipment, label, manifest, or pickup was created. Checkout, customer shipping fees, Razorpay, COD, Partial COD, NCR policy, Porter, stock, and order status were not changed.

The Shipping Management error `Unknown column 'priority'` comes from `getCommerceShipping` in `backend/controllers/commerce-admin.controller.js`, which selects `shipping_rules.priority`. The column is added by the existing `ensureCommerceMediaSchema` migration. The isolated `gc_ci` database had only the admin-module schema, so the column was absent. This is not an application defect. The approved commerce schema was applied to `gc_ci` only. The same query then runs, and the rules list is empty on that database. Production and `goldencreation_local` were not changed.

Shipment storage is additive: `delhivery_shipments` and `delhivery_booking_attempts`. A generated key allows only one active booking per order parcel. Cancelled rows do not block rebooking, and different parcels on the same order are allowed. The migration was replayed twice on MySQL 8. MariaDB 10.11 is not installed here.

Eligibility reads the stored payment method, stored `cod_due`, and the existing NCR allowlist. It does not recalculate a COD percentage, mark an order paid, or book Porter orders. The booking client builds the documented CMU payload (`POST /api/cmu/create.json`, `format=json`) and bulk waybill read (`GET /waybill/api/bulk/json/`). The documented token query parameter is not sent. A timeout or malformed response becomes reconciliation and is not retried. The admin preview is read-only and booking stays disabled.

Official references: [order creation](https://delhivery-express-api-doc.readme.io/reference/order-creation-api), [bulk waybill](https://delhivery-express-api-doc.readme.io/reference/bulk-waybill), and [Delhivery developer portal shipment creation](https://one.delhivery.com/developer-portal/document/b2c/detail/order-creation).

Booking tests: 7 passed. Backend suite on `gc_ci`: 272 tests, 268 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. Admin lint 0 errors and 26 existing warnings. Admin image test 7 passed. Storefront lint 0 errors and 1 existing warning. Storefront tests 13 passed. Admin and storefront production builds passed. Signed-in screenshots are in `backend/reports/step-363/`. Shipping Management no longer reports the missing `priority` column on `gc_ci`. The preview shows booking disabled, COD amount 0 for the synthetic prepaid order, and unavailable serviceability because the integration is disabled. No request went to `delhivery.com`.

## [Verified] Step 362.1 signed-in Delhivery admin review

Local only. Nothing was committed, pushed, or deployed. No live Delhivery request was made. No AWB, shipment, label, manifest, or pickup was created. Production settings and `.env` were not changed. No migration was added. Customer shipping policy was not changed.

Signed-in Playwright checks used throwaway admins on isolated MySQL `gc_ci`. Passwords were not printed. Desktop widths 1920, 1366, and 1024 and mobile widths 768, 390, and 360 were checked. Delhivery sits after Shipping. Shipping Management and Porter opened. The signed-in page showed integration disabled, token not configured, and credential editing unavailable. An invalid PIN, missing weight, missing dimensions, and a missing volumetric divisor showed warnings. The disabled quote stayed "Not an estimate". COD amount-dependent charges stayed unverified. DTO stayed a Deliver to Origin estimate, not a booked reverse pickup. Audit search, filter, and page 2 worked. CSV kept Product ID, `PRD-{id}`, SKU, and barcode separate, and prefixed formula-like cells that begin with whitespace, a tab, or a carriage return. Future shipment actions stayed pending. No horizontal overflow was measured. No request went to `delhivery.com`.

Two Step 362 defects were fixed. The audit query used `db.promise()`, which this project's database wrapper does not provide, so the page returned 500. It now uses the existing callback query. Malformed dimension JSON is treated as missing dimensions instead of failing the audit. The weight route now rejects a caller-supplied provider URL, matching serviceability and quote.

Permission checks: unauthenticated 401; admin without shipping permission 403 on all five routes; Super Admin, Technical Developer, and shipping admin 200 on status. Direct URL injection returned 400. A separate admin received 429 after the 30-request limit. Status JSON did not contain a token. Mock responses stay distinct from live estimates because the integration is disabled and no provider response is returned.

Screenshots are in `backend/reports/step-362-1/`. Backend suite on `gc_ci`: 265 tests, 261 passed, 0 failed, 4 skipped. Dedicated import run 25 passed, sequence 8 passed, payment 1 passed. MariaDB 10.11 replay remains pending. Admin lint 0 errors and 26 existing warnings. Admin image test 7 passed. Storefront lint 0 errors and 1 existing warning. Storefront tests 13 passed. Admin and storefront production builds passed.

## [Added] Step 362 admin Delhivery tools

Local only. Nothing was committed, pushed, or deployed. Shipping Management and Porter were not replaced. Checkout, customer shipping fees, and product records were not changed. No live Delhivery request was made.

The admin page is `/delhivery`, next to Shipping, and it uses the existing `shipping` permission. Routes are `/admin/delhivery/status`, `/serviceability`, `/weight`, `/quote`, and `/audit`. Privileged admins and shipping-permission admins can use them. Other admins receive 403. Tokens are not returned and cannot be edited in the browser. Disabled integration makes no provider request. DTO is labelled as a Deliver to Origin return estimate, not a booked reverse pickup. COD amount-dependent charges are marked unverified. Future booking, labels, manifests, pickup, tracking, NDR, and settlement stay pending.

The product audit now keeps Product ID, `PRD-{id}`, SKU, and barcode separate. Barcode is no longer used as the serial. CSV cells that start with `=`, `+`, `-`, or `@` are prefixed so a spreadsheet does not treat them as formulas. The regenerated local CSV still has 1,461 issue rows. Those rows overlap: 1,404 missing dimensions, 172 missing weights, 113 missing units, one invalid length, one invalid breadth, and two variant weight rows can share the same product.

Admin lint of the new page passed. The full admin lint still reports the previous hook warnings and no new error. Admin production build passed. Storefront lint passed with the existing Profile warning, storefront tests 13 passed, and the storefront production build passed. Admin image test 7 passed. Backend suite on `gc_ci`: 265 tests, 261 passed, 0 failed, 4 skipped. Dedicated import 9, sequence 8, and payment 1 passed. MariaDB 10.11 replay remains pending. The local admin panel redirected `/delhivery` to the login page. No admin password was used. A screenshot was not saved because the browser window was hidden. Desktop and mobile checks of the signed-in page were not completed.

## [Added] Step 361 Delhivery shipping cost quotes

Local only. Nothing was committed, pushed, or deployed. The quote service is not connected to checkout or `shipping_rules`. No shipment, AWB, label, or pickup was created. No live Delhivery request was made. No product or order row was changed.

The official Invoice Shipping Charge API is `GET /api/kinko/v1/invoice/charges/.json`. Documented parameters are `md` (`E` or `S`), `cgm` in grams, `o_pin`, `d_pin`, and `ss` (`Delivered`, `RTO`, or `DTO`). `pt` is sent as `Pre-paid` or `COD`. There is no documented partial-COD amount parameter, so `cod_due` is kept on the quote and is not sent. `total_amount` is the provider total and already includes tax. GST is not added again. Fuel, LM, peak, and other surcharge fields stay unknown unless that response includes them. Zone and destination state stay separate. A missing state stays unknown. Courier cost is not a customer shipping fee. The difference is reporting only. Failures return no amount, not zero and not ₹129. Chargeable weight is calculated once and is not passed through volumetric calculation again. Parcels are quoted separately.

Pounds and ounces now convert to grams: 1 lb is 453.59237 g and 1 oz is 28.349523125 g. Product forms were not changed.

The read-only audit wrote `backend/reports/shipping-weight-data-audit.csv` from local `goldencreation_local`. It has 1,461 issue rows: 1,404 missing dimensions, 172 missing weights, 113 missing weight units, 1 invalid length, 1 invalid breadth, and 2 variants missing weight. The serial column used is `barcode`. No estimated weights were assigned.

Files: `backend/services/delhivery-shipping-cost.js`, `backend/services/shipping-data-audit.js`, `backend/scripts/audit-shipping-weight-data.js`, `backend/test/delhivery-shipping-cost.test.js`, `backend/services/shipping-weight.js`, `backend/test/shipping-weight.test.js`.

Shipping-cost tests: 6 passed. Weight tests: 5 passed. Existing Delhivery tests remained in the suite. Backend suite on throwaway MySQL 8 `gc_ci`: 263 tests, 259 passed, 0 failed, 4 skipped. Dedicated reruns: locked import 9 passed, sequential allocation 8 passed, synthetic payment 1 passed. MariaDB 10.11 replay remains pending.

## [Added] Step 360 shipping weight calculation

Local only. Nothing was committed, pushed, or deployed. The calculator is not connected to checkout, shipping fees, or shipment booking. No product or order row was changed. No database migration was added. The observed staging divisor 4000 and live calculator divisor 5000 are not stored as defaults.

`products` and `product_variants` already have `weight`, `weight_unit`, and `dimensions`. On local `goldencreation_local`, 5,622 products that are not deleted have 172 null weights, 0 zero weights, 0 negative weights, 113 blank weight units, and 5,509 units of `g`. Dimensions are missing on 1,404 products. Of the rows that have dimensions, 4,210 use `cm`, 8 use `mm`, and 1 length is negative. All 193 variants use `g`; 2 variant weights are null and no variant dimensions are null. Excel import already maps Variant Grams, Variant Weight Unit, and length, width, and height. Add and Edit Product already collect weight and dimensions. Those forms were not changed. The admin weight list also offers `lb` and `oz`, which this calculator rejects until a conversion is approved.

Chargeable weight is the greater of packed actual grams and volumetric grams. Volumetric grams are length × width × height in centimetres, divided by the supplied divisor, then converted from kilograms to grams. Staging and production divisors are separate environment values and both fail closed when blank or invalid. Missing weight is not replaced with 500 g. Packed dimensions must be supplied; product dimensions are not added together. Parcel results are not combined. Quantities must be whole numbers, matching checkout. Billing-slab rounding is not applied.

Files: `backend/services/shipping-weight.js`, `backend/test/shipping-weight.test.js`, `backend/.env.example`.

Weight tests: 5 passed. Existing Delhivery tests: 26 passed. Backend suite on throwaway MySQL 8 `gc_ci`: 257 tests, 253 passed, 0 failed, 4 skipped. Dedicated reruns: locked import on `gc_import_359` 9 passed; sequential allocation on `gc_359_seq` 8 passed; synthetic payment on `gc_pay_359` 1 passed. MariaDB 10.11 replay remains pending because the client is not available.

## [Added] Step 359.2 Delhivery pincode serviceability

Local only. Nothing was committed, pushed, or deployed. The module is not connected to checkout, shipping fees, Porter, shipment status, or booking. No AWB, shipment, pickup, or database migration was added. No live Delhivery request was made.

Official Pincode Serviceability API: `GET /c/api/pin-codes/json/?filter_codes=` on `https://staging-express.delhivery.com` for staging and `https://track.delhivery.com` for production. The official test page says to send one PIN per request. Documented response fields used are `delivery_codes[].postal_code.pin`, `pre_paid`, `cod`, `pickup`, `is_oda`, `district`, `state_code`, and `covid_zone`. `Y` and `N` map to true and false. A missing flag stays unknown. An empty `delivery_codes` list is not serviceable and does not invent flags. `covid_zone` is kept as a temporary restriction. Embargo is read only from an explicit `embargo` field; it is not inferred. `pickup` is stored as pickup. A separate reverse-pickup flag is unknown because the documented payload has no distinct field. Every result sets `authorizesShipment` to false. The cache key includes the environment, expires, and can be bypassed with a fresh check. Failures are not cached and are not treated as serviceable.

Files: `backend/services/delhivery-serviceability.js`, `backend/test/delhivery-serviceability.test.js`. Checkout, payment, shipping, Porter, NCR, import, brand, and menu files were not modified.

Serviceability tests and the 15 credential tests: 26 passed, 0 failed, 0 skipped. Backend suite on throwaway MySQL 8 `gc_ci`: 252 tests, 248 passed, 0 failed, 4 skipped. The four skips are the locked import database, sequence database, payment database, and MariaDB 10.11 client. Dedicated reruns: locked import on `gc_import_359` 9 passed; sequential allocation on `gc_359_seq` 8 passed; synthetic payment on `gc_pay_359` 1 passed. MariaDB 10.11 replay remains pending because the client is not available.

## [Fixed] Step 359.1 Delhivery credential isolation

Local only. Nothing was committed, pushed, or deployed. Pincode serviceability was not added.

`DELHIVERY_API_TOKEN` was a fallback for both staging and production. With the default environment set to staging, a production value in that generic variable was sent to `https://staging-express.delhivery.com` when the staging token was empty. The client now uses `DELHIVERY_STAGING_API_TOKEN` only for staging and `DELHIVERY_PRODUCTION_API_TOKEN` only for production. The generic variable is ignored, and a configuration warning names the variable without printing its value. The same non-empty token in both environment variables is rejected before a request. A missing environment token fails before any network call. `DELHIVERY_ENABLED` remains false by default. Host checks, redirect rejection, timeout, read-only retries, redaction, and production request blocking are unchanged.

Files: `backend/services/delhivery-client.js`, `backend/test/delhivery-client.test.js`, `backend/.env.example`. Checkout, shipping, payment, Porter, import, brand, and menu files were not modified. No `.env` file or production setting was changed.

Delhivery client tests: 15 passed, 0 failed, 0 skipped. Backend suite on throwaway MySQL 8 `gc_ci`: 241 tests, 237 passed, 0 failed, 4 skipped. The four skips are the locked import database, sequence database, payment database, and MariaDB 10.11 client. Dedicated reruns: locked import on `gc_import_359` 9 passed; sequential allocation on `gc_359_seq` 8 passed; synthetic payment on `gc_pay_359` 1 passed. MariaDB 10.11 replay remains pending because the client is not available.

## [Stopped] Step 359 before pincode serviceability

Local verification only. No pincode module was added. Nothing was committed, pushed, or deployed.

`DELHIVERY_API_TOKEN` is a fallback for both staging and production. The default environment is staging. If that generic value holds the production token and `DELHIVERY_STAGING_API_TOKEN` is empty, the production token is sent to `https://staging-express.delhivery.com`. The environment-specific production variable is not used for staging, but the shared fallback is. Pincode serviceability was not started.

Backend suite on throwaway MySQL 8 database `gc_ci`: 237 tests, 233 passed, 0 failed, 4 skipped. Skipped: locked import database, sequence database, payment database, and MariaDB 10.11 client. MariaDB 10.11 was not available. Checkout, shipping, payment, Porter, import, brand, and menu files were not modified.

## [Added] Step 358 Delhivery API foundation

Local only. Nothing was committed, pushed, or deployed. The client is disabled by default and is not connected to checkout, shipping fees, Porter, shipment status, or webhooks. No shipment booking, AWB, pickup, rate, or database migration was added.

Official Delhivery B2C documentation uses `Authorization: Token <token>`, staging origin `https://staging-express.delhivery.com`, and production origin `https://track.delhivery.com`. Staging and production tokens stay separate. Production requests are refused unless `NODE_ENV` is production, and they are refused during automated tests. Only those HTTPS hosts are accepted. Read requests may retry twice. Write requests are not retried. Errors redact the token.

Files: `backend/services/delhivery-client.js`, `backend/test/delhivery-client.test.js`, `backend/.env.example`. Checkout, payment, shipping, import, brand, and menu files were not modified.

New tests: 11 passed, 0 failed, 0 skipped. Backend suite on throwaway MySQL 8 `gc_358`: 237 tests, 230 passed, 2 failed only because that database name is refused by the audit and payment-policy migration guards, 5 skipped. Those two tests were rerun on `gc_358_itest`: 7 passed, 0 failed. The five skips are the locked import database, sequence database, payment database, schema-init database, and MariaDB 10.11 client. MariaDB 10.11 was not available locally for this step.

Prior checkout, shipping, payment, Porter, and import behavior was not changed. No live Delhivery request was made. Production token presence was not checked. Volumetric divisor, embargo handling, and courier rates remain unimplemented.

## [Clarified] Gallery image Excel separator

No code change and no deployment. Gallery URL, alt text, title, caption, description, and SEO filename cells split only on a pipe with spaces on both sides: ` | `. A bare `|` stays inside one value. `Image Alt Text` applies to `Image Src` and is not split. Additional images belong in `Gallery Images` and the matching gallery text columns, in the same order, joined by ` | `.

`docs/gallery-image-import-sample.xlsx` targets existing SKU `GC-IMAGE-TEST-20261202`. It has one primary image and nine gallery images. It does not include price, stock, category, brand, or status columns, so those fields are not part of the import. The separator is documented in `docs/client-delivery/02-api-documentation.md`. Do not confirm this sample against production unless the image update is approved.

## [Accepted] Step 346 live acceptance

No code change and no redeploy. Live release remains `5229158c1ca1ca88c508dffdda088ed039009e2b` at `/opt/goldencreation/releases/20261202T161536Z`. Rollback remains `/opt/goldencreation/releases/20261201T164415Z`.

The pre-deploy backup is `/opt/goldencreation/backups/db/goldencreation_db-pre-5229158-20261202T161441Z.sql`, SHA-256 `75cecb59a2c39cd251c6d7971618c15eab19fab9ea49e6c211d81987040dabdb`. The deployment backup is `/opt/goldencreation/backups/db/goldencreation_db-20261202T161536Z.sql`, SHA-256 `dfc6495ec43c82be00ceb6806ed1a5d5da52a72f691d358b35c71c8eceb15994`. The deployment log is `/opt/goldencreation/logs/deploy-5229158-20261202T161441Z.log`.

The earlier product figures are two different counts. `products` has 5,625 rows: 5,624 are not deleted and 1 is soft-deleted. Of the rows that are not deleted, 3,859 are Active and 1,765 are Inactive. The soft-deleted row is also Inactive.

Public brands returned 106 unique names across 5 pages. The first is 3M and Zoook is present. BATCH and Bell are not in the public list. The homepage shows the same brand range. Desktop shows the category navbar. The mobile header shows the menu button, search, wishlist, and cart. A checkout quote returned a total and created no order or payment. Orders stayed 64 and payments stayed 122. The PM2 error log has two JSON parse lines at 16:17 UTC from the deployment smoke request, and no later application error.

Admin login, Excel sample and preview checks, brand-management pagination, product brand selection, and the authenticated customer cart and order history were not tested. No production admin or customer credential was available.

## [Deployed] Step 345 production deployment

Deployed `5229158c1ca1ca88c508dffdda088ed039009e2b` to `/opt/goldencreation/releases/20261202T161536Z`. The live symlink is that release. PM2 `goldencreation-api` was restarted by the deployment script and is online. The verified rollback target is `/opt/goldencreation/releases/20261201T164415Z`. The database was not restored and no migration was run.

The pre-deploy backup is `/opt/goldencreation/backups/db/goldencreation_db-pre-5229158-20261202T161441Z.sql`. Its SHA-256 is `75cecb59a2c39cd251c6d7971618c15eab19fab9ea49e6c211d81987040dabdb`. It was restored into the empty database `gc_rehearsal_345`, where product, order, payment, brand, stock, counter, BATCH, and Bell counts matched production. That rehearsal database was then dropped. `deploy.sh` wrote a second checksummed backup, `/opt/goldencreation/backups/db/goldencreation_db-20261202T161536Z.sql`, SHA-256 `dfc6495ec43c82be00ceb6806ed1a5d5da52a72f691d358b35c71c8eceb15994`. The deployment log is `/opt/goldencreation/logs/deploy-5229158-20261202T161441Z.log`. Isolated server tests passed before the switch.

After deployment, website, admin, checkout, brands, navbar, and a product page returned success. The public brand list contains 106 brands and does not include BATCH or Bell. Cart and customer order history require authentication and returned no customer data. An empty checkout quote was rejected and did not create an order. An unsigned Razorpay webhook was rejected as an invalid signature. Anonymous Excel preview requests were rejected with “Admin login required” and did not write. Active products remained 5,624, orders 64, payments 122, website stock 174,278.180, warehouse stock 87,664, shop stock 6,947, and the customer order counter 82. BATCH and Bell remain Inactive.

## [Preflight] Step 344 production deployment preparation

Not deployed. Production services were not restarted. Checkout was not interrupted. No production database statement changed data.

Production is `a3c14c44b753a0af71af83f580dc4774c7ee3d8b` at `/opt/goldencreation/releases/20261201T164415Z` on `srv1675756.hstgr.cloud`. PM2 `goldencreation-api` is online, pid 609619, uptime 23 hours 21 minutes, Node 20.20.2. MariaDB is 10.11.16. Disk has 174G free of 199G. Website, admin, API health, and checkout each returned success. `JWT_SECRET` is set and `IMPORT_PREVIEW_SECRET` is not, so preview tokens use the existing JWT secret. Razorpay key, secret, and webhook secret are set. Their values were not recorded.

Counts: 5,624 products, 3,859 active; 112 brands, 106 active, 3 inactive, 3 deleted. BATCH id 7981 and Bell id 1620 are Inactive. Orders 64, maximum id 81. Payments: 14 Paid, 47 Failed, 61 Pending. Order payment status: 5 Paid, 9 Partially Paid, 2 COD Due, 47 Failed, 1 Pending. Website stock 174,278.180, warehouse 87,664, shop 6,947. `order_number_counters.customer_order` next value is 82. `sequential_order_counters.confirmed_order` next value is 16. Paid payment rows joined to an order that is not Paid or Partially Paid: 0. Orders 33 and 42 were not reconciled.

The candidate `5229158c1ca1ca88c508dffdda088ed039009e2b` has no schema migration. `deploy/candidate-5229158.sh` is pinned to that commit, passes `bash -n`, and exits before `deploy.sh` unless `STEP344_EXECUTE=yes`. Its SHA-256 is `652BA10F139C789DAAFDC3FD16D4C30404CAB2CAC9B644F5F1C71CD10D729443`. It was not executed. The documentation commit `e49a6c3` is not the deployment candidate. `deploy/candidate-2c21b2e.sh` was not executed.

`deploy.sh` takes a fresh `mariadb-dump` of `goldencreation_db`, writes a SHA-256 checksum, and checks it before switching the release. Rollback points `current` and PM2 at the previous release, `/opt/goldencreation/releases/20261201T160336Z`, without restoring the database. A restore rehearsal was not run. The newest checksummed dump already on the server is `goldencreation-dev-source-20261201-084856.sql`.

## [Pushed] Step 342 GitHub CI

Pushed to `integration/goldencreation-safe` and not deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

The pushed commit is `5229158c1ca1ca88c508dffdda088ed039009e2b`. GitHub Actions run [46920353347](https://github.com/golden-creation/golden-creation/actions/runs/46920353347) succeeded on that SHA. Node 20 `npm ci` reported 0 vulnerabilities in every job. Backend MySQL 8.0: sequence 8 passed, suite 226 tests, 222 passed, 0 failed, 4 skipped. Backend MariaDB 10.11: sequence 8 passed, suite 226 tests, 222 passed, 0 failed, 4 skipped. The fourth CI skip on both engines is the MariaDB client replay, which CI does not configure. Frontend: 9 passed, lint, and production build. Admin: 7 passed, lint, and production build.

Local isolated MariaDB 10.11.14: suite 226 tests, 223 passed, 0 failed, 3 skipped, and the migration applied twice. Local isolated MySQL 8.0: suite 226 tests, 222 passed, 0 failed, 4 skipped. The locked import guard test passed 9, with 0 skipped, on database `gc_import_342`. Sequential allocation passed 8. The payment finalizer passed 1 on synthetic orders. Node 20.20.2 started nodemon 3.1.14. Frontend, admin, and backend audits, including backend production dependencies, reported 0 vulnerabilities. The superseded deployment wrapper was not executed.

## [Verified locally] Step 341 browser acceptance

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Playwright on isolated MariaDB `gc_ui` opened the admin and exercised Product Management, Inventory, and Shop Stock. Each screen uploaded an Excel file, showed a preview, then rejected that preview after another session changed the product. The page showed the row, SKU, and a request to generate a fresh preview. The newer price or stock stayed in the database. Each failed-row file was `Row,Reason` and contained that message. A new preview then confirmed. Confirming that same preview again, including a file whose price and stock already matched the database, was rejected and did not change the saved values. An invalid token and an expired token both showed "This preview is stale. Generate a fresh preview."

An isolated product at stock 10 was previewed, then an isolated COD order deducted 2 units through the existing stock deduction. Confirming the old preview was rejected. Stock stayed 8, the order stayed Processing with the same id and total, and no second product or order was created. No payment provider was used.

Two defects found by that browser run were fixed. Shop confirmation now keeps the failed rows after reload, so the conflict text and the error download remain on the page. A shop stock write no longer inserts a null reorder level, which strict SQL rejected even when the stock row already existed. A successful import moves `updated_at` forward by one second, so a second confirmation of the same preview is rejected even when it arrives in the same second and does not change price or stock.

Import preview guard tests: 8 passed, 0 failed, 1 skipped. The skip is the locked database test, which runs only when its database flag is set. The full MySQL, MariaDB, frontend, admin, and audit suites were not repeated.

## [Verified locally] Step 340 import preview binding

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

The signed preview now includes the administrator id, the import type (`catalog` or `shop`), and the product revision. A shop token cannot confirm a product import, and another administrator cannot reuse the token. Tokens expire after 30 minutes. A tampered token is rejected. The signing secret is not returned to the browser. Confirmation locks the product row, rolls back when the revision, price, or stock differs, and advances `updated_at` after a successful write so a second confirmation of the same preview is rejected even when price and stock stay the same. Creating the same SKU takes a database lock. Product and shop imports are the only import endpoints.

Isolated MariaDB 10.11.14 backend suite: 226 tests, 223 passed, 0 failed, 3 skipped. The MariaDB migration replay passed. Isolated MySQL 8.0 backend suite: 226 tests, 222 passed, 0 failed, 4 skipped. The extra MySQL skip is the MariaDB client replay. Import guard tests, including the locked price and stock check, passed when run directly. Frontend tests 9 passed. Frontend lint has the existing Profile warning and the production build succeeded. Admin image tests 7 passed. Admin lint has 0 errors and 26 existing warnings. Admin production build succeeded. Frontend, admin, and backend audits, including backend production dependencies, report 0 vulnerabilities.

Playwright browser workflows were not repeated in this step. Production SSH returned `Permission denied (publickey)`. `deploy/candidate-2c21b2e.sh` is marked superseded and was not executed.

## [Fixed locally] Step 339 stale Excel confirmation

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Confirming an old Excel preview no longer overwrites a newer price or stock. Preview signs the database price, website stock, and shop stock on the server. Confirmation locks those rows, compares them with the signed preview, and rejects a stale row with the row number, SKU, and the changed value. The administrator is told to generate a fresh preview. A client cannot submit its own snapshot: a tampered token is rejected. Unrelated fields, including description and an inactive brand, stay as they are. Blank stock is not a watched write. Explicit zero still writes when the preview is current. The first confirmation applies; a repeated confirmation of the old preview is rejected.

Isolated MariaDB 10.11.14: import preview guard 7 passed, including the locked price 10 and stock 5 preview against a newer price 20 and stock 9. Product and shop import tests 16 passed. The Step 338 deployment wrapper was not executed.

## [Preflight] Step 338 production deployment preparation

Not deployed. Production services were not restarted. Checkout was not disabled. No production database statement was run.

The candidate remains `2c21b2e2ec41be6b245f577f71b8d92d4ecfb104`. GitHub CI run 46910766086 passed. The diff against `a3c14c44b753a0af71af83f580dc4774c7ee3d8b` changes application code, lockfiles, admin assets, and docs. It does not change a migration file. No production schema migration is required.

Isolated MariaDB 10.11.14: payment finalizer database test 1 passed. Sequential allocation 8 passed. The order-number migration applied twice and passed. Shop import tests 10 passed, including the stale-SKU rejection. A same-SKU confirm still writes the file price and stock over newer catalog values and does not create a second product. Node 20.20.2 ran `nodemon` 3.1.14 with the `minimatch` 11.0.10 override.

Production SSH to `187.127.169.81` returned `Permission denied (publickey)`. Live release, PM2, disk, checkout, and database counts were not read in this step. `deploy/candidate-2c21b2e.sh` is prepared and exits before deployment unless `STEP338_EXECUTE=yes`.

## [Fixed locally] Step 336 targeted acceptance

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Shop Stock on isolated MariaDB `gc_ui`: the sample workbook downloaded with the nine shop headers. A blank stock row previewed and confirmed with `writes: 0`, and shop `stock_on_hand` stayed 7. Explicit zero confirmed with `writes: 1` and the same row became 0. Unknown SKU `NO-SUCH-SKU` was rejected, the product count stayed 1, and the error file was `Row,Reason` / `Unknown SKU NO-SUCH-SKU`. The Step 335 result was missing because confirm called `load()`, and `load()` cleared the message. Confirm now sets the message after the reload. The browser showed `Import failed` for the blank and unknown files and `Import complete` for zero.

Edit Product saved an unrelated description while inactive brand id 212 stayed. Selecting Brand 210 and saving stored brand id 211. The page was reloaded after each save.

Shop confirm replans the submitted rows. A regression test changes the SKU after preview and checks that the old product is not written. A browser double-click sent one confirm request.

Isolated customer `fixture@goldencreation.test` logged in with the development OTP. Order history showed sequential number 16 and `GC-FIXTURE-1` before and after refresh. `other@goldencreation.test` received an empty order list.

`minimatch` 11.0.10 declares `node` `20 || >=22`, which matches production and CI Node 20. This machine only has Node 22.19.0, so `npm ci` and nodemon were not rerun on Node 20. The override stays.

Shop import tests: 10 passed. The isolated database and temporary dev servers are local only.

## [Fixed locally] Step 335 release-candidate checks

Not pushed or deployed.

Backend `minimatch` was only a development dependency of `nodemon` 3.1.14. `npm audit --omit=dev` was already clean. No patched `minimatch` 10.x exists. The backend override is now `minimatch` 11.0.10, which is outside the advisory range. `nodemon --version` still prints 3.1.14. Backend `npm audit` and `npm audit --omit=dev` both report 0 vulnerabilities. Frontend and admin audits also report 0.

Product import now rejects a negative Busy, Warehouse, Shop, or Stock value before any write. Inventory browser preview of `-3` showed `Busy Stock cannot be negative`, and stock stayed 0. Blank inventory preview followed by reload left stock at 4. Confirming explicit zero set it to 0. A duplicate SKU file was rejected. The inventory brand list contained 212 options, including Brand 210.

Add Product saved `Brand 210 Pen` with brand id 211, which is Brand 210. The existing product kept inactive brand id 212. Shop Stock browser confirmation did not show a result message in the captured page text. Shop import unit tests still pass, including update-only behavior. Edit Product, repeated confirmation, and a stale preview were not completed in the browser.

The updated storefront bundle was opened on port 5183 against the isolated API. Homepage, brands, cart, and checkout returned HTTP 200. Mobile homepage was captured. Back and forward returned to the homepage. No payment or order was created. Customer login and a populated catalog were not available in the empty isolated storefront.

MariaDB 10.11.14 backend suite: 216 tests, 214 passed, 0 failed, 2 skipped. Product and shop import tests: 15 passed. The isolated databases were dropped.

## [Fixed locally] Step 334 storefront router and browser import

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Storefront `react-router-dom` and `react-router` are now 7.18.7, matching the admin package. ESLint’s `cross-spawn` is overridden to 7.1.2. `npm ci` in `frontend` completed and `npm audit` reports 0 vulnerabilities. Admin audit reports 0. Backend audit still reports 2 moderate `minimatch` findings through `nodemon`; the suggested fix needs `npm audit fix --force` and was not run.

Playwright on isolated MariaDB `gc_ui` (212 brands, then dropped):

- Product sample workbook downloaded, 7,787 bytes. Inventory sample downloaded.
- CSV preview of a new product left the product count unchanged. Reloading without Confirm left it unchanged.
- Confirm created `NEW-334` at price/stock 2 with brand Parker (id 1).
- XLSX update matched `PEN-1` and `PRD-1`, renamed it to Renamed Pen, and left brand id 212.
- XLS explicit zero set `stock_quantity` to 0.
- Conflicting `NEW-334` plus `PRD-1` was rejected. Error report CSV: `Row 2, serial number PRD-1 belongs to product 1, not product 2`. Product count stayed 2.
- Product Management brand filter listed 212 options, including Brand 210. Add Product search selected Brand 210. That selection was not saved.
- Screenshots are in `C:\Users\nainc\AppData\Local\Temp\gc-step334`.

Not completed in the browser: Shop Stock confirm, duplicate-row file, repeated confirmation, a database change between preview and confirm, Edit Product save, Inventory brand search, and a storefront pass of the new router bundle. Port 5173 was already in use, so the new storefront dev server was not started. Frontend tests 13 passed. Frontend lint has the existing Profile warning. Frontend production build succeeded.

## [Tested] Step 333 MariaDB and admin brand browser pass

No production data was changed. BATCH and Bell were not activated. Nothing was pushed or deployed.

MariaDB 10.11.14 ran on 127.0.0.1:3312. Backend suite: 216 tests, 214 passed, 0 failed, 2 skipped. The MariaDB migration replay ran inside that suite. Sequential allocation: 8 passed. Payment finalizer: 1 passed. Product and shop import tests from the previous step remain 15 passed. The test databases were dropped and the server was shut down.

Frontend tests 13 passed. Frontend lint 0 errors, 1 existing warning. Frontend production build succeeded. Frontend `npm audit` still reports `react-router` / `react-router-dom` 7.18.3: one high and one moderate finding, fixed in 7.18.5 or newer. Admin audit reports 0 vulnerabilities. Admin lint 0 errors, 26 existing warnings.

Isolated admin database `gc_ui` had 211 brands (210 active `Brand 001` through `Brand 210`, plus inactive `Inactive Brand`). Brand Management rendered total 211, 12 per page, Next enabled, search found `Brand 210`, and the Inactive filter showed `Inactive Brand`. The authenticated brand lookup returned 210 active brands across two pages of 200 and did not include the inactive brand. Excel file upload, cancel, and confirm were not driven in the browser. Add Product, Edit Product, and Inventory filter screens were not opened. The isolated admin process was stopped with the database.

## [Verified] Step 332 production brand audit

Read-only. No production rows, checkout, PM2, or server configuration were changed. Nothing was pushed or deployed.

Host `srv1675756.hstgr.cloud`. Release `/opt/goldencreation/releases/20261201T164415Z`. Deploy log commit `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`. PM2 `goldencreation-api` is online, pid 609619. API health is `{"status":"ok"}`. An empty checkout quote returns HTTP 400 from the application.

Production `goldencreation_db` has 112 brand rows: 106 active, 3 inactive, 3 soft-deleted. The only duplicate name is Parker. Public API `limit=2000` returns 106 brands, 3M through Zoook, and does not include BATCH or Bell. That matches the website list verified in step 329.

BATCH and Bell exist in production with the same ids as local. Production status is Inactive, `deleted_at` is null, and both have 0 products. Local status for both is Active. The public query includes only `status = 'Active'` and `deleted_at IS NULL`, so they are absent because they are inactive, not because the ids differ or the rows are missing.

Also hidden, and left unchanged: inactive COMPUTER ITEMS id 7979; soft-deleted Classmate id 4, Golden Creation id 1, and Parker id 16.

## [Fixed locally] Step 330 security dependencies

Not pushed or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Before: admin audit reported `cross-spawn` 7.0.6, `react-router` / `react-router-dom` 7.18.3, and npm `xlsx` 0.18.5. The npm registry still ends at `xlsx` 0.18.5. GitHub advisories GHSA-4r6h-8v6p-xvw6 (CVE-2023-30533, fixed in SheetJS 0.19.3) and GHSA-5pgg-2g8v-p4x9 (CVE-2024-22363, fixed in SheetJS 0.20.2) both say no patched npm release exists.

After: `react-router-dom` and `react-router` are 7.18.7. ESLint uses `cross-spawn` 7.1.2 through the package override. `.xls` parsing uses SheetJS Community Edition 0.20.3 from `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz`. The downloaded tarball SHA-256 is `8DC73FC3B00203E72D176E85B50938627C7B086E607C682E8D3C22C02BB99FE8`. Its `package.json` says version 0.20.3 and license Apache-2.0. `bookVBA` stays false. Workbooks over 8 MB, 5,000 data rows, 80 columns, or 5 worksheets are rejected. `npm audit` in `saas-panel` now reports 0 vulnerabilities. `npm audit fix --force` was not used.

`PRD-{id}` is the serial shown in Product Management. It is the product id, not the barcode. Import now matches `PRD-12` to product 12 and still matches a non-PRD serial through `products.barcode` and `product_variants.barcode`. A PRD serial that disagrees with a barcode match is rejected.

Local brands, read-only: BATCH is id 7981, Active, not deleted, 0 products. Bell is id 1620, Active, not deleted, 0 products. The public production API search for both names returns total 0, so they are not in the live public list. Production SSH returned `Permission denied (publickey)`, so production brand ids, status, and `deleted_at` were not read. No production brand was changed.

Tests after the change: product and shop import 15 passed. Frontend 13 passed. Admin production build succeeded. Backend suite on throwaway MySQL 8.0.46 port 3311: 216 tests, 213 passed, 0 failed, 3 skipped. Sequence database 8 passed. Payment database 1 passed. Those databases were dropped. MariaDB 10.11 was not tested because the portable server is not on this machine. Admin browser import and brand-selector passes were not run.

## [Tested] Step 329 regression and security pass

Local checkpoint `3e2ed0f` plus one lint-only move: `loadEveryBrandLookup` now lives in `saas-panel/src/lib/brandLookup.js` so admin lint no longer fails the component-export rule. No dependency was changed. Nothing was pushed, merged, or deployed. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

Security, not changed: admin `npm audit` still reports 4 findings. `cross-spawn` 7.0.6 is an ESLint development dependency (critical Windows batch injection, fixed in 7.1.0 or newer). `react-router` 7.18.3 through `react-router-dom` has two high findings and one moderate XSS finding, fixed in 7.18.5 or newer. `xlsx` 0.18.5 is a direct dependency with prototype pollution and ReDoS, and the npm registry has no patched release (`fixAvailable: false`). Do not run `npm audit fix --force`. Recommended later choice: vendor SheetJS 0.20.2 or newer with `bookVBA: false`, or stop accepting binary `.xls` and keep ExcelJS `.xlsx` plus CSV.

Tests: frontend 13 passed. Frontend lint has the existing Profile hook warning and exit 0. Frontend and admin production builds succeeded. Admin lint exit 0 with 26 existing hook warnings. Backend suite on throwaway MySQL 8.0.46 port 3310, database `gc_ci`: 216 tests, 213 passed, 0 failed, 3 skipped. Sequential allocation on `gc_ci_seq`: 8 passed. Synthetic payment orders on empty `gc_pay_itest`: 1 passed. Those databases were dropped and the server was shut down. MariaDB 10.11 was not tested because the portable server binary is no longer on this machine.

Public site https://goldencreation.in/brands rendered 106 brands from 3M through Zoook on desktop, and the 390px menu Shop by Brand list also contained 106 names ending at Zoook. Local `goldencreation_local` has 112 brand rows. Names absent from that public page: active BATCH and Bell; inactive COMPUTER ITEMS; deleted Classmate and Golden Creation. The remaining local row is a previously recorded deleted Parker entry, which was not activated. Admin Brand Management and product selectors were not opened in a browser. Excel preview and confirm were not clicked in a browser; the import unit tests cover preview, confirmation, SKU, barcode-as-serial, conflicts, category and brand mapping, blank versus zero stock, and failed rows. There is no separate serial-number column.

## [Required] Regression protection applies to every task

Always-applied rule: `.cursor/rules/regression-protection.mdc`.

New work must keep previously working behavior. That includes payments, checkout, shipping, sequential order numbers, cancellation and stock restoration, navbar and menus, Excel import, galleries, inventory, admin auth, and migrations. The Excel import fix and the local brand-list fix stay in the working tree. They were not reverted.

Regression check after adding the rule: brand catalog 4 passed; brand limit, product import, and shop import 16 passed, 0 failed. Untested in this step: full backend suite on MySQL and MariaDB, frontend and admin production builds, and desktop or mobile browser passes. `xlsx@0.18.5` was added for `.xls` earlier; `npm` reported 4 audit findings in the admin package and they are still open.

Deployment status: not pushed, not deployed, not merged. Production remains `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.


No earlier changelog file existed in this repository. The two reports below are reopened from the earlier brand-catalog and spreadsheet-import work. Application code was not changed in this audit.

## [Fixed locally] Excel import accepts .xls, previews before saving, and matches serial numbers

Local only. Not pushed or deployed.

- `.xls`, `.xlsx`, and `.csv` are accepted. HTML renamed as a spreadsheet is rejected. Workbooks over 8 MB are rejected. The `.xls` reader uses SheetJS with `bookVBA: false`, so spreadsheet macros are not executed.
- Product Management, Inventory, and Shop Stock download real `.xlsx` samples through ExcelJS.
- Product matching accepts product ID, SKU, variant SKU, and the product or variant barcode stored as the serial number. A serial that points at a different product is rejected. Duplicate SKUs and serials in one file are rejected.
- Category and brand names still match with trimmed, case-insensitive names. Unknown and ambiguous names stay row errors. Nothing is created or activated.
- Shop stock import remains update-only. A blank stock cell does not write. An explicit `0` sets stock to zero.
- Choosing a file runs a dry run. The screen shows row, new, update, invalid, and duplicate counts. Saving starts only after Confirm import. Failed rows download as CSV.
- Supplier, purchase-register, and sales-register imports are specified in `docs/excel-import-pending.md` and are not built.

Tests: `backend/test/product-import.test.js` and `backend/test/shop-import.test.js`, 15 passed, 0 failed. Admin lint reports the existing hook warnings and no errors in the import files. `npm run build` in `saas-panel` succeeded. The full backend suite was not pointed at a database.

Changed files: `backend/services/product-import.js`, `backend/controllers/admin-modules.controller.js`, `backend/test/product-import.test.js`, `saas-panel/src/lib/spreadsheetImport.js`, `saas-panel/src/pages/ProductManagement.jsx`, `saas-panel/src/pages/InventoryManagement.jsx`, `saas-panel/src/pages/OperationalCatalog.jsx`, `saas-panel/package.json`, `docs/excel-import-pending.md`.

## [Reopened] Excel import buttons do not cover every workbook the admin staff use

Reported again against production `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

The live admin bundle `assets/index-BGh65mI0.js` contains the same import routes and the binary `.xls` rejection as the source tree. Product import and shop import work only for `.xlsx` and `.csv`, and only on the pages that render those buttons. Supplier, purchase-register, and sales-register imports are not implemented.

## [Fixed locally] Brand lists follow every page and admin search can reach the full catalog

Local only. Not pushed or deployed. Excel import changes were left in place.

Local `goldencreation_local` read-only counts: 112 brands, 108 active, 1 inactive (`COMPUTER ITEMS`), 3 soft-deleted (`Classmate`, `Golden Creation`, `Parker`). 89 active brands have active products. 19 active brands have none. No duplicate names. No inactive brand has active products.

The public production API still returns 106 active brands, 3M through Zoook. Production database totals for inactive and soft-deleted brands remain unread because SSH was refused. Those 106 names are not assumed to be the same 108 local active names.

Admin brand lookup was capped at 20 by default and 100 at most, so a request for 200 brands stopped at 100. Brand lookup now allows 2000 rows and the product brand search loads every matching page. Brand Management keeps paged results and labels the status filter All, Active, and Inactive. The storefront still follows `pagination.total`, sorts with numeric-aware alphabetical order, and keeps the featured-brand request separate.

Tests: `frontend/src/lib/brandCatalog.test.js` 4 passed, including a 210-brand list. `backend/test/brand-list.test.js` and `backend/test/product-import.test.js` 7 passed.

## [Reopened] Brand lists look incomplete when a caller stops after the first page

Reported again against production `a3c14c44b753a0af71af83f580dc4774c7ee3d8b`.

`GET /api/brands?limit=500&sort=name` returns 106 active brands, from 3M through Zoook. The same total with `limit=100` ends page 1 at Unomax and leaves V-Cube, Victorinox, Waterman, Zebion, ZEBRA, and Zoook on page 2. The live storefront bundle `assets/index-D6WiN7ft.js` requests `limit=500` and follows `pagination.total`, so those six are not missing from the current website code. The public API still defaults to 24 when a caller omits `limit`. Inactive and soft-deleted brands are excluded from the public response. Production database status counts could not be read in this pass because SSH authentication was refused.
