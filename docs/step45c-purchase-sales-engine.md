# STEP45-C Automated purchase/sales processing and BUSY API-ready inventory engine

This phase adds a common inventory transaction engine for BUSY Excel registers and a future BUSY API. Operational stock posting, the scheduler, Google synchronization, website stock writes and the real BUSY network adapter stay OFF.

## Engine

Excel and fake API adapters normalize purchases, sales, purchase returns, sales returns, cancellations and voucher amendments. Each transaction keeps the original item code, voucher identity, line identity, date, material centre, quantity, UOM and source. Verified item mappings and historical UOM conversion factors are required. Conversion factor 1 is never assumed.

Stable voucher-line identity is required before a line can be treated as eligible for later posting. Missing line identity stays ambiguous. Duplicate files, overlapping periods, duplicate voucher lines and website lines already accounted from another source are detected.

## Website orders

Website checkout already deducts website sellable stock. BUSY sales match website orders only through authoritative order or voucher references plus a verified order line. Amount, customer name, SKU alone and approximate date are not used. Sales are classified as website, offline shop, or unresolved. Full Online, Full COD and Partial COD are recorded from existing order payment fields and payment logic is unchanged.

## Snapshot cutoff

The approved STEP45-B BUSY snapshot is the cutoff. Transactions dated before the snapshot are already accounted. Same-day cutoff cases stay blocked. Historical snapshots remain preserved.

## BUSY API

A provider-neutral connector prepares Item Master, Stock Status, Purchase Register, Sales Register, Returns, Voucher Details, Material Centres and modified transactions. Isolated fake transport covers pagination, checkpoints, idempotency and bounded retries. Official documentation and access are pending, so the network adapter is disabled and no endpoints or authentication schemes are invented.

## Persistence

The engine reuses the four Google Sheets persistence tables. No production migration is required. Dedicated transaction tables remain an unexecuted later proposal in `docs/step45c-schema-proposal.md`.
