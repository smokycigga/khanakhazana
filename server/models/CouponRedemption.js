import "./base.js";

import mongoose from "mongoose";

// One row per use. Separate from the coupon so "who used this, and on what"
// is answerable, and so a per-customer cap can be counted rather than guessed.
const couponRedemptionSchema = new mongoose.Schema(
  {
    coupon: { type: mongoose.Schema.Types.ObjectId, ref: "Coupon", required: true },
    code: { type: String, required: true, uppercase: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    orderNumber: { type: String, default: "" },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", default: null },
    phone: { type: String, default: "" },
    discount: { type: Number, required: true, min: 0 },
    at: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

couponRedemptionSchema.index({ tenant: 1, order: 1 }, { unique: true });
couponRedemptionSchema.index({ coupon: 1, at: -1 });

export default mongoose.model("CouponRedemption", couponRedemptionSchema);
