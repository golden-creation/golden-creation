/**
 * Annexure IV rate tables transcribed from:
 * docs/client-delivery/Agreement - GOLDEN CREATION 2026-01-10 10-53-44.PDF
 * Pages 13–15. Amounts are integer paise. Do not invent PIN→zone maps.
 */

export const AGREEMENT_SOURCE = Object.freeze({
  file: "docs/client-delivery/Agreement - GOLDEN CREATION 2026-01-10 10-53-44.PDF",
  annexure: "IV",
  pages: "13-15",
  effectiveDate: "2026-01-10",
});

export const VOLUMETRIC_DIVISOR_SURFACE = 5000;
export const VOLUMETRIC_DIVISOR_EXPRESS = 5000;

export const FUEL_BASE_RATE_PAISE = 8550; // ₹85.50 / L
export const FUEL_HIKE_THRESHOLD_PERCENT = 1;
export const FUEL_HIKE_FREIGHT_PERCENT_PER_POINT = 0.25;
export const FUEL_HIKE_CITIES = Object.freeze(["Delhi", "Chennai", "Kolkata", "Mumbai"]);

/** COD = max(₹40, 2% of product bill). */
export const COD_MINIMUM_PAISE = 4000;
export const COD_PERCENT = 2;

export const SURFACE_ZONES = Object.freeze(["A", "B", "C1", "C2", "D1", "D2", "E", "F"]);
export const EXPRESS_ZONES = Object.freeze(["A", "B", "C", "D", "E", "F"]);

/** Surface / Standard forward (DL). RTO = same as forward per agreement. */
export const SURFACE_FORWARD_PAISE = Object.freeze({
  A: { upto500: 3000, add500: 2900, upto2kg: 9200, add1kgAbove2: 2700, upto5kg: 15900, add1kgAbove5: 2200, upto10kg: 22600, add1kgAbove10: 1900 },
  B: { upto500: 3300, add500: 3200, upto2kg: 10200, add1kgAbove2: 3000, upto5kg: 17000, add1kgAbove5: 2400, upto10kg: 24500, add1kgAbove10: 2100 },
  C1: { upto500: 4400, add500: 4200, upto2kg: 14100, add1kgAbove2: 3400, upto5kg: 18600, add1kgAbove5: 3100, upto10kg: 31100, add1kgAbove10: 2800 },
  C2: { upto500: 4400, add500: 4200, upto2kg: 14100, add1kgAbove2: 3400, upto5kg: 18600, add1kgAbove5: 3100, upto10kg: 31100, add1kgAbove10: 2800 },
  D1: { upto500: 5200, add500: 4900, upto2kg: 16600, add1kgAbove2: 3800, upto5kg: 21200, add1kgAbove5: 3500, upto10kg: 35900, add1kgAbove10: 3300 },
  D2: { upto500: 5200, add500: 4900, upto2kg: 16600, add1kgAbove2: 3800, upto5kg: 21200, add1kgAbove5: 3500, upto10kg: 35900, add1kgAbove10: 3300 },
  E: { upto500: 6400, add500: 6100, upto2kg: 19500, add1kgAbove2: 4400, upto5kg: 23900, add1kgAbove5: 4100, upto10kg: 41900, add1kgAbove10: 4000 },
  F: { upto500: 7500, add500: 7200, upto2kg: 23000, add1kgAbove2: 5200, upto5kg: 27000, add1kgAbove5: 4900, upto10kg: 48400, add1kgAbove10: 4600 },
});

export const SURFACE_DTO_PAISE = Object.freeze({
  A: { upto500: 4500, add500: 4400, upto2kg: 14000, add1kgAbove2: 3900, upto5kg: 23900, add1kgAbove5: 3300, upto10kg: 33900, add1kgAbove10: 2900 },
  B: { upto500: 5000, add500: 4800, upto2kg: 15300, add1kgAbove2: 4200, upto5kg: 25100, add1kgAbove5: 3600, upto10kg: 36800, add1kgAbove10: 3200 },
  C1: { upto500: 6900, add500: 6600, upto2kg: 21100, add1kgAbove2: 4800, upto5kg: 27300, add1kgAbove5: 4300, upto10kg: 46700, add1kgAbove10: 3900 },
  C2: { upto500: 6900, add500: 6600, upto2kg: 21100, add1kgAbove2: 4800, upto5kg: 27300, add1kgAbove5: 4300, upto10kg: 46700, add1kgAbove10: 3900 },
  D1: { upto500: 8000, add500: 7700, upto2kg: 24600, add1kgAbove2: 5400, upto5kg: 31000, add1kgAbove5: 5000, upto10kg: 53800, add1kgAbove10: 4800 },
  D2: { upto500: 8000, add500: 7700, upto2kg: 24600, add1kgAbove2: 5400, upto5kg: 31000, add1kgAbove5: 5000, upto10kg: 53800, add1kgAbove10: 4800 },
  E: { upto500: 9600, add500: 9200, upto2kg: 29400, add1kgAbove2: 6100, upto5kg: 36000, add1kgAbove5: 5800, upto10kg: 62900, add1kgAbove10: 5700 },
  F: { upto500: 11300, add500: 10800, upto2kg: 34500, add1kgAbove2: 7100, upto5kg: 40500, add1kgAbove5: 6800, upto10kg: 72600, add1kgAbove10: 6700 },
});

/** Express forward DL — 500 g ladder only. */
export const EXPRESS_FORWARD_PAISE = Object.freeze({
  A: { upto500: 3000, add500: 2900 },
  B: { upto500: 3300, add500: 3200 },
  C: { upto500: 5800, add500: 5500 },
  D: { upto500: 7300, add500: 6900 },
  E: { upto500: 8500, add500: 8000 },
  F: { upto500: 9600, add500: 9100 },
});

export const EXPRESS_RTO_PAISE = Object.freeze({
  A: { upto500: 3000, add500: 2900 },
  B: { upto500: 3300, add500: 3200 },
  C: { upto500: 5300, add500: 5300 },
  D: { upto500: 6500, add500: 6500 },
  E: { upto500: 7600, add500: 7600 },
  F: { upto500: 8700, add500: 8700 },
});

export const EXPRESS_DTO_PAISE = Object.freeze({
  A: { upto500: 4500, add500: 4400 },
  B: { upto500: 5000, add500: 4800 },
  C: { upto500: 8800, add500: 7900 },
  D: { upto500: 10500, add500: 9500 },
  E: { upto500: 11600, add500: 10500 },
  F: { upto500: 12700, add500: 11600 },
});

/** LM surcharge bands in paise: below0.5, 0.5–1, 1–2, 2–3, 3–5, above5. */
const LM_BAND = Object.freeze([250, 500, 500, 1000, 1000, 2500]);

export const LM_SURCHARGE_SURFACE_PAISE = Object.freeze({
  AMD: LM_BAND,
  BLR: LM_BAND,
  IXC: LM_BAND,
  MAA: LM_BAND,
  NCR: LM_BAND,
  HYD: LM_BAND,
  CCU: LM_BAND,
  BOM: LM_BAND,
  PNQ: LM_BAND,
  STV: LM_BAND,
  GOI: LM_BAND,
  OTHER: Object.freeze([0, 0, 0, 0, 0, 0]),
});

export const LM_SURCHARGE_EXPRESS_PAISE = LM_SURCHARGE_SURFACE_PAISE;

export const LM_CITY_LABELS = Object.freeze({
  AMD: "Ahmedabad,Gandhinagar",
  BLR: "Bangalore,Hoskote,Hosur",
  IXC: "Chandigarh,Mohali,Rajpura,Zirakpur",
  MAA: "Chennai,Sriperumbudur",
  NCR: "Bahadurgarh,Delhi,Faridabad,Ghaziabad,Gurgaon,Meerut,Noida,Panipat,Rewari,Rohtak,Sonipat",
  HYD: "Hyderabad",
  CCU: "Dankuni,Haldia,Hooghly,Howrah,Kolkata",
  BOM: "Greater Thane,Mumbai,Navi Mumbai,Thane,Palghar,Badlapur",
  PNQ: "Pune,Satara",
  STV: "Surat",
  GOI: "Goa",
  OTHER: "Other Cities",
});

export const SURFACE_ZONE_LABELS = Object.freeze({
  A: "Within-city",
  B: "Regional (Single Connection And Less than 500 Kms)",
  C1: "Metro to Metro (ZONE C) C1",
  C2: "Metro to Metro (ZONE C) C2",
  D1: "Rest of India (ZONE D) D1",
  D2: "Rest of India (ZONE D) D2",
  E: "Jammu, HP, North East Excluding Manipur",
  F: "Kashmir, Manipur, Ladakh, Andaman & Nicobar",
});

export const EXPRESS_ZONE_LABELS = Object.freeze({
  A: "Within-city",
  B: "Regional (Single Connection And Less than 500 Kms)",
  C: "Metro-Metro",
  D: "Rest of India",
  E: "Jammu, HP, North East Excluding Manipur",
  F: "Kashmir, Manipur, Ladakh, Andaman & Nicobar",
});
