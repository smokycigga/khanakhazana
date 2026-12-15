import { z } from "zod";

import NotificationLog from "../models/NotificationLog.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { integrationStatus, sms as smsConfig, whatsapp as waConfig } from "../config/integrations.js";
import { sendMessage } from "../utils/messaging.js";

export const notificationStatus = [protect, requirePerm("settings:read"), async (req, res) => {
  res.json({ integrations: integrationStatus() });
}];

export const listNotifications = [protect, requirePerm("settings:read"), async (req, res) => {
  const filter = {};
  if (req.query.channel) {
    if (!["sms", "whatsapp"].includes(req.query.channel)) {
      return res.status(400).json({ message: "Invalid notification channel" });
    }
    filter.channel = req.query.channel;
  }
  if (req.query.status) {
    if (!["queued", "sent", "failed", "skipped"].includes(req.query.status)) {
      return res.status(400).json({ message: "Invalid notification status" });
    }
    filter.status = req.query.status;
  }

  const messages = await NotificationLog.find(filter).sort({ createdAt: -1 }).limit(200).lean();

  res.json({
    messages,
    summary: {
      sent: messages.filter((row) => row.status === "sent").length,
      failed: messages.filter((row) => row.status === "failed").length,
      skipped: messages.filter((row) => row.status === "skipped").length,
    },
  });
}];

const testSchema = z.object({
  channel: z.enum(["sms", "whatsapp"]),
  to: z.string().min(6).max(20),
  message: z.string().min(1).max(500).optional(),
});

// Proves the gateway is wired without waiting for a real order.
export const sendTestMessage = [protect, requirePerm("settings:write"), validate(testSchema), async (req, res) => {
  const result = await sendMessage({
    channel: req.body.channel,
    to: req.body.to,
    template: "test",
    message: req.body.message || "Test message from your POS. If you received this, the channel works.",
  });

  const config = req.body.channel === "whatsapp" ? waConfig() : smsConfig();
  // When the channel is intentionally running on the `log` provider, a skipped
  // send is expected dry-run behaviour rather than an upstream 502 failure.
  const status = result.ok || config.provider === "log" ? 200 : 502;
  res.status(status).json(result);
}];
