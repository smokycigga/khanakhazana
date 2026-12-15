import "./base.js";

import mongoose from "mongoose";

import { KOT_STATUSES } from "../config/constants.js";

// A kitchen order ticket: what one station has to make, for one order.
//
// Split by station rather than one chit per order because the bakery and the
// packaging bench work in parallel — a single ticket forces them to read past
// each other's items and is the usual cause of a missing item.
const kotLineSchema = new mongoose.Schema(
  {
    name: { type: String, required: true },
    variantName: { type: String, default: "" },
    quantity: { type: Number, required: true, min: 0 },
    notes: { type: String, default: "" },
  },
  { _id: false }
);

const kotSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", required: true, index: true },
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null, index: true },
    orderNumber: { type: String, default: "" },
    station: { type: String, default: "Kitchen", trim: true },

    // Printed on the chit so the kitchen knows where it is going without
    // reading the POS screen.
    tableLabel: { type: String, default: "" },
    captainName: { type: String, default: "" },
    orderType: { type: String, default: "" },

    lines: { type: [kotLineSchema], default: [] },
    status: { type: String, enum: KOT_STATUSES, default: "pending" },

    printedAt: { type: Date, default: null },
    bumpedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

kotSchema.index({ station: 1, status: 1, createdAt: 1 });

export default mongoose.model("Kot", kotSchema);
