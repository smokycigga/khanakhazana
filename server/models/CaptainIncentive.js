import "./base.js";

import mongoose from "mongoose";

import { INCENTIVE_STATUSES } from "../config/constants.js";

// One row per (captain, order). Append-only in spirit: an incentive is earned
// once and then settled, never edited. The unique index is the thing that stops
// a replayed status transition from paying a captain twice.
const captainIncentiveSchema = new mongoose.Schema(
  {
    captain: { type: mongoose.Schema.Types.ObjectId, ref: "Captain", required: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true },
    orderNumber: { type: String, default: "" },

    // Net sales the incentive was computed on — after discount, before tax.
    // Tax is not the restaurant's money, so it must not pay commission.
    baseAmount: { type: Number, required: true, min: 0 },
    percent: { type: Number, default: 0, min: 0 },
    flat: { type: Number, default: 0, min: 0 },
    amount: { type: Number, required: true, min: 0 },

    status: { type: String, enum: INCENTIVE_STATUSES, default: "accrued" },
    earnedAt: { type: Date, default: Date.now },

    settledAt: { type: Date, default: null },
    settledBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      name: { type: String, default: "" },
    },
  },
  { timestamps: true }
);

captainIncentiveSchema.index({ captain: 1, order: 1 }, { unique: true });
captainIncentiveSchema.index({ captain: 1, status: 1, earnedAt: -1 });

export default mongoose.model("CaptainIncentive", captainIncentiveSchema);
