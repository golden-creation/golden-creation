import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadClosureReport,
  writeStaffActionWorkbook,
} from "../services/staff-correction-action-workbook.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../..");
const report = loadClosureReport();
const outputPath = path.join(repoRoot, "outputs/step43r6j-staff-correction/busy-staff-action-workbook.xlsx");
const result = await writeStaffActionWorkbook(report, outputPath);
console.log(JSON.stringify({
  outputPath: result.outputPath,
  sheets: result.sheets,
  counts: result.counts,
  approvedMappings: 0,
  preservedMissingRejectedRow: result.preservedMissingRejectedRow,
}, null, 2));
