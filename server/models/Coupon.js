import "./base.js";

import mongoose from "mongoose";
import { COUPON_APPLIES_TO, COUPON_TYPES } from "../config/constants.js";

// A discount code. Kept separate from the ad-hoc `discount` number on an order
// because a coupon has rules — a window, a minimum, a usage cap — and every use
// has to be countable so a "one per customer" offer can actually be enforced.
const couponSchema = new mongoose.Schema(
  {
    code: { type: String, required: true, uppercase: true, trim: true },
    description: { type: String, default: "" },

    type: { type: String, enum: COUPON_TYPES, default: "percent" },
    // percent -> value is a percentage; flat -> value is rupees off.
    value: { type: Number, required: true, min: 0 },
    maxDiscount: { type: Number, default: null, min: 0 },
    minOrderValue: { type: Number, default: 0, min: 0 },

    appliesTo: { type: String, enum: COUPON_APPLIES_TO, default: "all" },
    validFrom: { type: Date, default: null },
    validUntil: { type: Date, default: null },

    usageLimit: { type: Number, default: null, min: 1 },
    perCustomerLimit: { type: Number, default: null, min: 1 },
    usedCount: { type: Number, default: 0, min: 0 },

    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

couponSchema.index({ tenant: 1, code: 1 }, { unique: true });

export default mongoose.model("Coupon", couponSchema);
