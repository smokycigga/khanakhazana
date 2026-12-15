import { currentTenantId } from "./base.js";

import mongoose from "mongoose";

const settingSchema = new mongoose.Schema(
  {
    // One settings document per tenant, so the unique key is (tenant, key).
    // A globally unique `key` would let the first business to save settings
    // lock every other business out of creating theirs.
    key: { type: String, default: "store" },
    store: {
      name: { type: String, default: "Demo" },
      tagline: { type: String, default: "Handcrafted cakes & bakes, made for your celebrations" },
      description: { type: String, default: "" },
      phone: { type: String, default: "" },
      email: { type: String, default: "" },
      whatsapp: { type: String, default: "" },
      instagram: { type: String, default: "" },
      address: { line1: String, city: String, pincode: String },
      hours: [{ days: String, open: String, close: String }],
    },
    currency: { type: String, default: "INR" },
    timezone: { type: String, default: "Asia/Kolkata" },
    tax: {
      enabled: { type: Boolean, default: false },
      // GST compliance. Without a GSTIN the GSTR-1 export is useless, so these
      // live next to the rate rather than in a separate integrations block.
      gstin: { type: String, default: "", trim: true },
      stateCode: { type: String, default: "", trim: true },
      rate: { type: Number, default: 0 },
      label: { type: String, default: "Tax" },
      inclusive: { type: Boolean, default: false },
    },
    delivery: {
      enabled: { type: Boolean, default: true },
      fee: { type: Number, default: 0 },
      freeOver: { type: Number, default: 0 },
      pincodes: [String],
      notes: { type: String, default: "" },
    },
    pickup: {
      slots: { type: [String], default: ["10:00 - 13:00", "17:00 - 20:00"] },
      cutoffHours: { type: Number, default: 12 },
    },
    paymentMethods: {
      online: {
        enabled: { type: Boolean, default: false },
        provider: { type: String, default: "razorpay" },
      },
      offline: { type: [String], default: ["upi", "cash"] },
    },
    invoice: {
      prefix: { type: String, default: "INV" },
    },
    // Who hears about a new order. The channel credentials live in the
    // environment (they are secrets); the recipients are editable here so the
    // address can change without a redeploy.
    alerts: {
      emails: { type: [String], default: [] },
    },

    // Aggregator channels. `secret` is the shared key used to verify the
    // webhook signature — without it an order can be forged by anyone who
    // guesses the endpoint, so ingestion refuses to run when it is blank.
    integrations: {
      zomato: {
        enabled: { type: Boolean, default: false },
        storeId: { type: String, default: "" },
        secret: { type: String, default: "" },
        commissionPercent: { type: Number, default: 0, min: 0, max: 100 },
        pushUrl: { type: String, default: "" },
      },
      swiggy: {
        enabled: { type: Boolean, default: false },
        storeId: { type: String, default: "" },
        secret: { type: String, default: "" },
        commissionPercent: { type: Number, default: 0, min: 0, max: 100 },
        pushUrl: { type: String, default: "" },
      },
    },
    loyalty: {
      enabled: { type: Boolean, default: true },
      earnPerRupee: { type: Number, default: 0.01, min: 0 },
      redemptionValue: { type: Number, default: 1, min: 0 },
      minRedeem: { type: Number, default: 100, min: 0 },
      tierThresholds: {
        type: [{
          name: { type: String, required: true, trim: true, lowercase: true },
          minPoints: { type: Number, required: true, min: 0 },
          _id: false,
        }],
        default: [
          { name: "bronze", minPoints: 0 },
          { name: "silver", minPoints: 500 },
          { name: "gold", minPoints: 1500 },
        ],
      },
    },
  },
  { timestamps: true }
);

// The unique constraint is per tenant. The tenant field itself is added and
// populated by the tenancy plugin, and the read below is scoped by it too — so
// each business gets its own settings document without this code knowing about
// tenancy at all.
settingSchema.index({ tenant: 1, key: 1 }, { unique: true });

const NO_TENANT = "000000000000000000000000";

settingSchema.statics.getSettings = async function () {
  // Unresolved multi-tenant requests run under NO_TENANT; return in-memory
  // defaults instead of writing phantom documents to the database.
  if (currentTenantId() === NO_TENANT) {
    return new this({ key: "store" });
  }
  let settings = await this.findOne({ key: "store" });
  if (!settings) {
    settings = await this.create({ key: "store" });
  }
  return settings;
};

export default mongoose.model("Setting", settingSchema);

