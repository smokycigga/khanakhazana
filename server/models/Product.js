import "./base.js";

import mongoose from "mongoose";
import {
  PRODUCT_AVAILABILITY,
  PRODUCT_ORDERABILITY,
  PRODUCT_STATUS,
} from "../config/constants.js";

const productSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true },
    sku: { type: String, trim: true, default: "" },
    category: { type: mongoose.Schema.Types.ObjectId, ref: "Category", required: true },
    shortDescription: { type: String, default: "" },
    description: { type: String, required: true },
    images: [String],
    basePrice: { type: Number, required: true, min: 0 },
    variants: [{ name: String, price: Number, b2bPrice: { type: Number, default: null } }],
    addOns: [{ name: String, price: Number }],
    availability: { type: String, enum: PRODUCT_AVAILABILITY, default: "active" },
    orderability: { type: String, enum: PRODUCT_ORDERABILITY, default: "online" },
    featured: { type: Boolean, default: false },
    tags: [String],
    prepTimeHours: { type: Number, default: 24 },
    // Which outlets sell this. Empty means every outlet, which is the common
    // case — one master menu, with the option to restrict a branch's items.
    outlets: [{ type: mongoose.Schema.Types.ObjectId, ref: "Outlet" }],
    // Which kitchen station cooks this. Drives KOT routing: one chit per
    // station instead of one chit the whole kitchen has to share.
    station: { type: String, default: "Kitchen", trim: true },
    // The item id this product carries on each aggregator's menu. Without it an
    // incoming Zomato/Swiggy order cannot be matched back to a product, and the
    // menu sync has nothing to key on.
    externalIds: {
      zomato: { type: String, default: "", trim: true },
      swiggy: { type: String, default: "", trim: true },
    },
    taxRate: { type: Number, default: null },
    // HSN / SAC code. Reported per line on GSTR-1; 9999 is the generic
    // "services" bucket when a shop has not classified its menu yet.
    hsn: { type: String, default: "", trim: true },
    costPrice: { type: Number, default: null },
    b2bPrice: { type: Number, default: null },
    internalNotes: { type: String, default: "" },
    status: { type: String, enum: PRODUCT_STATUS, default: "draft" },
    publishAt: { type: Date, default: null },
    seo: { title: String, description: String },
  },
  { timestamps: true }
);

productSchema.index({ tenant: 1, slug: 1 }, { unique: true });
productSchema.index({ name: "text", shortDescription: "text", tags: "text" });

export default mongoose.model("Product", productSchema);

