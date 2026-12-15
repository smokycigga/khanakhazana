import { round2 } from "./pricing.js";

// ---------------------------------------------------------------------------
// GST arithmetic.
//
// Pure functions, because this is the one part of the system where being a
// rupee out is a filing error rather than a rounding quirk. Every invoice must
// carry CGST/SGST (intra-state) or IGST (inter-state), never both, and the
// components must add back to the tax total exactly.
// ---------------------------------------------------------------------------

/**
 * Split a tax amount into its components.
 *
 * Intra-state: CGST and SGST each take half. The half-paise is given to SGST so
 * the two always add to the total — a mismatch of one paisa per invoice is a
 * mismatch on the whole GSTR-1.
 */
export const splitGst = ({ taxableValue = 0, rate = 0, supplyType = "intra" }) => {
  const taxable = round2(Math.max(0, Number(taxableValue) || 0));
  const gstRate = Math.max(0, Number(rate) || 0);
  const total = round2((taxable * gstRate) / 100);

  if (supplyType === "inter") {
    return { taxableValue: taxable, rate: gstRate, cgst: 0, sgst: 0, igst: total, total };
  }

  const totalPaise = Math.round(total * 100);
  const cgst = Math.floor(totalPaise / 2) / 100;
  const sgst = round2(total - cgst);

  return { taxableValue: taxable, rate: gstRate, cgst, sgst, igst: 0, total: round2(cgst + sgst) };
};

/**
 * Determine whether a sale is intra-state.
 *
 * The rule is the location of the supplier versus the place of supply: same
 * state code means CGST + SGST. When either is unknown we assume intra-state,
 * because a single-outlet business almost always sells within its own state
 * and getting this wrong the other way understates the two components.
 */
export const supplyTypeFor = ({ storeStateCode = "", placeOfSupply = "" } = {}) => {
  const store = String(storeStateCode || "").trim();
  const place = String(placeOfSupply || "").trim();
  if (!store || !place) return "intra";
  return store === place ? "intra" : "inter";
};

/**
 * GST rate to apply for a line: the product's own rate when it has one,
 * otherwise the store default. A product with taxRate null inherits the shop.
 */
export const rateForLine = (item, defaultRate = 0) => {
  const own = item?.taxRate;
  if (own === 0) return 0; // explicitly exempt
  if (own == null) return Math.max(0, Number(defaultRate) || 0);
  return Math.max(0, Number(own) || 0);
};

/**
 * Group lines by HSN so the invoice and GSTR-1 can report per-HSN totals,
 * which is what the GST portal actually asks for.
 */
export const hsnSummary = (lines = [], { defaultRate = 0, supplyType = "intra" } = {}) => {
  const buckets = new Map();

  for (const line of lines) {
    const hsn = String(line.hsn || "9999").trim() || "9999";
    const rate = rateForLine(line, defaultRate);
    const taxable = round2(Number(line.taxableValue ?? line.lineTotal) || 0);

    const bucketKey = `${hsn}::${rate}`;
    if (!buckets.has(bucketKey)) buckets.set(bucketKey, { hsn, rate, taxableValue: 0, quantity: 0 });
    const bucket = buckets.get(bucketKey);
    bucket.taxableValue = round2(bucket.taxableValue + taxable);
    bucket.quantity += Number(line.quantity) || 0;
  }

  return [...buckets.values()].map((bucket) => ({
    ...bucket,
    ...splitGst({ taxableValue: bucket.taxableValue, rate: bucket.rate, supplyType }),
  }));
};

// Mongoose initializes taxBreakup subdocument defaults to 0, so a zeroed object
// means no breakup was stored rather than a zero-rupee sale.
export const hasPopulatedBreakup = (breakup) =>
  Boolean(
    breakup &&
    (breakup.taxableValue > 0 ||
      breakup.total > 0 ||
      breakup.cgst > 0 ||
      breakup.sgst > 0 ||
      breakup.igst > 0 ||
      breakup.rate > 0)
  );

/**
 * One GSTR-1 row per invoice (the "B2C small" style summary the portal accepts
 * for retail), with the components already split.
 */
export const gstr1Row = (invoice, { storeStateCode = "" } = {}) => {
  const breakup = invoice.taxBreakup || {};
  const placeOfSupply = invoice.placeOfSupply || invoice.customerStateCode || storeStateCode;
  const supplyType = supplyTypeFor({ storeStateCode, placeOfSupply });

  const populated = hasPopulatedBreakup(breakup);
  const invoiceTotal = Number(invoice.grandTotal ?? invoice.total) || 0;
  const invoiceTax = Number(invoice.taxTotal ?? invoice.tax?.amount) || 0;
  const taxableValue = populated
    ? round2(breakup.taxableValue || 0)
    : round2(Math.max(0, invoiceTotal - invoiceTax));
  const rate = populated
    ? Number(breakup.rate) || 0
    : Number(invoice.taxRate ?? invoice.tax?.rate) || 0;

  const split = populated
    ? {
        taxableValue,
        rate,
        cgst: round2(breakup.cgst || 0),
        sgst: round2(breakup.sgst || 0),
        igst: round2(breakup.igst || 0),
      }
    : splitGst({ taxableValue, rate, supplyType });

  return {
    gstin: invoice.storeGstin || "",
    invoiceNumber: invoice.invoiceNumber || "",
    invoiceDate: invoice.date || invoice.createdAt || "",
    customerName: invoice.customerSnapshot?.name || "Walk-in",
    placeOfSupply: placeOfSupply || "",
    supplyType,
    hsn: invoice.hsn || "",
    taxableValue,
    rate,
    cgst: split.cgst,
    sgst: split.sgst,
    igst: split.igst,
    total: round2(taxableValue + split.cgst + split.sgst + split.igst),
  };
};

export const GSTR1_HEADERS = [
  "GSTIN",
  "Invoice Number",
  "Invoice Date",
  "Customer",
  "Place of Supply",
  "Supply Type",
  "HSN",
  "Taxable Value",
  "Rate",
  "CGST",
  "SGST",
  "IGST",
  "Invoice Value",
];

export const gstr1RowValues = (row) => [
  row.gstin,
  row.invoiceNumber,
  row.invoiceDate,
  row.customerName,
  row.placeOfSupply,
  row.supplyType,
  row.hsn,
  row.taxableValue,
  row.rate,
  row.cgst,
  row.sgst,
  row.igst,
  row.total,
];
