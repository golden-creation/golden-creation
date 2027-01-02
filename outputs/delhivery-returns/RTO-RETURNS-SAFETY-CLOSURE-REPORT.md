# Return operations targeted safety closure

Date: 30 December 2026  
Workspace: `D:\gc-step49e-inventory-candidate`  
Branch: `release/step49-inventory-g1`  
Base / production SHA: `bdeaa78855126ffb9263be44699e31c6ee68f258`

No production deploy, migration, refund, stock write, or live provider action was performed. Refund runtime stays OFF. Stock-restoration runtime stays OFF. Pickup runtime stays OFF. NDR runtime stays OFF. Cancellation runtime stays ON. Reverse pickup runtime stays ON. All eight inventory gates stay ON. Orders 106 and 108 and return request 8 were not modified. PR #8 was not merged.

## Closed activation blockers

1. COD refunds are never marked succeeded without payout evidence. A COD refund starts as `reconciliation_required`. Success requires an authorized payout reference.
2. Online and COD refunds are capped independently against verified collected amounts and prior reserved or completed refunds. Full Online uses `amount_paid`. Partial COD uses the online advance and collected COD due separately. Full COD uses the verified collected amount.
3. Mixed Partial COD refunds stay pending until the Razorpay component is processed and the COD component has payout evidence.
4. Physical receipts use generated `active_receipt_key` and unique `uq_delhivery_return_receipt_active`. Inspection completion is claimed with `UPDATE ... WHERE inspection_status = 'received'` and the existing unique inspection-item key.
5. Inspection, refund, and stock restoration cannot exceed remaining ordered quantity across earlier returns of the same order item.
6. Receipt, inspection, refund, and restoration verify return or RTO identity, ordered product and variant, and the original Shop or Warehouse location. Variant identity is stored and checked. Physical stock posting remains on the existing product-level ledger because variant-level posting is still blocked by the inventory write path.
7. Partial stock-write failures leave the restoration reserved. Resume uses the same posting identities and does not insert a second restoration row. Ambiguous Razorpay refund responses stay `reconciliation_required`. A later execute is treated as a duplicate. Reconciliation looks up the existing refund instead of posting again.

## Migration

`backend/scripts/delhivery-return-operations-safety-migration.sql` is additive on top of the already applied `backend/scripts/delhivery-return-operations-migration.sql`. It adds:

- inspection `active_receipt_key` and unique `uq_delhivery_return_receipt_active`
- inspection-item `variant_id`
- refund `razorpay_component_status`, `cod_component_status`, and `cod_payout_reference`
- stock-operation `posted_quantity`

The file was applied twice on isolated MariaDB 10.11.14 (`127.0.0.1:3312`) and MySQL 8.0.46 (`127.0.0.1:3308`). Duplicate physical receipts were rejected. The migration was not applied to production.

## Tests

- Focused return operations: 12/12 PASS
- Isolated MariaDB and MySQL dual-apply: PASS
- F80, NDR, cancellation, reverse, sandbox, logistics, returns, and order-cancellation tests: PASS
- Admin helper tests: 135/135 PASS
- Storefront tests: 54/54 PASS
- Admin lint: 0 errors, 31 existing warnings
- Storefront lint: 0 errors, 1 existing warning
- Storefront and admin production builds: PASS
- Admin bundle contains no loopback API URL
- Disabled refund and stock-restoration attempts still leave no reservation

Authenticated admin click-through was not completed because no owner admin session was available locally.

## Remaining activation prerequisites

- Separate owner approval to deploy the CI-approved SHA
- Separate owner approval to apply `backend/scripts/delhivery-return-operations-safety-migration.sql`
- Separate owner approval to set `DELHIVERY_RETURN_REFUND_RUNTIME_ENABLED=true`
- Separate owner approval to set `DELHIVERY_RETURN_STOCK_RUNTIME_ENABLED=true`

## Holds preserved

- Refund runtime OFF
- Stock-restoration runtime OFF
- Pickup runtime OFF
- NDR runtime OFF
- Cancellation runtime ON
- Reverse pickup runtime ON
- Eight inventory gates ON
- Order 106 blocked
- Order 108 / AWB `48351010003194` / pickup `PU-1797419946890-1` HOLD
- Return request 8 unmodified
