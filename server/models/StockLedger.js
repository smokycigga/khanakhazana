import "./base.js";

import mongoose from "mongoose";

import { STOCK_REASONS } from "../config/constants.js";

// Append-only. There is no update path and no delete path in the API: a stock
// balance is the sum of this collection, and an editable ledger explains
// nothing. A mistake is corrected by writing a compensating entry.
const stockLedgerSchema = new mongoose.Schema(
  {
    ingredient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ingredient",
      required: true,
      index: true,
    },

    // Signed: negative draws stock down. Never zero.
    delta: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => Number.isFinite(value) && value !== 0,
        message: "delta must be a non-zero number",
      },
    },

    reason: { type: String, enum: STOCK_REASONS, required: true },

    // What caused this row: "order" for automatic consumption, "manual" for a
    // counter adjustment, "wastage" for spoilage. refId points at the order or
    // document so a balance can be traced back to a cause.
    refType: { type: String, default: "" },
    refId: { type: mongoose.Schema.Types.ObjectId, default: null },

    // Snapshot of the balance immediately after this row was applied. Storing
    // it means the stock screen never has to replay the whole ledger.
    balanceAfter: { type: Number, required: true },

    note: { type: String, default: "", trim: true },
    by: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      name: { type: String, default: "system" },
    },
    at: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

stockLedgerSchema.index({ ingredient: 1, at: -1 });
stockLedgerSchema.index({ refType: 1, refId: 1 });

export default mongoose.model("StockLedger", stockLedgerSchema);
