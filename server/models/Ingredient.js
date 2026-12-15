import "./base.js";

import mongoose from "mongoose";

import { INGREDIENT_UNITS } from "../config/constants.js";

// A raw material, not a sellable product. Products have recipes; recipes point
// at ingredients; confirming an order draws these down.
const ingredientSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    sku: { type: String, trim: true, default: "" },
    unit: { type: String, enum: INGREDIENT_UNITS, default: "g" },

    // Cost of one `unit`. Kept as a plain number rather than derived from
    // purchase history: purchases are recorded ad hoc, and a bakery owner
    // knows what a kilo of butter cost them.
    costPerUnit: { type: Number, default: 0, min: 0 },

    // Deliberately NOT min: 0. Stock goes negative when goods are used before
    // the purchase is recorded, and a negative balance is the honest signal
    // that something was never entered. Clamping it to zero would hide that.
    currentStock: { type: Number, default: 0 },

    reorderLevel: { type: Number, default: 0, min: 0 },
    supplier: { type: String, trim: true, default: "" },
    notes: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

ingredientSchema.index({ tenant: 1, name: 1 }, { unique: true });
ingredientSchema.index({ name: "text", sku: "text" });

// Value of the stock on hand, in rupees. Rounded to paise.
ingredientSchema.virtual("stockValue").get(function stockValue() {
  return Math.round((this.currentStock || 0) * (this.costPerUnit || 0) * 100) / 100;
});

ingredientSchema.set("toJSON", { virtuals: true });
ingredientSchema.set("toObject", { virtuals: true });

export default mongoose.model("Ingredient", ingredientSchema);
