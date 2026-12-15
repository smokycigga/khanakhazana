import "./base.js";

import mongoose from "mongoose";

import { AGGREGATORS, SETTLEMENT_STATUSES } from "../config/constants.js";

// One payout line from an aggregator, matched against the order we recorded.
//
// The point of this collection is the variance fields: aggregators routinely
// deduct commission at a rate different from the agreed one, add "surge" or
// "packaging" charges, or drop orders from the payout sheet entirely. Unless
// those are recorded and compared, the loss is invisible.
const settlementLineSchema = new mongoose.Schema(
  {
    externalOrderId: { type: String, required: true },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    orderNumber: { type: String, default: "" },

    grossAmount: { type: Number, default: 0 },
    commission: { type: Number, default: 0 },
    netPayout: { type: Number, default: 0 },

    // What we expected, from the order and the configured commission rate.
    expectedCommission: { type: Number, default: 0 },
    expectedPayout: { type: Number, default: 0 },

    commissionVariance: { type: Number, default: 0 },
    payoutVariance: { type: Number, default: 0 },

    status: { type: String, enum: SETTLEMENT_STATUSES, default: "unmatched" },
    note: { type: String, default: "" },
  },
  { _id: false }
);

const settlementSchema = new mongoose.Schema(
  {
    provider: { type: String, enum: AGGREGATORS, required: true },
    periodFrom: { type: String, default: "" },
    periodTo: { type: String, default: "" },
    lines: { type: [settlementLineSchema], default: [] },

    totals: {
      orders: { type: Number, default: 0 },
      gross: { type: Number, default: 0 },
      commission: { type: Number, default: 0 },
      netPayout: { type: Number, default: 0 },
      commissionVariance: { type: Number, default: 0 },
      payoutVariance: { type: Number, default: 0 },
      unmatched: { type: Number, default: 0 },
      missingFromPayout: { type: Number, default: 0 },
    },

    importedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      name: { type: String, default: "" },
    },
  },
  { timestamps: true }
);

settlementSchema.index({ provider: 1, createdAt: -1 });

export default mongoose.model("AggregatorSettlement", settlementSchema);
