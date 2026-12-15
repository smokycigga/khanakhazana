import "./base.js";

import mongoose from "mongoose";

// One payslip line per person per month.
//
// Incentives are pulled from the captain incentive ledger rather than typed in,
// so a captain cannot be paid commission twice — once through the incentive
// screen and again through payroll.
const payrollSchema = new mongoose.Schema(
  {
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null },
    staff: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    name: { type: String, required: true, trim: true },
    month: { type: String, required: true }, // YYYY-MM

    baseSalary: { type: Number, default: 0, min: 0 },
    incentive: { type: Number, default: 0, min: 0 },
    deductions: { type: Number, default: 0, min: 0 },
    advance: { type: Number, default: 0, min: 0 },
    netPay: { type: Number, default: 0 },

    status: { type: String, enum: ["draft", "paid"], default: "draft" },
    paidAt: { type: Date, default: null },
    paidBy: {
      userId: { type: mongoose.Schema.Types.ObjectId, ref: "User" },
      name: { type: String, default: "" },
    },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);

payrollSchema.index({ tenant: 1, month: 1, staff: 1 }, { unique: true });

export default mongoose.model("Payroll", payrollSchema);
