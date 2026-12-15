import { z } from "zod";

import Invoice from "../models/Invoice.js";
import Order from "../models/Order.js";
import Setting from "../models/Setting.js";
import { currentOutletId } from "../models/base.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { sendCSV } from "../utils/csv.js";
import { addDaysIst, endOfIstDay, istDateString, startOfIstDay } from "../utils/dates.js";
import { round2 } from "../utils/pricing.js";
import {
  GSTR1_HEADERS,
  gstr1Row,
  gstr1RowValues,
  hasPopulatedBreakup,
  hsnSummary,
  splitGst,
  supplyTypeFor,
} from "../utils/gst.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const parseDateParam = (value, endOfDay = false) => {
  const raw = String(value || "").trim();
  if (DATE_RE.test(raw)) {
    const parsed = endOfDay ? endOfIstDay(raw) : startOfIstDay(raw);
    return istDateString(parsed) === raw ? parsed : null;
  }
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

const dateRange = (req) => {
  const today = istDateString();
  const from = req.query.from ? parseDateParam(req.query.from, false) : startOfIstDay(addDaysIst(today, -29));
  const to = req.query.to ? parseDateParam(req.query.to, true) : endOfIstDay(today);
  if (!from || !to || from > to) return null;
  return { from, to };
};

/**
 * GSTR-1 export.
 *
 * One row per invoice with CGST/SGST or IGST already split. This is the file a
 * shop hands to its accountant, so the columns follow the portal's order and the
 * components must reconcile to the invoice total.
 */
export const gstr1 = [protect, requirePerm("finance:read"), async (req, res) => {
  const range = dateRange(req);
  if (!range) return res.status(400).json({ message: "Invalid date range" });
  const { from, to } = range;

  const settings = await Setting.getSettings();
  const storeStateCode = settings.tax?.stateCode || "";
  const storeGstin = settings.tax?.gstin || "";
  const outletId = currentOutletId();

  const invoices = await Invoice.find({
    status: { $nin: ["cancelled", "draft"] },
    createdAt: { $gte: from, $lte: to },
    ...(outletId ? { outlet: outletId } : {}),
  })
    .sort({ createdAt: 1 })
    .lean();

  const rows = invoices.map((invoice) =>
    gstr1Row(
      {
        ...invoice,
        storeGstin: invoice.storeGstin || storeGstin,
        placeOfSupply: invoice.placeOfSupply || invoice.customerStateCode || storeStateCode,
      },
      { storeStateCode }
    )
  );

  sendCSV(res, `demo-gstr1-${istDateString(from)}.csv`, rows, [
    // The helper reads `get`, not `value` — a wrong key produces a header with
    // silently empty cells, which is worse than an error.
    ...GSTR1_HEADERS.map((header, index) => ({ label: header, get: (row) => gstr1RowValues(row)[index] })),
  ]);
}];

/**
 * GST summary for a period: the totals a shop needs before filing, split by
 * rate and by component.
 */
export const gstSummary = [protect, requirePerm("finance:read"), async (req, res) => {
  const range = dateRange(req);
  if (!range) return res.status(400).json({ message: "Invalid date range" });
  const { from, to } = range;

  const settings = await Setting.getSettings();
  const storeStateCode = settings.tax?.stateCode || "";
  const defaultRate = settings.tax?.enabled ? settings.tax?.rate || 0 : 0;
  const outletId = currentOutletId();

  const orders = await Order.find({
    status: { $nin: ["cancelled", "refunded"] },
    createdAt: { $gte: from, $lte: to },
    ...(outletId ? { outlet: outletId } : {}),
  })
    .select("items subtotal discount taxTotal grandTotal orderType aggregator")
    .lean();

  // Per-HSN totals across every sale in the period.
  const lines = [];
  for (const order of orders) {
    const share = order.subtotal > 0 ? Math.max(0, order.subtotal - (order.discount || 0)) / order.subtotal : 0;
    for (const item of order.items || []) {
      lines.push({
        hsn: item.hsn,
        quantity: item.quantity,
        taxableValue: round2((item.lineTotal || 0) * share),
        taxRate: item.taxRate,
      });
    }
  }

  const byHsn = hsnSummary(lines, { defaultRate, supplyType: "intra" });
  const totals = byHsn.reduce(
    (acc, row) => ({
      taxableValue: round2(acc.taxableValue + row.taxableValue),
      cgst: round2(acc.cgst + row.cgst),
      sgst: round2(acc.sgst + row.sgst),
      igst: round2(acc.igst + row.igst),
      tax: round2(acc.tax + row.total),
    }),
    { taxableValue: 0, cgst: 0, sgst: 0, igst: 0, tax: 0 }
  );

  const aggregatorSales = orders
    .filter((order) => order.aggregator?.provider)
    .reduce((sum, order) => round2(sum + (order.grandTotal || 0)), 0);

  res.json({
    from,
    to,
    gstin: settings.tax?.gstin || "",
    stateCode: storeStateCode,
    rate: defaultRate,
    supplyType: supplyTypeFor({ storeStateCode, placeOfSupply: storeStateCode }),
    byHsn,
    totals,
    invoices: orders.length,
    aggregatorSales,
    ready: Boolean(settings.tax?.gstin),
    note: settings.tax?.gstin
      ? undefined
      : "No GSTIN configured — add it in Settings before filing. Totals are still computed.",
  });
}];

const verifySchema = z.object({ invoiceId: z.string().regex(/^[0-9a-fA-F]{24}$/) });

/**
 * Recompute an invoice's GST split from its stored totals. Used to check that
 * the components on a document add up, and to backfill invoices raised before
 * the breakup was stored.
 */
export const verifyInvoice = [protect, requirePerm("finance:read"), validateBody, async (req, res) => {
  const invoice = await Invoice.findById(req.body.invoiceId).lean();
  if (!invoice) return res.status(404).json({ message: "Invoice not found" });

  const settings = await Setting.getSettings();
  const storeStateCode = settings.tax?.stateCode || "";
  const supplyType = supplyTypeFor({
    storeStateCode,
    placeOfSupply: invoice.placeOfSupply || invoice.customerStateCode || storeStateCode,
  });

  const breakup = invoice.taxBreakup || {};
  const populated = hasPopulatedBreakup(breakup);
  const invoiceTotal = Number(invoice.total ?? invoice.grandTotal) || 0;
  const invoiceTax = Number(invoice.tax?.amount ?? invoice.taxTotal) || 0;
  const taxableValue = populated
    ? round2(breakup.taxableValue || 0)
    : round2(Math.max(0, invoiceTotal - invoiceTax));
  const rate = populated
    ? Number(breakup.rate) || 0
    : Number(invoice.tax?.rate ?? invoice.taxRate) || 0;
  const computed = splitGst({ taxableValue, rate, supplyType });

  res.json({
    invoiceId: invoice._id,
    invoiceNumber: invoice.invoiceNumber,
    stored: populated ? invoice.taxBreakup : null,
    computed,
    matches: populated
      ? round2((breakup.cgst || 0) + (breakup.sgst || 0) + (breakup.igst || 0)) === round2(computed.total)
      : null,
  });
}];

function validateBody(req, res, next) {
  const parsed = verifySchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ message: "Invalid invoiceId" });
  }
  req.body = parsed.data;
  next();
}
