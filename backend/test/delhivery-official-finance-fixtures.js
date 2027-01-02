/** Synthetic Delhivery finance documents. Every identifier here is invented. */
import zlib from "node:zlib";
import ExcelJS from "exceljs";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { crc32 } from "../services/delhivery-finance-files.js";

export const AWB = (n) => `999900000000${String(n).padStart(2, "0")}`;
export const upload = (originalname, content) => ({ originalname, buffer: Buffer.isBuffer(content) ? content : Buffer.from(content) });

const cell = (value) => (/[",\n]/.test(String(value)) ? `"${String(value).replace(/"/g, '""')}"` : String(value));
export const toCsvText = (headers, rows) => [headers, ...rows.map((row) => headers.map((h) => row[h] ?? ""))].map((r) => r.map(cell).join(",")).join("\n") + "\n";
const money = (paise) => (paise / 100).toFixed(2);
const tax = (paise) => Math.round(paise * 0.09);

export const DOMESTIC_HEADERS = ["waybill_num", "client", "pickup_date", "serial_number", "package_type", "status", "charge_DL", "charge_RTO", "charge_DTO", "charge_DPH", "charge_LM", "charge_PEAK", "IGST", "CGST", "SGST/UGST", "gross_amount", "total_amount", "order_id", "item_shipped"];

export function domesticRow({ awb, dl = 0, rto = 0, dto = 0, dph = 0, lm = 0, peak = 0, status = "Delivered", ref = "EPLTEST0001", order = "SYN-1", ...rest }) {
  const gross = dl + rto + dto + dph + lm + peak;
  const half = tax(gross);
  return {
    waybill_num: `="${awb}"`, client: "synthetic-client", pickup_date: '="2026-01-05 10:00:00"', serial_number: ref,
    package_type: "Pre-paid", status, charge_DL: money(dl), charge_RTO: money(rto), charge_DTO: money(dto),
    charge_DPH: money(dph), charge_LM: money(lm), charge_PEAK: money(peak), IGST: "0.00", CGST: money(half), "SGST/UGST": money(half),
    gross_amount: money(gross), total_amount: money(gross + 2 * half), order_id: order, item_shipped: '="Synthetic item, blue"', ...rest,
  };
}

// freight 200, rto 50, reverse 100, other 50 => 400 + 36 + 36 = 472
export const domesticRows = () => [
  domesticRow({ awb: AWB(1), dl: 5000, rto: 5000, dph: 1000, status: "RTO" }),
  domesticRow({ awb: AWB(2), dl: 15000, lm: 1500, peak: 500, order: "SYN-2" }),
  domesticRow({ awb: AWB(3), dto: 10000, dph: 2000, status: "DTO", order: "SYN-3" }),
];
export const domesticCsv = (rows = domesticRows()) => upload("synthetic-domestic.csv", toCsvText(DOMESTIC_HEADERS, rows));

export const VAS_HEADERS = ["message_id", "identifier_type", "waybill_order_id", "client", "channel", "status_type", "txn_date", "charge_vas", "total_amt", "gross_amt", "sgst", "cgst", "serial_number"];

export function vasRow({ id, awb, gross, channel = "whatsapp", ref = "EPVASLTEST01", ...rest }) {
  const half = tax(gross);
  const total = gross + Math.round(gross * 0.18);
  return {
    message_id: `="${id}"`, identifier_type: "WBN", waybill_order_id: awb, client: "synthetic-client", channel,
    status_type: channel === "protect" ? "B_PROT" : "E_DL", txn_date: "2026-01-05 10:00:00.123456",
    charge_vas: money(channel === "protect" ? total : gross), total_amt: money(total), gross_amt: money(gross),
    sgst: money(half), cgst: money(half), serial_number: ref, ...rest,
  };
}

// 3 x 1.50 + 1.00 = 5.50. CSV tax 0.51 each, CSV total 6.49. PDF tax 0.50 each, total 6.50.
export const commRows = () => [
  vasRow({ id: "syn-msg-1", awb: AWB(1), gross: 150 }),
  vasRow({ id: "syn-msg-2", awb: AWB(1), gross: 150 }),
  vasRow({ id: "syn-msg-3", awb: AWB(2), gross: 150 }),
  vasRow({ id: "syn-msg-4", awb: AWB(2), gross: 100 }),
];
export const protectRows = () => [
  vasRow({ id: AWB(1), awb: AWB(1), gross: 200, channel: "protect", ref: "EPVASPLTEST01" }),
  vasRow({ id: AWB(2), awb: AWB(2), gross: 300, channel: "protect", ref: "EPVASPLTEST01" }),
];
export const vasCsv = (rows) => upload("synthetic-vas.csv", toCsvText(VAS_HEADERS, rows));

export async function financePdf({ title = "TAX Invoice", number, date = "15-JAN-26", item = ["Freight", "Services"], description = "Services for synthetic period", hsn = "996719", sub, half = null, igst = null, total = null, source = "BIRD", extraTotals = [] }) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 842]);
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const put = (text, x, y) => page.drawText(text, { x, y, size: 8, font });
  const prefix = /invoice/i.test(title) ? "Invoice" : /debit/i.test(title) ? "Debit Memo" : "Credit Memo";
  put("Delhivery Limited.(www.delhivery.com)", 36, 770);
  put(title, 36, 752);
  put(`${prefix} Number  :`, 367, 657); put(number, 479, 657);
  put(`${prefix} Date   :`, 367, 643); put(date, 479, 643);
  for (const [label, x] of [["Item", 36], ["Description", 96], ["HSN/SAC", 308], ["Unit Cost", 361], ["Quantity", 480], ["Line Total", 545]]) put(label, x, 578);
  item.forEach((part, i) => put(part, 36, 566 - i * 9));
  put(description, 96, 566);
  if (hsn) put(hsn, 317, 566);
  put(sub, 370, 566); put("1", 504, 566); put(sub, 552, 566);
  let y = 530;
  const line = (label, value, x = 439) => { put(label, x, y); put(value, 552, y); y -= 10; };
  line("Sub Total", sub);
  if (half != null) { line("SGST @9%", half, 468); line("CGST @9%", half, 467); }
  if (igst != null) line("IGST @18%", igst, 467);
  for (const [label, value] of extraTotals) line(label, value);
  if (total != null) { line("Total All amount in (INR)", total, 405); line("Paid Amount", total, 403); line("Balance Amount (INR)", "0.00", 403); }
  put("Amount(In Words):- Synthetic only", 36, y - 5);
  put("A/C Number : 000011112222 ,IFSC Code : SYNT0000000", 36, y - 30);
  put(`AWB/LRN-${source}`, 36, y - 50);
  return upload(`INVOICE_${number}.pdf`, Buffer.from(await doc.save({ useObjectStreams: false })));
}

export const domesticPdf = (over = {}) => financePdf({ number: "EPLTEST0001", sub: "400.00", half: "36.00", total: "472.00", ...over });
export const commPdf = (over = {}) => financePdf({ number: "EPVASLTEST01", item: ["Waybill", "Journey", "(Whatsapp)"], hsn: "998599", sub: "5.50", half: "0.50", total: "6.50", source: "VAS", ...over });
export const protectPdf = (over = {}) => financePdf({ number: "EPVASPLTEST01", item: ["Blanket", "Protect Service"], hsn: "998599", sub: "5.00", half: "0.45", total: "5.90", source: "VAS", ...over });
export const shortExcessPdf = () => financePdf({ title: "TAX Credit Memo", number: "SYN&E0001", date: "31-JAN-26", item: ["DPL TPT S&E", "CM"], description: "Being short & excess adjusted -DN99990001", hsn: "", sub: "4.25", source: "" });
export const lostPdf = (over = {}) => financePdf({ title: "Commercial Credit Note", number: "CDSYN0001", date: "20-JAN-26", item: ["Lost", "Shipment-B2C", "CM"], description: "Credit note against lost shipments", hsn: "", sub: "250.00", source: "Claims Dashboard", ...over });

export async function walletXlsx(credits = [{ id: "SYN-TXN-1", amount: "250.00", awb: AWB(4), notes: "Claim settled - CMS" }]) {
  const wb = new ExcelJS.Workbook();
  const summary = wb.addWorksheet("Summary");
  summary.addRow(["Opening balance", 100]);
  const sheet = wb.addWorksheet("Refunds");
  sheet.addRow(["Date & Time", "Miles", "AWB", "Txn ID", "Type", "Description", "Status"]);
  for (const c of credits) sheet.addRow(["2026-01-21 10:00:00", c.amount, c.awb, c.id, "credit", JSON.stringify({ notes: c.notes }), "success"]);
  return upload("WalletReport-31_01_2026-10_00_00.xlsx", Buffer.from(await wb.xlsx.writeBuffer()));
}

export const COD_HEADERS = ["Description", "Payment Mode", "Client", "Pincode", "Amount Payable", "City", "Status", "COD Amount", "Waybill Number", "Order Number"];
export const codRow = (over = {}) => ({
  Description: "Synthetic item", "Payment Mode": "COD", Client: "synthetic-client", Pincode: "110001", "Amount Payable": "500.0",
  City: "Testville", Status: "Delivered", "COD Amount": "500.0", "Waybill Number": AWB(5), "Order Number": "SYN-5", ...over,
});
export const codCsvText = (rows = [codRow()]) => toCsvText(COD_HEADERS, rows);
export const COD_META = { remittanceId: "R99999999990001", remittanceDate: "2026-01-10", transactionId: "SYNBANK000123", amount: "500.00", providerStatus: "Completed" };

/** Minimal ZIP writer with overrides for hostile archives. */
export function makeZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const data = Buffer.from(entry.data ?? "");
    const method = entry.method ?? 8;
    const packed = method === 8 ? zlib.deflateRawSync(data) : data;
    const size = entry.declaredSize ?? data.length;
    const crc = entry.crc ?? crc32(data);
    const flags = entry.flags ?? 0x808;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8); local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(flags, 8); central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(entry.attrs ?? 0, 38); central.writeUInt32LE(offset, 42);
    locals.push(local, name, packed);
    centrals.push(central, name);
    offset += 30 + name.length + packed.length;
  }
  const dir = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dir, end]);
}
export const codZip = (rows) => upload(`${COD_META.remittanceId}.zip`, makeZip([{ name: "remittance_transactions_export_synthetic.csv", data: codCsvText(rows) }]));
