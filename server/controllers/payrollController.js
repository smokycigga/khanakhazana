import { z } from "zod";

import Payroll from "../models/Payroll.js";
import User from "../models/User.js";
import Captain from "../models/Captain.js";
import CaptainIncentive from "../models/CaptainIncentive.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { istDateString, startOfIstDay } from "../utils/dates.js";
import { round2 } from "../utils/pricing.js";
import { currentOutletId } from "../models/base.js";

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");
const monthSchema = z.string().regex(/^\d{4}-\d{2}$/, "use YYYY-MM");

// Inclusive IST bounds for a YYYY-MM month.
const monthBounds = (month) => {
  const [year, index] = month.split("-").map(Number);
  const nextYear = index === 12 ? year + 1 : year;
  const nextMonth = index === 12 ? 1 : index + 1;
  const nextKey = `${nextYear}-${String(nextMonth).padStart(2, "0")}`;
  return {
    start: startOfIstDay(`${month}-01`),
    end: startOfIstDay(`${nextKey}-01`),
  };
};

export const listPayroll = [protect, requirePerm("finance:read"), async (req, res) => {
  const month = req.query.month || istDateString().slice(0, 7);
  if (!/^\d{4}-\d{2}$/.test(month)) {
    return res.status(400).json({ message: "Invalid month — use YYYY-MM" });
  }
  const outletId = currentOutletId();
  const rows = await Payroll.find({ month, ...(outletId ? { outlet: outletId } : {}) })
    .sort({ name: 1 })
    .lean();

  res.json({
    month,
    rows,
    totals: {
      staff: rows.length,
      net: round2(rows.reduce((sum, row) => sum + (row.netPay || 0), 0)),
      unpaid: round2(rows.filter((row) => row.status === "draft").reduce((sum, row) => sum + (row.netPay || 0), 0)),
    },
  });
}];

const generateSchema = z.object({
  month: monthSchema,
  includeIncentives: z.boolean().optional(),
});

/**
 * Build (or refresh) draft payslips for a month.
 *
 * Incentives come from the captain ledger for that month, so the same money is
 * never paid twice — once through Admin > Captains and again here.
 */
export const generatePayroll = [protect, requirePerm("finance:write"), validate(generateSchema), async (req, res) => {
  const { month } = req.body;
  const { start, end } = monthBounds(month);
  const includeIncentives = req.body.includeIncentives !== false;
  const outletId = currentOutletId();

  const staffFilter = {
    active: true,
    ...(outletId
      ? { $or: [{ outlets: { $size: 0 } }, { outlets: outletId }, { defaultOutlet: outletId }] }
      : {}),
  };
  const staff = await User.find(staffFilter).select("name email monthlySalary role").lean();
  if (staff.length === 0) return res.json({ created: 0, rows: [] });

  // Captain incentives earned in the month, keyed by the linked user.
  const incentiveByUser = new Map();
  if (includeIncentives) {
    const captains = await Captain.find({ user: { $ne: null } }).select("user").lean();
    const captainIds = captains.map((captain) => captain._id);
    const captainToUser = Object.fromEntries(captains.map((captain) => [String(captain._id), String(captain.user)]));

    if (captainIds.length) {
      const rows = await CaptainIncentive.aggregate([
        { $match: { captain: { $in: captainIds }, status: "accrued", earnedAt: { $gte: start, $lt: end } } },
        { $group: { _id: "$captain", amount: { $sum: "$amount" } } },
      ]);
      for (const row of rows) {
        const userId = captainToUser[String(row._id)];
        if (!userId) continue;
        incentiveByUser.set(userId, round2((incentiveByUser.get(userId) || 0) + row.amount));
      }
    }
  }

  const written = [];
  for (const person of staff) {
    const existing = await Payroll.findOne({ month, staff: person._id });
    if (existing?.status === "paid") {
      written.push(existing);
      continue;
    }

    // Preserve a manually edited baseSalary on an existing draft unless none was set.
    const baseSalary = existing && existing.baseSalary > 0
      ? Number(existing.baseSalary)
      : Number(person.monthlySalary) || 0;
    const incentive = incentiveByUser.get(String(person._id)) || 0;

    // A person with neither a salary nor an incentive has nothing to pay, so
    // they are skipped rather than added as a zero-rupee payslip.
    if (baseSalary === 0 && incentive === 0) continue;

    const netPay = Math.max(0, round2(baseSalary + incentive - (existing?.deductions || 0) - (existing?.advance || 0)));

    const row = await Payroll.findOneAndUpdate(
      { month, staff: person._id },
      {
        $set: {
          name: person.name,
          baseSalary,
          incentive,
          netPay,
          outlet: outletId || null,
          status: "draft",
        },
      },
      { new: true, upsert: true, setDefaultsOnInsert: true }
    );

    written.push(row);
  }

  await writeAudit({
    req, action: "payroll.generate", entity: "Payroll", entityId: null,
    meta: `${month}: ${written.length} payslip(s)`,
  });

  res.status(201).json({ created: written.length, rows: written });
}];

const updateSchema = z.object({
  deductions: z.number().min(0).optional(),
  advance: z.number().min(0).optional(),
  baseSalary: z.number().min(0).optional(),
  notes: z.string().max(500).optional(),
});

export const updatePayroll = [protect, requirePerm("finance:write"), validate(updateSchema), async (req, res) => {
  const outletId = currentOutletId();
  const row = await Payroll.findOne({ _id: req.params.id, ...(outletId ? { outlet: outletId } : {}) });
  if (!row) return res.status(404).json({ message: "Payslip not found" });
  if (row.status === "paid") {
    return res.status(400).json({ message: "This payslip has already been paid" });
  }

  const nextBaseSalary = req.body.baseSalary ?? row.baseSalary ?? 0;
  const nextDeductions = req.body.deductions ?? row.deductions ?? 0;
  const nextAdvance = req.body.advance ?? row.advance ?? 0;
  const netPay = round2(
    (Number(nextBaseSalary) || 0) + (Number(row.incentive) || 0) - (Number(nextDeductions) || 0) - (Number(nextAdvance) || 0)
  );
  if (netPay < 0) {
    return res.status(400).json({ message: "Deductions and advance cannot exceed gross pay" });
  }

  Object.assign(row, req.body);
  row.netPay = netPay;
  await row.save();

  await writeAudit({ req, action: "payroll.update", entity: "Payroll", entityId: row._id, meta: `${row.name} ${row.month}` });
  res.json({ row });
}];

const paySchema = z.object({ ids: z.array(objectId).min(1) });

export const markPaid = [protect, requirePerm("finance:write"), validate(paySchema), async (req, res) => {
  const outletId = currentOutletId();
  const rows = await Payroll.find({
    _id: { $in: req.body.ids },
    status: "draft",
    ...(outletId ? { outlet: outletId } : {}),
  });
  if (rows.length === 0) return res.json({ paid: 0, amount: 0 });

  const now = new Date();
  const amount = round2(rows.reduce((sum, row) => sum + (row.netPay || 0), 0));
  await Payroll.updateMany(
    { _id: { $in: rows.map((row) => row._id) } },
    { $set: { status: "paid", paidAt: now, paidBy: { userId: req.user._id, name: req.user.name } } }
  );

  // Mark matching accrued captain incentives as paid so Captains screen and Payroll stay in sync.
  const incentiveRows = rows.filter((row) => row.staff && (row.incentive || 0) > 0);
  if (incentiveRows.length > 0) {
    const captains = await Captain.find({ user: { $in: incentiveRows.map((row) => row.staff) } })
      .select("_id user")
      .lean();
    const captainByUser = new Map(captains.map((c) => [String(c.user), c._id]));

    const byMonth = new Map();
    for (const row of incentiveRows) {
      const captainId = captainByUser.get(String(row.staff));
      if (!captainId) continue;
      if (!byMonth.has(row.month)) byMonth.set(row.month, []);
      byMonth.get(row.month).push(captainId);
    }

    for (const [month, captainIds] of byMonth) {
      const { start, end } = monthBounds(month);
      await CaptainIncentive.updateMany(
        { captain: { $in: captainIds }, status: "accrued", earnedAt: { $gte: start, $lt: end } },
        { $set: { status: "paid", settledAt: now, settledBy: { userId: req.user._id, name: req.user.name } } }
      );
    }
  }

  await writeAudit({
    req, action: "payroll.pay", entity: "Payroll", entityId: null,
    meta: `${rows.length} payslip(s), ₹${amount}`,
  });

  res.json({ paid: rows.length, amount });
}];
