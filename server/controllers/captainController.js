import mongoose from "mongoose";
import { z } from "zod";

import Captain from "../models/Captain.js";
import CaptainIncentive from "../models/CaptainIncentive.js";
import Order from "../models/Order.js";
import { INCENTIVE_STATUSES } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { endOfIstDay, startOfIstDay } from "../utils/dates.js";
import { round2 } from "../utils/pricing.js";

const isValidYmd = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const parseDateBound = (value, { endOfDay = false } = {}) => {
  if (typeof value !== "string" || !value.trim()) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (!isValidYmd(value)) return null;
    return endOfDay ? endOfIstDay(value) : startOfIstDay(value);
  }
  const dt = new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

const objectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

const captainSchema = z.object({
  name: z.string().min(1).max(80),
  code: z.string().max(20).optional(),
  phone: z.string().max(20).optional(),
  incentivePercent: z.number().min(0).max(100).optional(),
  incentiveFlat: z.number().min(0).optional(),
  active: z.boolean().optional(),
  notes: z.string().max(500).optional(),
});

export const listCaptains = [protect, requirePerm("captains:read"), async (req, res) => {
  const captains = await Captain.find().sort({ active: -1, name: 1 }).lean();
  if (captains.length === 0) return res.json({ captains: [] });

  // Accrued vs paid, plus the number of orders each captain owns, in one pass.
  const totals = await CaptainIncentive.aggregate([
    { $match: { captain: { $in: captains.map((captain) => captain._id) } } },
    {
      $group: {
        _id: { captain: "$captain", status: "$status" },
        amount: { $sum: "$amount" },
        count: { $sum: 1 },
      },
    },
  ]);

  const byCaptain = new Map();
  for (const row of totals) {
    const key = String(row._id.captain);
    if (!byCaptain.has(key)) byCaptain.set(key, { accrued: 0, paid: 0, orders: 0 });
    const bucket = byCaptain.get(key);
    bucket[row._id.status] = round2(row.amount);
    bucket.orders += row.count;
  }

  const withTotals = captains.map((captain) => ({
    ...captain,
    incentives: byCaptain.get(String(captain._id)) || { accrued: 0, paid: 0, orders: 0 },
  }));

  res.json({ captains: withTotals });
}];

export const createCaptain = [protect, requirePerm("captains:write"), validate(captainSchema), async (req, res) => {
  const code = String(req.body.code || "").trim();
  if (code && (await Captain.exists({ code }))) {
    return res.status(409).json({ message: "A captain with this code already exists" });
  }

  const captain = await Captain.create({ ...req.body, name: req.body.name.trim(), code });

  await writeAudit({ req, action: "captain.create", entity: "Captain", entityId: captain._id, meta: captain.name });
  res.status(201).json({ captain });
}];

export const updateCaptain = [protect, requirePerm("captains:write"), validate(captainSchema.partial()), async (req, res) => {
  const captain = await Captain.findById(req.params.id);
  if (!captain) return res.status(404).json({ message: "Captain not found" });

  if (req.body.code !== undefined) {
    const code = String(req.body.code || "").trim();
    if (code) {
      const clash = await Captain.exists({ code, _id: { $ne: captain._id } });
      if (clash) return res.status(409).json({ message: "A captain with this code already exists" });
    }
    req.body.code = code;
  }

  const before = captain.toObject();
  Object.assign(captain, req.body);
  if (req.body.name) captain.name = req.body.name.trim();
  await captain.save();

  await writeAudit({
    req, action: "captain.update", entity: "Captain", entityId: captain._id,
    before, after: captain.toObject(),
    fields: ["name", "code", "phone", "incentivePercent", "incentiveFlat", "active", "notes"],
  });

  res.json({ captain });
}];

export const removeCaptain = [protect, requirePerm("captains:write"), async (req, res) => {
  const captain = await Captain.findById(req.params.id);
  if (!captain) return res.status(404).json({ message: "Captain not found" });

  // A captain with earned incentives is archived, never deleted — deleting
  // would orphan the ledger rows that explain what they were paid.
  const hasHistory = await CaptainIncentive.exists({ captain: captain._id });
  if (hasHistory) {
    captain.active = false;
    await captain.save();
    await writeAudit({ req, action: "captain.archive", entity: "Captain", entityId: captain._id });
    return res.json({ captain, archived: true });
  }

  await captain.deleteOne();
  await writeAudit({ req, action: "captain.delete", entity: "Captain", entityId: captain._id });
  res.json({ message: "Captain deleted" });
}];

export const listIncentives = [protect, requirePerm("captains:read"), async (req, res) => {
  if (!/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
    return res.status(400).json({ message: "Invalid captain id" });
  }
  const filter = { captain: req.params.id };
  if (req.query.status) {
    if (!INCENTIVE_STATUSES.includes(req.query.status)) {
      return res.status(400).json({ message: "Invalid incentive status" });
    }
    filter.status = req.query.status;
  }

  if (req.query.from || req.query.to) {
    filter.earnedAt = {};
    if (req.query.from) {
      const from = parseDateBound(req.query.from);
      if (!from) return res.status(400).json({ message: "Invalid from date" });
      filter.earnedAt.$gte = from;
    }
    if (req.query.to) {
      const to = parseDateBound(req.query.to, { endOfDay: true });
      if (!to) return res.status(400).json({ message: "Invalid to date" });
      filter.earnedAt.$lte = to;
    }
  }

  const matchFilter = { ...filter, captain: new mongoose.Types.ObjectId(req.params.id) };
  const [incentives, summaryRows] = await Promise.all([
    CaptainIncentive.find(filter).sort({ earnedAt: -1 }).limit(500).lean(),
    CaptainIncentive.aggregate([
      { $match: matchFilter },
      {
        $group: {
          _id: "$status",
          amount: { $sum: "$amount" },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  let accrued = 0;
  let paid = 0;
  let count = 0;
  for (const row of summaryRows) {
    if (row._id === "accrued") accrued = round2(row.amount);
    if (row._id === "paid") paid = round2(row.amount);
    count += row.count;
  }

  res.json({ incentives, totals: { accrued, paid, count } });
}];

const settleSchema = z.object({
  captainId: objectIdSchema,
  upTo: z.string().optional(),
  ids: z.array(objectIdSchema).optional(),
});

/**
 * Mark a captain's accrued incentives as paid.
 *
 * Settlement is deliberately separate from accrual: an incentive is earned the
 * moment a bill closes, but it is only money out of the till when payroll runs.
 */
export const settleIncentives = [protect, requirePerm("captains:write"), validate(settleSchema), async (req, res) => {
  const { captainId, upTo, ids } = req.body;

  const filter = { captain: captainId, status: "accrued" };
  if (ids?.length) filter._id = { $in: ids };
  if (upTo) {
    const upToDate = parseDateBound(upTo, { endOfDay: true });
    if (!upToDate) return res.status(400).json({ message: "Invalid upTo date" });
    filter.earnedAt = { $lte: upToDate };
  }

  const settledAt = new Date();
  const settledBy = { userId: req.user._id, name: req.user.name };
  const session = await mongoose.startSession();
  let settledCount = 0;
  let amount = 0;

  try {
    await session.withTransaction(async () => {
      settledCount = 0;
      amount = 0;

      const pending = await CaptainIncentive.find(filter).session(session);
      if (pending.length === 0) return;

      const pendingIds = pending.map((row) => row._id);
      const result = await CaptainIncentive.updateMany(
        { _id: { $in: pendingIds }, status: "accrued" },
        { $set: { status: "paid", settledAt, settledBy } },
        { session }
      );
      if (result.modifiedCount !== pending.length) {
        throw Object.assign(new Error("Concurrent incentive settlement conflict"), { status: 409 });
      }
      settledCount = pending.length;
      amount = round2(pending.reduce((sum, row) => sum + row.amount, 0));
    });
  } finally {
    await session.endSession();
  }

  if (settledCount === 0) {
    return res.json({ settled: 0, amount: 0, message: "Nothing to settle" });
  }

  await writeAudit({
    req, action: "captain.settle", entity: "Captain", entityId: captainId,
    meta: `${settledCount} incentive(s), ₹${amount}`,
  });

  res.json({ settled: settledCount, amount });
}];

// Captain-wise sales, for the floor manager who wants to see who is selling.
export const captainPerformance = [protect, requirePerm("captains:read"), async (req, res) => {
  let from = new Date(Date.now() - 30 * 864e5);
  let to = new Date();
  if (req.query.from) {
    from = parseDateBound(req.query.from);
    if (!from) return res.status(400).json({ message: "Invalid from date" });
  }
  if (req.query.to) {
    to = parseDateBound(req.query.to, { endOfDay: true });
    if (!to) return res.status(400).json({ message: "Invalid to date" });
  }

  const rows = await Order.aggregate([
    {
      $match: {
        status: "completed",
        "dining.captain": { $ne: null },
        createdAt: { $gte: from, $lte: to },
      },
    },
    {
      $group: {
        _id: "$dining.captain",
        orders: { $sum: 1 },
        sales: { $sum: "$grandTotal" },
        guests: { $sum: "$dining.guests" },
        avgBill: { $avg: "$grandTotal" },
      },
    },
    { $sort: { sales: -1 } },
  ]);

  const captains = await Captain.find({ _id: { $in: rows.map((row) => row._id) } })
    .select("name code")
    .lean();
  const byId = Object.fromEntries(captains.map((captain) => [String(captain._id), captain]));

  res.json({
    from,
    to,
    performance: rows.map((row) => ({
      captainId: row._id,
      name: byId[String(row._id)]?.name || "Unknown",
      code: byId[String(row._id)]?.code || "",
      orders: row.orders,
      sales: round2(row.sales),
      guests: row.guests,
      avgBill: round2(row.avgBill),
    })),
  });
}];
