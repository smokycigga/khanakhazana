import "./base.js";

import mongoose from "mongoose";

// A prepaid balance held against a customer. The balance is a cached sum of
// WalletTransaction; the ledger is the truth, exactly like stock.
const walletSchema = new mongoose.Schema(
  {
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", required: true },
    balance: { type: Number, default: 0 },
    currency: { type: String, default: "INR" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

walletSchema.index({ tenant: 1, customer: 1 }, { unique: true });

export default mongoose.model("Wallet", walletSchema);
