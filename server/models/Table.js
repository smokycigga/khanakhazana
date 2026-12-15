import "./base.js";

import mongoose from "mongoose";

import { TABLE_STATUSES } from "../config/constants.js";

// A physical table. The table does not own the bill — the order does — because
// two tables can be pushed together onto one tab, and a tab can move tables.
// currentOrder is a pointer for the floor screen only; the order is the truth.
const tableSchema = new mongoose.Schema(
  {
    // Unique per outlet, not globally: every branch has a "T1".
    name: { type: String, required: true, trim: true },
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null, index: true },
    area: { type: String, default: "Main", trim: true },
    seats: { type: Number, default: 4, min: 1 },
    status: { type: String, enum: TABLE_STATUSES, default: "free" },
    currentOrder: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Order",
      default: null,
    },
    // Free-text so a floor plan can be described without a diagram editor.
    // Opaque token behind the table QR. Guessing it is the only way in, so it
    // is random and long; the table id is never exposed to a guest.
    qrToken: { type: String, default: "", index: true },
    note: { type: String, default: "" },
    order: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

tableSchema.index({ area: 1, order: 1 });
// A branch cannot have two "T1"s, but every branch can have one.
tableSchema.index({ tenant: 1, outlet: 1, name: 1 }, { unique: true });

export default mongoose.model("Table", tableSchema);
