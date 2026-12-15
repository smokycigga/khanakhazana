import mongoose from "mongoose";
import { z } from "zod";

import Enquiry from "../models/Enquiry.js";
import { escapeSearchRegex } from "../utils/search.js";
import Order from "../models/Order.js";
import Setting from "../models/Setting.js";
import { ENQUIRY_STATUSES, ORDER_SOURCES, PAYMENT_METHODS } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { normalizePhone } from "../utils/misc.js";
import { nextOrderNumber } from "../utils/numbers.js";
import { computeTotals, lineTotal, paymentStatusFor, round2 } from "../utils/pricing.js";
import { notifyEnquiryReceived } from "../utils/notify.js";
import { findOrCreateCustomer } from "./orderController.js";

const publicCreateSchema = z.object({
  name: z.string().min(1),
  phone: z.string().min(8),
  email: z.string().email().optional().or(z.literal("")),
  eventDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  guestCount: z.number().int().min(1).optional(),
  size: z.string().optional(),
  flavours: z.string().optional(),
  designNotes: z.string().max(3000).optional(),
  budgetRange: z.string().optional(),
  fulfilmentPref: z.object({ type: z.enum(["pickup", "delivery", ""]), address: z.string().optional() }).optional(),
});

const adminCreateSchema = publicCreateSchema.extend({
  source: z.enum(ORDER_SOURCES).optional(),
  referenceImages: z.array(z.string()).optional(),
});

const statusSchema = z.object({ status: z.enum(ENQUIRY_STATUSES), note: z.string().max(500).optional() });
const noteSchema = z.object({ text: z.string().min(1).max(1000) });

const convertSchema = z.object({
  amount: z.number().min(0.01),
  fulfilment: z.object({
    type: z.enum(["pickup", "delivery"]),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    slot: z.string().optional(),
    address: z.object({
      line1: z.string().min(1), line2: z.string().optional(),
      city: z.string().min(1), pincode: z.string().min(1), notes: z.string().optional(),
    }).optional(),
  }).superRefine((fulfilment, ctx) => {
    if (fulfilment.type === "delivery" && !fulfilment.address) {
      ctx.addIssue({ code: "custom", path: ["address"], message: "Delivery address is required" });
    }
  }),
  deposit: z.object({ amount: z.number().min(0), method: z.enum(PAYMENT_METHODS), ref: z.string().optional() }).optional(),
  balanceDueDate: z.string().optional(),
});

export const createPublic = [validate(publicCreateSchema), async (req, res) => {
  const body = req.body;
  const phone = normalizePhone(body.phone);
  if (phone.length < 8) {
    return res.status(400).json({ message: "Please provide a valid phone number" });
  }

  const customer = await findOrCreateCustomer({
    name: body.name,
    phone,
    email: body.email || "",
    leadSource: "website",
  });

  const enquiry = await Enquiry.create({
    customer: customer._id,
    customerSnapshot: { name: body.name, phone, email: body.email || "" },
    source: "website",
    eventDate: body.eventDate,
    guestCount: body.guestCount || null,
    size: body.size || "",
    flavours: body.flavours || "",
    designNotes: body.designNotes || "",
    budgetRange: body.budgetRange || "",
    fulfilmentPref: body.fulfilmentPref || { type: "", address: "" },
  });

  await notifyEnquiryReceived(enquiry);
  res.status(201).json({ enquiry: { _id: enquiry._id } });
}];

export const createAdmin = [protect, requirePerm("enquiries:write"), validate(adminCreateSchema), async (req, res) => {
  const body = req.body;
  const phone = normalizePhone(body.phone);
  if (phone.length < 8) {
    return res.status(400).json({ message: "Please provide a valid phone number" });
  }

  const customer = await findOrCreateCustomer({
    name: body.name,
    phone,
    email: body.email || "",
    leadSource: body.source || "other",
  });

  const enquiry = await Enquiry.create({
    customer: customer._id,
    customerSnapshot: { name: body.name, phone, email: body.email || "" },
    source: body.source || "other",
    eventDate: body.eventDate,
    guestCount: body.guestCount || null,
    size: body.size || "",
    flavours: body.flavours || "",
    designNotes: body.designNotes || "",
    budgetRange: body.budgetRange || "",
    referenceImages: body.referenceImages || [],
    fulfilmentPref: body.fulfilmentPref || { type: "", address: "" },
    createdBy: { userId: req.user._id, name: req.user.name },
  });

  await writeAudit({ req, action: "enquiry.create", entity: "Enquiry", entityId: enquiry._id });
  res.status(201).json({ enquiry });
}];

export const list = [protect, requirePerm("enquiries:read"), async (req, res) => {
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.search) {
    const s = new RegExp(escapeSearchRegex(req.query.search), "i");
    filter.$or = [{ "customerSnapshot.name": s }, { "customerSnapshot.phone": s }];
  }

  const enquiries = await Enquiry.find(filter).sort({ createdAt: -1 }).limit(300);
  res.json({ enquiries });
}];

export const getOne = [protect, requirePerm("enquiries:read"), async (req, res) => {
  const enquiry = await Enquiry.findById(req.params.id).populate("customer", "name phone email tags").populate("convertedOrder", "orderNumber status grandTotal");
  if (!enquiry) return res.status(404).json({ message: "Enquiry not found" });
  res.json({ enquiry });
}];

export const updateStatus = [protect, requirePerm("enquiries:write"), validate(statusSchema), async (req, res) => {
  const enquiry = await Enquiry.findById(req.params.id);
  if (!enquiry) return res.status(404).json({ message: "Enquiry not found" });

  const before = { status: enquiry.status };
  enquiry.status = req.body.status;
  if (req.body.note) {
    enquiry.notes.push({ text: req.body.note, by: { userId: req.user._id, name: req.user.name } });
  }
  await enquiry.save();

  await writeAudit({ req, action: "enquiry.status", entity: "Enquiry", entityId: enquiry._id, before, after: { status: enquiry.status }, fields: ["status"] });
  res.json({ enquiry });
}];

export const addNote = [protect, requirePerm("enquiries:write"), validate(noteSchema), async (req, res) => {
  const enquiry = await Enquiry.findById(req.params.id);
  if (!enquiry) return res.status(404).json({ message: "Enquiry not found" });

  enquiry.notes.push({ text: req.body.text, by: { userId: req.user._id, name: req.user.name } });
  await enquiry.save();
  res.json({ enquiry });
}];

// Converts a confirmed enquiry into an order without re-entering customer
// details (PRD §11.4): custom line item + deposit + balance tracking.
export const convertToOrder = [protect, requirePerm("orders:write"), validate(convertSchema), async (req, res) => {
  const enquiry = await Enquiry.findById(req.params.id);
  if (!enquiry) return res.status(404).json({ message: "Enquiry not found" });
  if (enquiry.status === "lost") {
    return res.status(400).json({ message: "Cannot convert a lost enquiry" });
  }
  if (enquiry.convertedOrder) {
    // Name the order, not its id — staff cannot look up a raw ObjectId.
    const existing = await Order.findById(enquiry.convertedOrder).select("orderNumber");
    return res.status(400).json({
      message: existing
        ? `Already converted to order ${existing.orderNumber}`
        : "This enquiry has already been converted",
      orderId: String(enquiry.convertedOrder),
    });
  }

  const { fulfilment, deposit, balanceDueDate } = req.body;
  const amount = round2(req.body.amount);

  const item = {
    name: `Custom cake — ${enquiry.customerSnapshot.name} (${enquiry.eventDate})`,
    variantName: enquiry.size || "",
    unitPrice: amount,
    quantity: 1,
    addOns: [],
    lineTotal: lineTotal({ unitPrice: amount, quantity: 1 }),
    isCustom: true,
    notes: [enquiry.flavours, enquiry.designNotes].filter(Boolean).join(" — ").slice(0, 500),
  };

  // A converted enquiry is an ordinary order and carries the store's tax, the
  // same as a website or manual one. Quoting it untaxed priced the same custom
  // cake differently depending on which screen created it, and its invoice came
  // out with no tax row at all.
  const settings = await Setting.getSettings();
  const totals = computeTotals({
    items: [item],
    taxRate: settings.tax.enabled ? settings.tax.rate : 0,
    taxInclusive: settings.tax.inclusive,
  });

  const payments = [];
  let amountPaid = 0;
  const depositAmount = round2(deposit?.amount || 0);
  if (deposit && depositAmount > 0) {
    if (depositAmount > totals.grandTotal + 0.001) {
      return res.status(400).json({ message: "Deposit exceeds quoted amount" });
    }
    payments.push({
      amount: depositAmount,
      method: deposit.method,
      ref: deposit.ref || "",
      note: "Deposit on enquiry confirmation",
      recordedBy: { userId: req.user._id, name: req.user.name },
    });
    amountPaid = depositAmount;
  }

  // Claim the enquiry atomically before creating the order so two concurrent
  // conversion clicks cannot produce two orders for the same enquiry.
  const orderId = new mongoose.Types.ObjectId();
  const claimed = await Enquiry.findOneAndUpdate(
    { _id: enquiry._id, convertedOrder: null, status: { $ne: "lost" } },
    { $set: { convertedOrder: orderId, status: "confirmed", quotedAmount: amount } },
    { new: true }
  );
  if (!claimed) {
    const latest = await Enquiry.findById(req.params.id);
    if (!latest) return res.status(404).json({ message: "Enquiry not found" });
    if (latest.status === "lost") {
      return res.status(400).json({ message: "Cannot convert a lost enquiry" });
    }
    const existing = latest.convertedOrder
      ? await Order.findById(latest.convertedOrder).select("orderNumber")
      : null;
    return res.status(400).json({
      message: existing
        ? `Already converted to order ${existing.orderNumber}`
        : "This enquiry has already been converted",
      orderId: latest.convertedOrder ? String(latest.convertedOrder) : undefined,
    });
  }

  let order;
  try {
    order = await Order.create({
      _id: orderId,
      orderNumber: await nextOrderNumber(),
      customer: claimed.customer,
      customerSnapshot: claimed.customerSnapshot,
      source: claimed.source === "website" ? "other" : claimed.source,
      fulfilment,
      items: [item],
      ...totals,
      amountPaid,
      specialInstructions: balanceDueDate ? `Balance due by ${balanceDueDate}` : "",
      payment: {
        status: paymentStatusFor(totals.grandTotal, amountPaid),
        method: payments[0]?.method || null,
        payments,
      },
      status: "confirmed",
      statusHistory: [{ status: "confirmed", by: { userId: req.user._id, name: req.user.name }, note: "Converted from enquiry" }],
      enquiry: claimed._id,
      createdBy: { userId: req.user._id, name: req.user.name },
    });
  } catch (err) {
    await Enquiry.updateOne(
      { _id: claimed._id, convertedOrder: orderId },
      { $set: { convertedOrder: null, status: enquiry.status, quotedAmount: enquiry.quotedAmount } }
    );
    throw err;
  }

  await writeAudit({ req, action: "enquiry.convert", entity: "Enquiry", entityId: claimed._id, meta: `-> ${order.orderNumber}` });
  res.status(201).json({ order });
}];

