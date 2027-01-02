# STEP 43-E genuine BUSY register format

Preview-only integration for actual BUSY purchase, sales, and delivery challan workbooks.

## Import rules

- Import type must be `purchase`, `sales`, or `delivery_challan`. Worksheet name `Sales Register` is not used to infer direction.
- Date, Bill No, Particulars, and Material Centre carry forward only inside a valid bill group.
- Continuation rows use blank or space-only identity cells. Orphan continuation rows are rejected.
- Item code, quantity, barcode, and item amount are never carried forward.
- Numeric item codes and barcodes are normalized without scientific notation. Text codes keep leading zeros.
- `Pcs.`, `SET`, `PKT`, `BOX`, and `PAD` stay distinct. No conversion factors are assumed.
- `Main Store` remains an unresolved material-centre mapping.
- Bill Total is taken once per bill group and is not summed. Item Amount stays on the line.
- Sales `Sheet1` financial rows without transaction identities are not imported.
- Delivery challan stock impact stays pending until actual samples and business rules are approved.
- Website orders already deducted by checkout or dispatch are flagged and are not deducted again.
- Confirm/post is disabled. Preview does not change website, physical, or BUSY stock.

Original workbooks under `inputs/busy-original/` are local inspection files and must not be committed.
