import "./base.js";

import mongoose from "mongoose";
import { WALLET_TX_TYPES } from "../config/constants.js";

// Append-only, signed like the stock ledger: a negative delta spends.
const walletTransactionSchema = new mongoose.Schema(
  {
    wallet: { type: mongoose.Schema.Types.ObjectId, ref: "Wallet", required: true, index: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
    type: { type: String, enum: WALLET_TX_TYPES, required: true },

    // Signed: topup/refund positive, spend negative.
    delta: {
      type: Number,
      required: true,
      validate: { validator: (v) => Number.isFinite(v) && v !== 0, message: "delta must be non-zero" },
    },
    balanceAfter: { type: Number, required: true },

    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    orderNumber: { type: String, default: "" },
    note: { type: String, default: "" },
    by: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      name: { type: String, default: "system" },
    },
    at: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

walletTransactionSchema.index({ wallet: 1, at: -1 });

export default mongoose.model("WalletTransaction", walletTransactionSchema);
