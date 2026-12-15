import { round2 } from "./pricing.js";

// ---------------------------------------------------------------------------
// Coupon evaluation.
//
// Pure, so the rules that decide a discount can be tested without a database.
// Every rejection returns a message written for the cashier's screen, not for a
// log file.
// ---------------------------------------------------------------------------

/**
 * @returns {{ ok: true, discount: number } | { ok: false, reason: string }}
 */
export const evaluateCoupon = (
  coupon,
  { subtotal = 0, orderType = "takeaway", now = new Date(), usedByCustomer = 0, usedTotal = 0 } = {}
) => {
  if (!coupon) return { ok: false, reason: "Coupon not found" };
  if (!coupon.active) return { ok: false, reason: "This coupon is no longer active" };

  if (coupon.validFrom && now < new Date(coupon.validFrom)) {
    return { ok: false, reason: "This coupon is not active yet" };
  }
  if (coupon.validUntil && now > new Date(coupon.validUntil)) {
    return { ok: false, reason: "This coupon has expired" };
  }

  if (coupon.appliesTo && coupon.appliesTo !== "all" && coupon.appliesTo !== orderType) {
    return { ok: false, reason: `Valid only for ${String(coupon.appliesTo).replace("_", " ")} orders` };
  }

  const bill = round2(Number(subtotal) || 0);
  if (coupon.minOrderValue && bill < Number(coupon.minOrderValue)) {
    return { ok: false, reason: `Minimum bill of ₹${coupon.minOrderValue} required` };
  }

  if (coupon.usageLimit != null && usedTotal >= coupon.usageLimit) {
    return { ok: false, reason: "This coupon has reached its usage limit" };
  }
  if (coupon.perCustomerLimit != null && usedByCustomer >= coupon.perCustomerLimit) {
    return { ok: false, reason: "You have already used this coupon" };
  }

  const raw = coupon.type === "percent" ? (bill * Number(coupon.value || 0)) / 100 : Number(coupon.value || 0);

  // A percentage coupon must never exceed the bill, and a cap keeps a 50% offer
  // from becoming a giveaway on a large catering order.
  const capped = coupon.maxDiscount != null ? Math.min(raw, Number(coupon.maxDiscount) || 0) : raw;
  const discount = round2(Math.min(Math.max(0, capped), bill));

  if (discount <= 0) {
    return { ok: false, reason: "This coupon does not apply to this bill" };
  }

  return { ok: true, discount };
};

/** Wallet balance changes are signed; this keeps the sign convention in one place. */
export const walletDelta = (type, amount) => {
  const value = round2(Math.abs(Number(amount) || 0));
  return ["topup", "refund"].includes(type) ? value : -value;
};
