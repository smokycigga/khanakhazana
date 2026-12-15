import { z } from "zod";

import Coupon from "../models/Coupon.js";
import CouponRedemption from "../models/CouponRedemption.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";
import Customer from "../models/Customer.js";
import Order from "../models/Order.js";
import { COUPON_APPLIES_TO, COUPON_TYPES, WALLET_TX_TYPES } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { round2 } from "../utils/pricing.js";
import { evaluateCoupon, walletDelta } from "../utils/promo.js";
import { normalizePhone } from "../utils/misc.js";

const objectIdSchema = z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

// ---------------------------------------------------------------------------
// Coupons
// ---------------------------------------------------------------------------

const couponSchema = z.object({
  code: z.string().min(2).max(30),
  description: z.string().max(200).optional(),
  type: z.enum(COUPON_TYPES),
  value: z.number().min(0),
  maxDiscount: z.number().min(0).nullable().optional(),
  minOrderValue: z.number().min(0).optional(),
  appliesTo: z.enum(COUPON_APPLIES_TO).optional(),
  validFrom: z.string().nullable().optional(),
  validUntil: z.string().nullable().optional(),
  usageLimit: z.number().int().min(1).nullable().optional(),
  perCustomerLimit: z.number().int().min(1).nullable().optional(),
  active: z.boolean().optional(),
});

export const listCoupons = [protect, requirePerm("finance:read"), async (req, res) => {
  const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
  const now = new Date();

  res.json({
    coupons: coupons.map((coupon) => {
      const expired = coupon.validUntil && new Date(coupon.validUntil) < now;
      const exhausted = coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit;
      return { ...coupon, state: !coupon.active ? "inactive" : expired ? "expired" : exhausted ? "exhausted" : "live" };
    }),
  });
}];

export const createCoupon = [protect, requirePerm("finance:write"), validate(couponSchema), async (req, res) => {
  const code = req.body.code.trim().toUpperCase();
  if (await Coupon.exists({ code })) {
    return res.status(409).json({ message: "A coupon with this code already exists" });
  }

  const coupon = await Coupon.create({
    ...req.body,
    code,
    validFrom: req.body.validFrom ? new Date(req.body.validFrom) : null,
    validUntil: req.body.validUntil ? new Date(req.body.validUntil) : null,
  });

  await writeAudit({ req, action: "coupon.create", entity: "Coupon", entityId: coupon._id, meta: coupon.code });
  res.status(201).json({ coupon });
}];

export const updateCoupon = [protect, requirePerm("finance:write"), validate(couponSchema.partial()), async (req, res) => {
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) return res.status(404).json({ message: "Coupon not found" });

  const before = coupon.toObject();
  if (req.body.code) {
    const code = req.body.code.trim().toUpperCase();
    const dup = await Coupon.exists({ code, _id: { $ne: coupon._id } });
    if (dup) {
      return res.status(409).json({ message: "A coupon with this code already exists" });
    }
    req.body.code = code;
  }

  Object.assign(coupon, req.body);
  if (req.body.validFrom !== undefined) coupon.validFrom = req.body.validFrom ? new Date(req.body.validFrom) : null;
  if (req.body.validUntil !== undefined) coupon.validUntil = req.body.validUntil ? new Date(req.body.validUntil) : null;
  try {
    await coupon.save();
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ message: "A coupon with this code already exists" });
    }
    throw err;
  }

  await writeAudit({
    req, action: "coupon.update", entity: "Coupon", entityId: coupon._id,
    before, after: coupon.toObject(), fields: ["code", "value", "maxDiscount", "minOrderValue", "validFrom", "validUntil", "usageLimit", "active"],
  });
  res.json({ coupon });
}];

export const removeCoupon = [protect, requirePerm("finance:write"), async (req, res) => {
  const coupon = await Coupon.findById(req.params.id);
  if (!coupon) return res.status(404).json({ message: "Coupon not found" });

  const used = await CouponRedemption.exists({ coupon: coupon._id });
  if (used) {
    coupon.active = false;
    await coupon.save();
    await writeAudit({ req, action: "coupon.archive", entity: "Coupon", entityId: coupon._id });
    return res.json({ coupon, archived: true, message: "Coupon has been used, so it was deactivated instead of deleted" });
  }

  await coupon.deleteOne();
  await writeAudit({ req, action: "coupon.delete", entity: "Coupon", entityId: coupon._id });
  res.json({ message: "Coupon deleted" });
}];

const checkSchema = z.object({
  code: z.string().min(1),
  subtotal: z.number().min(0),
  orderType: z.enum(["dine_in", "takeaway", "delivery"]).optional(),
  phone: z.string().optional(),
  customerId: objectIdSchema.optional(),
});

// Used by the counter before the bill is raised, so the cashier sees the
// discount without committing anything.
export const checkCoupon = [protect, requirePerm("pos:operate"), validate(checkSchema), async (req, res) => {
  const coupon = await Coupon.findOne({ code: req.body.code.trim().toUpperCase() }).lean();
  if (!coupon) return res.status(404).json({ message: "Coupon not found" });

  const phone = req.body.phone ? normalizePhone(req.body.phone) : "";
  const customerCriteria = [];
  if (req.body.customerId) customerCriteria.push({ customer: req.body.customerId });
  if (phone) customerCriteria.push({ phone });

  const [usedTotal, usedByCustomer] = await Promise.all([
    CouponRedemption.countDocuments({ coupon: coupon._id }),
    customerCriteria.length
      ? CouponRedemption.countDocuments({
          coupon: coupon._id,
          ...(customerCriteria.length === 1 ? customerCriteria[0] : { $or: customerCriteria }),
        })
      : Promise.resolve(0),
  ]);

  const result = evaluateCoupon(coupon, {
    subtotal: req.body.subtotal,
    orderType: req.body.orderType || "takeaway",
    usedTotal,
    usedByCustomer,
  });

  if (!result.ok) return res.status(400).json({ message: result.reason });

  res.json({ code: coupon.code, discount: result.discount, description: coupon.description || "" });
}];

// ---------------------------------------------------------------------------
// Prepaid wallet
// ---------------------------------------------------------------------------

export const getWallet = [protect, requirePerm("finance:read"), async (req, res) => {
  const wallet = await Wallet.findOne({ customer: req.params.customerId }).lean();
  const transactions = wallet
    ? await WalletTransaction.find({ wallet: wallet._id }).sort({ at: -1 }).limit(100).lean()
    : [];

  res.json({ wallet: wallet || { balance: 0 }, transactions });
}];

const topupSchema = z.object({
  customerId: objectIdSchema,
  amount: z.number().min(1),
  method: z.enum(["cash", "upi", "card", "razorpay", "adjustment"]).optional(),
  note: z.string().max(300).optional(),
});

export const topUpWallet = [protect, requirePerm("finance:write"), validate(topupSchema), async (req, res) => {
  const customer = await Customer.findById(req.body.customerId);
  if (!customer) return res.status(404).json({ message: "Customer not found" });

  const amount = round2(req.body.amount);

  let wallet;
  try {
    wallet = await Wallet.findOneAndUpdate(
      { customer: customer._id, active: { $ne: false } },
      { $setOnInsert: { customer: customer._id, currency: "INR", active: true }, $inc: { balance: amount } },
      { new: true, upsert: true }
    );
  } catch (err) {
    if (err?.code !== 11000) throw err;
    // Either a concurrent insert won the race, or an existing wallet is inactive.
    wallet = await Wallet.findOneAndUpdate(
      { customer: customer._id, active: { $ne: false } },
      { $inc: { balance: amount } },
      { new: true }
    );
  }

  if (!wallet) {
    return res.status(400).json({ message: "This wallet is inactive" });
  }

  const balanceAfter = round2(wallet.balance);

  const entry = await WalletTransaction.create({
    wallet: wallet._id,
    customer: customer._id,
    type: "topup",
    delta: amount,
    balanceAfter,
    note: req.body.note || `Top-up via ${req.body.method || "cash"}`,
    by: { userId: req.user._id, name: req.user.name },
  });

  await writeAudit({
    req, action: "wallet.topup", entity: "Wallet", entityId: wallet._id,
    meta: `₹${amount} for ${customer.name}`,
  });

  res.status(201).json({ wallet, entry });
}];

const spendSchema = z.object({
  customerId: objectIdSchema,
  amount: z.number().min(0.01),
  orderId: objectIdSchema.optional(),
  note: z.string().max(300).optional(),
});

export const spendWallet = [protect, requirePerm("finance:write"), validate(spendSchema), async (req, res) => {
  const amount = round2(req.body.amount);

  let orderNumber = "";
  if (req.body.orderId) {
    const order = await Order.findById(req.body.orderId).select("orderNumber customer").lean();
    if (!order) return res.status(404).json({ message: "Order not found" });
    if (String(order.customer || "") !== String(req.body.customerId)) {
      return res.status(400).json({ message: "Order does not belong to this customer" });
    }
    orderNumber = order.orderNumber || "";
  }

  const wallet = await Wallet.findOneAndUpdate(
    { customer: req.body.customerId, active: { $ne: false }, balance: { $gte: amount } },
    { $inc: { balance: -amount } },
    { new: true }
  );

  if (!wallet) {
    const existing = await Wallet.findOne({ customer: req.body.customerId }).lean();
    if (!existing) return res.status(404).json({ message: "This customer has no wallet" });
    if (existing.active === false) return res.status(400).json({ message: "This wallet is inactive" });
    return res.status(400).json({
      message: `Insufficient wallet balance. Available ₹${round2(existing.balance)}`,
    });
  }

  const balanceAfter = round2(wallet.balance);

  const entry = await WalletTransaction.create({
    wallet: wallet._id,
    customer: wallet.customer,
    type: "spend",
    delta: walletDelta("spend", amount),
    balanceAfter,
    order: req.body.orderId || null,
    orderNumber,
    note: req.body.note || "Paid from wallet",
    by: { userId: req.user._id, name: req.user.name },
  });

  await writeAudit({
    req, action: "wallet.spend", entity: "Wallet", entityId: wallet._id,
    meta: `₹${amount}${orderNumber ? ` on ${orderNumber}` : ""}`,
  });

  res.json({ wallet, entry });
}];

export const listWallets = [protect, requirePerm("finance:read"), async (req, res) => {
  const [wallets, summary] = await Promise.all([
    Wallet.find({ balance: { $ne: 0 } })
      .sort({ balance: -1 })
      .limit(200)
      .populate("customer", "name phone")
      .lean(),
    Wallet.aggregate([
      { $match: { balance: { $ne: 0 } } },
      { $group: { _id: null, total: { $sum: "$balance" } } },
    ]),
  ]);

  res.json({
    wallets,
    totalLiability: round2(summary[0]?.total || 0),
  });
}];
