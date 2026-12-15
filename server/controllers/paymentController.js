import crypto from "crypto";
import mongoose from "mongoose";
import { z } from "zod";
import Razorpay from "razorpay";

import Order from "../models/Order.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { sumPayments, paymentStatusFor, round2 } from "../utils/pricing.js";
import { syncPaymentToInvoice } from "../utils/paymentSync.js";
import { syncStockForOrderStatus } from "../utils/inventory.js";

const objectIdSchema = z.string().refine(
  (value) => /^[a-f\d]{24}$/i.test(value) && mongoose.isValidObjectId(value),
  "Must be a valid Mongo ObjectId"
);

const createSchema = z.object({
  orderId: objectIdSchema,
  checkoutToken: z.string().min(32),
});
const verifySchema = z.object({
  orderId: objectIdSchema,
  checkoutToken: z.string().min(32),
  razorpay_order_id: z.string().min(1),
  razorpay_payment_id: z.string().min(1),
  razorpay_signature: z.string().min(1),
});

export const hashCheckoutToken = (token) =>
  crypto.createHash("sha256").update(token).digest("hex");

export const timingSafeHexEqual = (left, right) => {
  if (!/^[a-f\d]+$/i.test(left || "") || !/^[a-f\d]+$/i.test(right || "")) return false;
  const leftBuffer = Buffer.from(left, "hex");
  const rightBuffer = Buffer.from(right, "hex");
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
};

export const isValidRazorpaySignature = ({ orderId, paymentId, signature, secret }) => {
  if (!secret) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  return timingSafeHexEqual(expected, signature);
};

export const getRazorpayConfig = (env = process.env) => {
  const keyId = String(env.RAZORPAY_KEY_ID || "").trim();
  const keySecret = String(env.RAZORPAY_KEY_SECRET || "").trim();
  const placeholder = /placeholder|change[_-]?me|your[_-]?(key|secret)/i;

  if (!/^rzp_(test|live)_[A-Za-z0-9]+$/.test(keyId)) return null;
  if (keySecret.length < 16 || placeholder.test(keySecret)) return null;
  return { keyId, keySecret };
};

const razorpayClient = (config) => new Razorpay({
  key_id: config.keyId,
  key_secret: config.keySecret,
});

const tokenMatchesOrder = (order, checkoutToken) => {
  const suppliedDigest = hashCheckoutToken(checkoutToken);
  return timingSafeHexEqual(order.checkoutToken || "", suppliedDigest);
};

const validateGuestPaymentOrder = (order, checkoutToken) => {
  if (!tokenMatchesOrder(order, checkoutToken)) {
    return { status: 403, message: "Invalid checkout token" };
  }
  if (order.source !== "website" || order.payment?.method !== "razorpay") {
    return { status: 400, message: "Order is not eligible for online checkout" };
  }
  if (!["pending_payment", "confirmed"].includes(order.status)) {
    return { status: 400, message: "Order is not in a payable state" };
  }
  return null;
};

const dueAmount = (order) =>
  Math.max(0, round2((Number(order.grandTotal) || 0) - (Number(order.amountPaid) || 0)));

const razorpayOrderResponse = (order, keyId) => ({
  rpOrderId: order.payment.razorpayOrderId,
  amount: Math.round(dueAmount(order) * 100),
  keyId,
  orderNumber: order.orderNumber,
  customer: order.customerSnapshot,
});

export const createRazorpayOrder = [validate(createSchema), async (req, res) => {
  const config = getRazorpayConfig();
  if (!config) {
    return res.status(503).json({ message: "Online payments are not configured yet" });
  }

  const order = await Order.findById(req.body.orderId).select("+checkoutToken");
  if (!order) return res.status(404).json({ message: "Order not found" });

  const invalidOrder = validateGuestPaymentOrder(order, req.body.checkoutToken);
  if (invalidOrder) return res.status(invalidOrder.status).json({ message: invalidOrder.message });

  // Reuse an already-created Razorpay order so retries never charge against a
  // second provider order.
  if (order.payment.razorpayOrderId) {
    return res.json(razorpayOrderResponse(order, config.keyId));
  }
  const remaining = dueAmount(order);
  if (order.payment.status === "paid" || order.status !== "pending_payment" || remaining <= 0.001) {
    return res.status(400).json({ message: "Order is already paid" });
  }

  const rpOrder = await razorpayClient(config).orders.create({
    amount: Math.round(remaining * 100),
    currency: "INR",
    receipt: order.orderNumber,
  });

  order.payment.razorpayOrderId = rpOrder.id;
  await order.save();

  res.json({
    ...razorpayOrderResponse(order, config.keyId),
    amount: rpOrder.amount,
  });
}];

export const verifyPayment = [validate(verifySchema), async (req, res) => {
  const config = getRazorpayConfig();
  if (!config) {
    return res.status(503).json({ message: "Online payments are not configured yet" });
  }

  const { orderId, checkoutToken, razorpay_order_id, razorpay_payment_id, razorpay_signature } = req.body;
  const order = await Order.findById(orderId).select("+checkoutToken");
  if (!order) return res.status(404).json({ message: "Order not found" });

  const invalidOrder = validateGuestPaymentOrder(order, checkoutToken);
  if (invalidOrder) return res.status(invalidOrder.status).json({ message: invalidOrder.message });

  // A provider/browser retry after a successful verification is a successful
  // no-op, but a different payment ID cannot overwrite the recorded payment.
  if (order.payment.razorpayPaymentId) {
    if (order.payment.razorpayPaymentId === razorpay_payment_id && order.payment.status === "paid") {
      return res.json({ ok: true, orderNumber: order.orderNumber, status: order.status });
    }
    return res.status(409).json({ message: "A different payment is already recorded for this order" });
  }

  if (order.payment.razorpayOrderId !== razorpay_order_id) {
    return res.status(400).json({ message: "Payment does not belong to this order" });
  }

  const signatureIsValid = isValidRazorpaySignature({
    orderId: razorpay_order_id,
    paymentId: razorpay_payment_id,
    signature: razorpay_signature,
    secret: config.keySecret,
  });
  if (!signatureIsValid) {
    return res.status(400).json({ message: "Payment signature verification failed" });
  }

  const paidAmount = dueAmount(order);
  const alreadyRecorded = order.payment.payments.some((payment) => payment.ref === razorpay_payment_id);
  const willPush = paidAmount > 0.001 && !alreadyRecorded;
  const paymentEntry = {
    amount: paidAmount,
    method: "razorpay",
    ref: razorpay_payment_id,
    note: "Online payment via Razorpay",
    recordedBy: { name: "razorpay" },
  };
  const nextPayments = willPush ? [...order.payment.payments, paymentEntry] : order.payment.payments;
  const nextAmountPaid = sumPayments(nextPayments);
  const nextPaymentStatus = paymentStatusFor(order.grandTotal, nextAmountPaid);
  const previousStatus = order.status;
  const shouldConfirm = previousStatus === "pending_payment" && nextPaymentStatus === "paid";

  const updateDoc = {
    $set: {
      "payment.razorpayPaymentId": razorpay_payment_id,
      "payment.status": nextPaymentStatus,
      amountPaid: nextAmountPaid,
      ...(shouldConfirm ? { status: "confirmed" } : {}),
    },
  };
  const pushDoc = {};
  if (willPush) pushDoc["payment.payments"] = paymentEntry;
  if (shouldConfirm) pushDoc.statusHistory = { status: "confirmed", note: "Payment verified" };
  if (Object.keys(pushDoc).length > 0) updateDoc.$push = pushDoc;

  // Claim razorpayPaymentId atomically so concurrent callbacks cannot double-sync
  // the invoice or deduct stock twice.
  const claimed = await Order.findOneAndUpdate(
    {
      _id: order._id,
      "payment.razorpayPaymentId": { $in: ["", null] },
    },
    updateDoc,
    { new: true }
  );

  if (!claimed) {
    const latest = await Order.findById(order._id);
    if (latest?.payment?.razorpayPaymentId === razorpay_payment_id && latest.payment.status === "paid") {
      return res.json({ ok: true, orderNumber: latest.orderNumber, status: latest.status });
    }
    return res.status(409).json({ message: "A different payment is already recorded for this order" });
  }

  if (shouldConfirm) {
    try {
      await syncStockForOrderStatus(claimed, previousStatus, { name: "razorpay" });
    } catch (err) {
      console.error("Stock sync failed for order", claimed.orderNumber, err.message);
    }
  }

  // No-op unless the order was invoiced before it was paid online, in which
  // case the invoice must not keep showing the balance as outstanding.
  if (willPush) {
    await syncPaymentToInvoice(claimed, {
      amount: paidAmount,
      method: "razorpay",
      ref: razorpay_payment_id,
      note: "Online payment via Razorpay",
    });
  }

  await writeAudit({
    actorName: "razorpay",
    action: "order.payment.verified",
    entity: "Order",
    entityId: claimed._id,
    meta: `${claimed.orderNumber}: ₹${paidAmount} (ref ${razorpay_payment_id})`,
  });

  res.json({ ok: true, orderNumber: claimed.orderNumber, status: claimed.status });
}];

