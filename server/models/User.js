import "./base.js";

import mongoose from "mongoose";
import { ROLES } from "../config/constants.js";

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Globally unique: the login form asks for email and password only, so the
    // email has to identify the tenant as well as the person. A per-tenant
    // unique email would require the shop code on the login form as well.
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ROLES, default: "staff" },
    active: { type: Boolean, default: true },

    // Which outlets this person may see. Empty means "all of them", which is
    // what an owner gets; a cashier is pinned to one.
    outlets: [{ type: mongoose.Schema.Types.ObjectId, ref: "Outlet" }],
    defaultOutlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null },

    // Used as the starting point for a payroll run; editable per payslip.
    monthlySalary: { type: Number, default: 0, min: 0 },
  },
  { timestamps: true }
);

userSchema.methods.toSafeJSON = function () {
  return {
    _id: this._id,
    name: this.name,
    email: this.email,
    role: this.role,
    active: this.active,
    tenant: this.tenant,
    outlets: (this.outlets || []).map(String),
    defaultOutlet: this.defaultOutlet ? String(this.defaultOutlet) : null,
    monthlySalary: this.monthlySalary || 0,
    createdAt: this.createdAt,
  };
};

// Owners see the whole chain; managers, accounts and staff see every outlet
// unless explicitly restricted to `outlets`.
userSchema.methods.canSeeOutlet = function (outletId) {
  if (!outletId) return true;
  if (this.role === "owner") return true;
  if (!this.outlets || this.outlets.length === 0) return true;
  return this.outlets.some((id) => String(id) === String(outletId));
};

export default mongoose.model("User", userSchema);

