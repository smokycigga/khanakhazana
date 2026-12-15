import "./base.js";

import mongoose from "mongoose";
import { RESERVATION_STATUSES } from "../config/constants.js";

// A table booking. Separate from an order because a reservation exists before
// any food does, and most never become a bill at all.
const reservationSchema = new mongoose.Schema(
  {
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", default: null },
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },

    date: { type: String, required: true }, // YYYY-MM-DD, IST
    time: { type: String, required: true }, // HH:mm
    guests: { type: Number, required: true, min: 1 },
    tables: [{ type: mongoose.Schema.Types.ObjectId, ref: "Table" }],

    status: { type: String, enum: RESERVATION_STATUSES, default: "booked" },
    occasion: { type: String, default: "" },
    notes: { type: String, default: "" },
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
  },
  { timestamps: true }
);

reservationSchema.index({ tenant: 1, date: 1, time: 1 });
reservationSchema.index({ phone: 1 });

export default mongoose.model("Reservation", reservationSchema);
