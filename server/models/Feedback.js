import "./base.js";

import mongoose from "mongoose";
import { FEEDBACK_CHANNELS, FEEDBACK_SENTIMENT } from "../config/constants.js";

// Guest feedback and NPS. Collected by QR, SMS or at the counter, so it has to
// work without a login and be tied to an order number.
const feedbackSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    orderNumber: { type: String, default: "", index: true },
    outlet: { type: mongoose.Schema.Types.ObjectId, ref: "Outlet", default: null },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", default: null },
    customerName: { type: String, default: "" },

    // 0-10, the standard NPS question.
    score: { type: Number, min: 0, max: 10, default: null },
    sentiment: { type: String, enum: FEEDBACK_SENTIMENT, default: null },
    comment: { type: String, default: "", maxlength: 2000 },
    channel: { type: String, enum: FEEDBACK_CHANNELS, default: "qr" },

    // Rating the individual things a guest actually notices.
    ratings: {
      food: { type: Number, min: 1, max: 5, default: null },
      service: { type: Number, min: 1, max: 5, default: null },
      ambience: { type: Number, min: 1, max: 5, default: null },
    },

    respondedAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

feedbackSchema.index({ tenant: 1, orderNumber: 1 }, { unique: true });
feedbackSchema.index({ createdAt: -1 });

export default mongoose.model("Feedback", feedbackSchema);
