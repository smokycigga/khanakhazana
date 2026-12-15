import "./base.js";

import mongoose from "mongoose";

// A captain is floor staff who takes orders and owns a tab.
//
// Deliberately a separate collection rather than a flag on User: most bakeries
// and small restaurants have captains who never log in, and forcing a login
// account for each one is how this feature ends up unused. The optional `user`
// link is for the day they do get a login.
const captainSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    code: { type: String, trim: true, default: "" },
    phone: { type: String, trim: true, default: "" },

    user: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },

    // Incentive is expressed both ways because both are used in practice:
    // a percentage of net sales rewards bigger bills, a flat amount per order
    // rewards table turns. Both are applied when set.
    incentivePercent: { type: Number, default: 0, min: 0, max: 100 },
    incentiveFlat: { type: Number, default: 0, min: 0 },

    active: { type: Boolean, default: true },
    notes: { type: String, default: "" },
  },
  { timestamps: true }
);

captainSchema.index({ name: 1 });
// A unique index on `code` cannot be expressed as a partial index — Mongo does
// not support $ne inside partialFilterExpression — and a plain unique index
// would collide on every captain without a code. Uniqueness of a non-empty code
// is therefore enforced in the controller.

export default mongoose.model("Captain", captainSchema);
