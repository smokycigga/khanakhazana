import "./base.js";

import mongoose from "mongoose";

// What one sellable unit is made of.
//
// A recipe is scoped to (product, variant) because a 500g cake and a 1kg cake
// consume different amounts of the same ingredients. variantName "" is the
// base recipe and is used as the fallback when a variant has no recipe of its
// own — that way a product with five sizes does not need five near-identical
// recipes.
const recipeLineSchema = new mongoose.Schema(
  {
    ingredient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Ingredient",
      required: true,
    },
    qty: {
      type: Number,
      required: true,
      validate: {
        validator: (value) => Number.isFinite(value) && value > 0,
        message: "qty must be greater than zero",
      },
    },
  },
  { _id: false }
);

const recipeSchema = new mongoose.Schema(
  {
    product: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Product",
      required: true,
      index: true,
    },
    variantName: { type: String, default: "", trim: true },
    lines: { type: [recipeLineSchema], default: [] },

    // How many sellable units one run of this recipe produces. A recipe that
    // makes a tray of 12 brownies has yieldQty 12, so per-unit usage is
    // qty / yieldQty. Defaults to 1 for the normal case.
    yieldQty: {
      type: Number,
      default: 1,
      min: 0.001,
    },

    notes: { type: String, default: "" },
    active: { type: Boolean, default: true },
  },
  { timestamps: true }
);

// One recipe per product+variant. A second one would make deduction ambiguous.
recipeSchema.index({ product: 1, variantName: 1 }, { unique: true });

export default mongoose.model("Recipe", recipeSchema);
