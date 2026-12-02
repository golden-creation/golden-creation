# Pending spreadsheet imports

These imports are not implemented. Do not build them until the workbook format, accounting rules, and stock impact are approved.

## Supplier import

`suppliers` stores name, company, email, phone, WhatsApp, address, status, and notes. Products and brands are assigned through relation rows, not a single sheet cell. The admin page can export suppliers and has no import route.

A future workbook needs one row per supplier, a unique match key (supplier ID or exact name), and a rule for blank contact fields. It must not create brands or change product stock.

## Purchase register import

There is no purchase-register table or admin import. Warehouse stock can be synced from a Google Sheet with sku, product name, purchase price, MRP, and stock columns. A register import would create financial purchase lines and could increase warehouse stock. That stock effect has to be approved before any code is written.

## Sales register import

Orders, payments, and sequential order numbers already have their own checkout rules. A sales-register workbook must not mark payments paid, allocate sequential numbers, or change delivered orders. Until the column layout and the stock-deduction rule are approved, this import stays out of the admin panel.
