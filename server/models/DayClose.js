import "./base.js";

import mongoose from "mongoose";

// End-of-day cash-up. One document per business day per outlet.
//
// The point is the variance: expected cash from recorded payments against what
// was actually counted. Without that number a shortfall is invisible until it
// has been happening for months.
const dayCloseSchema = new mongoose.Schema(
  {
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null },
    businessDate: { type: String, required: true }, // YYYY-MM-DD, IST

    openingFloat: { type: Number, default: 0, min: 0 },
    expectedCash: { type: Number, default: 0 },
    countedCash: { type: Number, default: 0 },
    variance: { type: Number, default: 0 },

    byMethod: {
      cash: { type: Number, default: 0 },
      upi: { type: Number, default: 0 },
      card: { type: Number, default: 0 },
      razorpay: { type: Number, default: 0 },
      wallet: { type: Number, default: 0 },
      other: { type: Number, default: 0 },
    },

    orders: { type: Number, default: 0 },
    grossSales: { type: Number, default: 0 },
    discounts: { type: Number, default: 0 },
    refunds: { type: Number, default: 0 },
    expenses: { type: Number, default: 0 },
    netSales: { type: Number, default: 0 },

    notes: { type: String, default: "" },
    // A closed day is frozen: later edits must not silently change the books.
    locked: { type: Boolean, default: false },

    closedBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      name: { type: String, default: "" },
    },
  },
  { timestamps: true }
);

dayCloseSchema.index({ tenant: 1, outlet: 1, businessDate: 1 }, { unique: true });

export default mongoose.model("DayClose", dayCloseSchema);
