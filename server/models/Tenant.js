import "./base.js";

import mongoose from "mongoose";

// A business. The root of everything: one owner account, one or more outlets,
// and a wall around every other business on the platform.
//
// Deliberately tenantless — a tenant cannot belong to a tenant.
const tenantSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Used in the storefront URL and on the login form, so it has to be stable.
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    ownerEmail: { type: String, lowercase: true, trim: true, default: "" },
    phone: { type: String, default: "" },

    plan: { type: String, enum: ["trial", "basic", "growth", "chain"], default: "trial" },
    active: { type: Boolean, default: true },
    trialEndsAt: { type: Date, default: null },

    // Guards against a tenant being deleted while it still holds documents.
    notes: { type: String, default: "" },
  },
  { timestamps: true, tenantless: true }
);

tenantSchema.index({ name: "text" });

export default mongoose.model("Tenant", tenantSchema);
