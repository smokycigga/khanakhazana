import "./base.js";

import mongoose from "mongoose";
import {
  AGGREGATORS,
  ORDER_CHANNELS,
  ORDER_SOURCES,
  ORDER_STATUSES,
  PAYMENT_METHODS,
  PAYMENT_STATUS,
} from "../config/constants.js";

const actorSchema = {
  userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
  name: String,
};

const paymentEntrySchema = {
  amount: { type: Number, required: true, min: 0 },
  method: { type: String, enum: PAYMENT_METHODS, required: true },
  ref: { type: String, default: "" },
  note: { type: String, default: "" },
  paidAt: { type: Date, default: Date.now },
  recordedBy: actorSchema,
};

const orderSchema = new mongoose.Schema(
  {
    // Unique per tenant: every business starts at CS-2026-0001.
    orderNumber: { type: String, required: true },
    // Idempotency key from the till. An offline POS retries the same bill until
    // the server acknowledges it; without this a flaky connection turns one
    // order into three. Empty for orders created online.
    // Left undefined rather than "" so the partial unique index below only
    // covers bills that actually came from an offline till.
    clientRef: { type: String },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer" },
    customerSnapshot: {
      name: { type: String, required: true },
      // Optional: a counter walk-in has no phone number, and demanding one
      // would either block the sale or invite a fake number into the CRM.
      // Website orders still require it at the API layer.
      phone: { type: String, default: "" },
      email: { type: String, default: "" },
    },
    source: { type: String, enum: ORDER_SOURCES, required: true },
    fulfilment: {
      type: { type: String, enum: ["pickup", "delivery", "dine_in"], required: true },
      date: { type: String, required: true },
      slot: { type: String, default: "" },
      address: {
        line1: String,
        line2: String,
        city: String,
        pincode: String,
        notes: String,
        latitude: Number,
        longitude: Number,
        distanceKm: Number,
      },
    },
    // Line items snapshot name/price at order time (PRD §22.1).
    items: [
      {
        product: { type: mongoose.Schema.Types.ObjectId, ref: "Product" },
        name: { type: String, required: true },
        variantName: { type: String, default: "" },
        unitPrice: { type: Number, required: true, min: 0 },
        // Fractions are legitimate: half a cake, 1.5 kg, a third of a tray.
        quantity: { type: Number, required: true, min: 0.001 },
        addOns: [{ name: String, price: Number }],
        lineTotal: { type: Number, required: true, min: 0 },
        isCustom: { type: Boolean, default: false },
        isB2b: { type: Boolean, default: false },
        notes: { type: String, default: "" },
        hsn: { type: String, default: "" },
        taxRate: { type: Number, default: null },
      },
    ],
    subtotal: { type: Number, required: true },
    deliveryFee: { type: Number, default: 0 },
    taxRate: { type: Number, default: 0 },
    taxTotal: { type: Number, default: 0 },
    discount: { type: Number, default: 0 },
    grandTotal: { type: Number, required: true },
    amountPaid: { type: Number, default: 0 },
    specialInstructions: { type: String, default: "" },
    // Stores a SHA-256 digest; the raw guest checkout token is returned only once.
    checkoutToken: { type: String, default: "", select: false },
    payment: {
      status: { type: String, enum: PAYMENT_STATUS, default: "pending" },
      method: { type: String, enum: PAYMENT_METHODS, default: null },
      razorpayOrderId: { type: String, default: "" },
      razorpayPaymentId: { type: String, default: "" },
      payments: [paymentEntrySchema],
    },
    status: { type: String, enum: ORDER_STATUSES, default: "pending_payment" },
    statusHistory: [
      {
        status: String,
        at: { type: Date, default: Date.now },
        by: actorSchema,
        note: { type: String, default: "" },
      },
    ],
    enquiry: { type: mongoose.Schema.Types.ObjectId, ref: "Enquiry" },
    invoice: { type: mongoose.Schema.Types.ObjectId, ref: "Invoice" },
    createdBy: actorSchema,
    loyaltyAwarded: { type: Boolean, default: false },
    loyaltyPoints: { type: Number, default: 0, min: 0 },

    // --- Counter / dine-in -------------------------------------------------
    // "takeaway" and "delivery" mirror the storefront's pickup/delivery; a
    // website order is recorded as takeaway or delivery to keep one vocabulary.
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null, index: true },
    orderType: { type: String, enum: ["takeaway", "delivery", "dine_in"], default: "takeaway" },
    channel: { type: String, enum: ORDER_CHANNELS, default: "website" },

    dining: {
      // More than one table means the tables were joined onto this one tab.
      tables: [{ type: mongoose.Schema.Types.ObjectId, ref: "Table" }],
      guests: { type: Number, default: 0, min: 0 },
      captain: { type: mongoose.Schema.Types.ObjectId, ref: "Captain", default: null },
      area: { type: String, default: "" },
    },

    // Split billing. Each part is one guest's share, recorded as a payment with
    // its own receipt number. The order total is still counted once — splitting
    // a bill must not look like extra revenue.
    billSplits: [
      {
        label: { type: String, default: "" },
        amount: { type: Number, required: true, min: 0 },
        method: { type: String, enum: PAYMENT_METHODS, default: "cash" },
        receiptNo: { type: String, default: "" },
        paidAt: { type: Date, default: Date.now },
        recordedBy: actorSchema,
      },
    ],

    // --- Aggregator --------------------------------------------------------
    aggregator: {
      provider: { type: String, enum: AGGREGATORS, default: null },
      // Left undefined rather than "" so the partial unique index below only
      // covers orders that actually came from an aggregator.
      externalOrderId: { type: String },
      commissionPercent: { type: Number, default: 0 },
      commissionAmount: { type: Number, default: 0 },
      payoutAmount: { type: Number, default: 0 },
      riderName: { type: String, default: "" },
      riderPhone: { type: String, default: "" },
      raw: { type: mongoose.Schema.Types.Mixed, default: null },
    },

    captainIncentiveAccrued: { type: Boolean, default: false },
  },
  { timestamps: true }
);

orderSchema.index({ tenant: 1, orderNumber: 1 }, { unique: true });
orderSchema.index(
  { tenant: 1, clientRef: 1 },
  { unique: true, partialFilterExpression: { clientRef: { $type: "string" } } }
);
orderSchema.index({ createdAt: -1 });
orderSchema.index({ status: 1 });
orderSchema.index({ source: 1 });
orderSchema.index({ channel: 1, createdAt: -1 });
// Idempotency for webhook ingestion: the same external order cannot land twice.
// Partial on $type rather than $ne "" — Mongo rejects $ne inside a partial
// filter, and orders that never came from an aggregator must not be indexed.
orderSchema.index(
  { tenant: 1, "aggregator.provider": 1, "aggregator.externalOrderId": 1 },
  {
    unique: true,
    partialFilterExpression: {
      "aggregator.externalOrderId": { $type: "string" },
    },
  }
);

export default mongoose.model("Order", orderSchema);
