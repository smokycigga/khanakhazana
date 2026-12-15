import "./base.js";

import mongoose from "mongoose";

// Every outbound SMS and WhatsApp message, whether it succeeded or not.
//
// Without a log, "did the customer get their order confirmation?" is
// unanswerable, and a silently failing gateway looks identical to a quiet day.
const notificationLogSchema = new mongoose.Schema(
  {
    channel: { type: String, enum: ["sms", "whatsapp"], required: true },
    provider: { type: String, default: "" },
    to: { type: String, required: true },
    template: { type: String, default: "" },
    body: { type: String, default: "" },

    status: { type: String, enum: ["queued", "sent", "failed", "skipped"], default: "queued" },
    providerMessageId: { type: String, default: "" },
    error: { type: String, default: "" },

    order: { type: mongoose.Schema.Types.ObjectId, ref: "Order", default: null },
    orderNumber: { type: String, default: "" },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: "Customer", default: null },
  },
  { timestamps: true }
);

notificationLogSchema.index({ createdAt: -1 });
notificationLogSchema.index({ channel: 1, status: 1 });

export default mongoose.model("NotificationLog", notificationLogSchema);
