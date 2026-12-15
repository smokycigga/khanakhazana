import "./base.js";

import mongoose from "mongoose";

// A restaurant / branch belonging to a tenant.
//
// One owner commonly runs several outlets. The tenant is the wall between
// businesses; the outlet is the shelf inside it. Operational documents (orders,
// tables, tickets, invoices) carry an outlet so a chain can separate its
// numbers, while shared things (customers, catalogue) live at tenant level and
// are visible from every outlet — which is what "sync across restaurants"
// actually means in practice.
const outletSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true, default: "" },
    address: { line1: String, city: String, pincode: String },
    phone: { type: String, default: "" },

    // The outlet a user lands in when they log in without choosing one.
    isDefault: { type: Boolean, default: false },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

outletSchema.index({ tenant: 1, name: 1 });

export default mongoose.model("Outlet", outletSchema);
