import "./base.js";

import mongoose from "mongoose";

const categorySchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true },
    description: { type: String, default: "" },
    order: { type: Number, default: 0 },
    active: { type: Boolean, default: true },
    image: { type: String, default: "" },
  },
  { timestamps: true }
);

categorySchema.index({ tenant: 1, slug: 1 }, { unique: true });

export default mongoose.model("Category", categorySchema);

