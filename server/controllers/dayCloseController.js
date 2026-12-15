import { z } from "zod";
import mongoose from "mongoose";

import DayClose from "../models/DayClose.js";
import Order from "../models/Order.js";
import Expense from "../models/Expense.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { round2 } from "../utils/pricing.js";
import { currentOutletId } from "../models/base.js";
import { istDateString, startOfIstDay } from "../utils/dates.js";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

const isValidIstDate = (dateStr) =>
  DATE_RE.test(dateStr) && istDateString(startOfIstDay(dateStr)) === dateStr;

const resolveOutlet = (req, res) => {
  if (req.query.outlet) {
    if (!mongoose.isValidObjectId(req.query.outlet)) {
      res.status(400).json({ message: "Invalid outlet id" });
      return { error: true };
    }
    if (!req.user.canSeeOutlet(req.query.outlet)) {
      res.status(403).json({ message: "You do not have access to this outlet" });
      return { error: true };
    }
    return { error: false, outletId: req.query.outlet };
  }
  return { error: false, outletId: currentOutletId() };
};

const dayBounds = (date) => {
  const start = startOfIstDay(date);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
};

// Everything the cashier needs before counting the drawer.
const computeDay = async (date, outletId) => {
  const { start, end } = dayBounds(date);
  const outletFilter = outletId ? { outlet: outletId } : {};

  const [allOrders, expenses] = await Promise.all([
    Order.find({
      status: { $nin: ["cancelled"] },
      createdAt: { $gte: start, $lt: end },
      ...outletFilter,
    })
      .select("status grandTotal discount payment.payments amountPaid")
      .lean(),
    Expense.find({ date, ...outletFilter }).select("amount paymentMethod").lean(),
  ]);

  const refundedOrders = allOrders.filter((order) => order.status === "refunded");
  const orders = allOrders.filter((order) => order.status !== "refunded");

  const byMethod = { cash: 0, upi: 0, card: 0, razorpay: 0, wallet: 0, other: 0 };
  let collected = 0;

  for (const order of orders) {
    for (const payment of order.payment?.payments || []) {
      const amount = Number(payment.amount) || 0;
      const key = Object.prototype.hasOwnProperty.call(byMethod, payment.method) ? payment.method : "other";
      byMethod[key] = round2(byMethod[key] + amount);
      collected = round2(collected + amount);
    }
  }

  const grossSales = round2(orders.reduce((sum, order) => sum + (order.grandTotal || 0), 0));
  const discounts = round2(orders.reduce((sum, order) => sum + (order.discount || 0), 0));
  const refunds = round2(refundedOrders.reduce((sum, order) => sum + (order.grandTotal || 0), 0));
  const expenseTotal = round2(expenses.reduce((sum, expense) => sum + (expense.amount || 0), 0));

  // Cash expenses come out of the drawer, so they reduce what should be in it.
  const cashExpenses = round2(
    expenses.filter((expense) => expense.paymentMethod === "cash").reduce((sum, expense) => sum + (expense.amount || 0), 0)
  );

  return {
    businessDate: date,
    orders: orders.length,
    grossSales,
    discounts,
    refunds,
    expenses: expenseTotal,
    // grandTotal is already post-discount, so do not subtract discounts again.
    netSales: grossSales,
    collected,
    byMethod,
    cashExpenses,
  };
};

export const previewDay = [protect, requirePerm("finance:read"), async (req, res) => {
  const date = req.query.date ? String(req.query.date) : istDateString();
  if (!isValidIstDate(date)) {
    return res.status(400).json({ message: "Invalid date — use YYYY-MM-DD" });
  }
  const { error, outletId } = resolveOutlet(req, res);
  if (error) return;

  const computed = await computeDay(date, outletId);
  const existing = await DayClose.findOne({ businessDate: date, outlet: outletId || null }).lean();

  res.json({ ...computed, existing, closed: Boolean(existing?.locked) });
}];

const closeSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  openingFloat: z.number().min(0).optional(),
  countedCash: z.number().min(0),
  notes: z.string().max(1000).optional(),
});

export const closeDay = [protect, requirePerm("finance:write"), validate(closeSchema), async (req, res) => {
  const date = req.body.date || istDateString();
  if (!isValidIstDate(date)) {
    return res.status(400).json({ message: "Invalid date — use YYYY-MM-DD" });
  }
  const { error, outletId } = resolveOutlet(req, res);
  if (error) return;

  const existing = await DayClose.findOne({ businessDate: date, outlet: outletId || null });
  if (existing?.locked) {
    return res.status(400).json({ message: `Day ${date} is already closed` });
  }

  const computed = await computeDay(date, outletId);
  const openingFloat = round2(req.body.openingFloat || 0);

  // Expected in the drawer: the float, plus cash taken, minus cash paid out.
  const expectedCash = round2(openingFloat + computed.byMethod.cash - computed.cashExpenses);
  const countedCash = round2(req.body.countedCash);
  const variance = round2(countedCash - expectedCash);

  const payload = {
    businessDate: date,
    outlet: outletId || null,
    openingFloat,
    expectedCash,
    countedCash,
    variance,
    byMethod: computed.byMethod,
    orders: computed.orders,
    grossSales: computed.grossSales,
    discounts: computed.discounts,
    refunds: computed.refunds,
    expenses: computed.expenses,
    netSales: computed.netSales,
    notes: req.body.notes || "",
    locked: true,
    closedBy: { userId: req.user._id, name: req.user.name },
  };

  const dayClose = existing
    ? Object.assign(existing, payload, { _id: existing._id })
    : new DayClose(payload);
  await dayClose.save();

  await writeAudit({
    req, action: "day.close", entity: "DayClose", entityId: dayClose._id,
    meta: `${date}: expected ₹${expectedCash}, counted ₹${countedCash}, variance ₹${variance}`,
  });

  res.status(existing ? 200 : 201).json({ dayClose });
}];

export const listDayCloses = [protect, requirePerm("finance:read"), async (req, res) => {
  const outletId = currentOutletId();
  const closes = await DayClose.find(outletId ? { outlet: outletId } : {}).sort({ businessDate: -1 }).limit(90).lean();
  res.json({
    closes,
    totalVariance: round2(closes.reduce((sum, close) => sum + (close.variance || 0), 0)),
  });
}];
