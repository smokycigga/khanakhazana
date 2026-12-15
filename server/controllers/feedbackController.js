import { z } from "zod";

import Feedback from "../models/Feedback.js";
import Order from "../models/Order.js";
import { FEEDBACK_CHANNELS } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { endOfIstDay, startOfIstDay } from "../utils/dates.js";
import { round2 } from "../utils/pricing.js";

const isValidYmd = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

const parseDateBound = (value, { endOfDay = false } = {}) => {
  if (typeof value !== "string" || !value.trim()) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    if (!isValidYmd(value)) return null;
    return endOfDay ? endOfIstDay(value) : startOfIstDay(value);
  }
  const dt = new Date(value);
  return Number.isNaN(dt.getTime()) ? null : dt;
};

// NPS is promoters (9-10) minus detractors (0-6), as a percentage of responses.
export const sentimentFor = (score) => {
  if (score == null) return null;
  if (score >= 9) return "promoter";
  if (score >= 7) return "passive";
  return "detractor";
};

export const npsFrom = (feedbacks = []) => {
  const scored = feedbacks.filter((row) => row.score != null);
  if (scored.length === 0) return { score: null, promoters: 0, passives: 0, detractors: 0, responses: 0 };

  const promoters = scored.filter((row) => row.score >= 9).length;
  const detractors = scored.filter((row) => row.score <= 6).length;
  const passives = scored.length - promoters - detractors;

  return {
    score: round2(((promoters - detractors) / scored.length) * 100),
    promoters,
    passives,
    detractors,
    responses: scored.length,
  };
};

const submitSchema = z.object({
  orderNumber: z.string().min(1).max(40),
  score: z.number().int().min(0).max(10).optional(),
  comment: z.string().max(2000).optional(),
  channel: z.enum(FEEDBACK_CHANNELS).optional(),
  ratings: z
    .object({
      food: z.number().int().min(1).max(5).nullable().optional(),
      service: z.number().int().min(1).max(5).nullable().optional(),
      ambience: z.number().int().min(1).max(5).nullable().optional(),
    })
    .optional(),
});

// Public: a guest taps a QR code and lands here with only an order number.
export const submitFeedback = [validate(submitSchema), async (req, res) => {
  const orderNumber = req.body.orderNumber.trim().toUpperCase();

  const order = await Order.findOne({ orderNumber })
    .select("orderNumber customer customerSnapshot outlet")
    .lean();
  if (!order) return res.status(404).json({ message: "We could not find that order" });

  const existing = await Feedback.findOne({ orderNumber });
  if (existing) {
    return res.status(409).json({ message: "Feedback for this order has already been recorded. Thank you!" });
  }

  let feedback;
  try {
    feedback = await Feedback.create({
      order: order._id,
      orderNumber,
      outlet: order.outlet || null,
      customer: order.customer || null,
      customerName: order.customerSnapshot?.name || "",
      score: req.body.score ?? null,
      sentiment: sentimentFor(req.body.score),
      comment: req.body.comment || "",
      channel: req.body.channel || "qr",
      ratings: req.body.ratings || {},
    });
  } catch (err) {
    if (err?.code === 11000) {
      return res.status(409).json({ message: "Feedback for this order has already been recorded. Thank you!" });
    }
    throw err;
  }

  // The guest gets a thank-you, not the internal record.
  res.status(201).json({ message: "Thank you for the feedback!", id: feedback._id });
}];

export const listFeedback = [protect, requirePerm("analytics:read"), async (req, res) => {
  const filter = {};
  if (req.query.sentiment) filter.sentiment = req.query.sentiment;
  if (req.query.channel) filter.channel = req.query.channel;

  const feedbacks = await Feedback.find(filter).sort({ createdAt: -1 }).limit(300).lean();
  res.json({ feedbacks, nps: npsFrom(feedbacks) });
}];

export const feedbackSummary = [protect, requirePerm("analytics:read"), async (req, res) => {
  let from = new Date(Date.now() - 30 * 864e5);
  let to = new Date();
  if (req.query.from) {
    from = parseDateBound(req.query.from);
    if (!from) return res.status(400).json({ message: "Invalid from date" });
  }
  if (req.query.to) {
    to = parseDateBound(req.query.to, { endOfDay: true });
    if (!to) return res.status(400).json({ message: "Invalid to date" });
  }

  const feedbacks = await Feedback.find({ createdAt: { $gte: from, $lte: to } })
    .sort({ createdAt: -1 })
    .lean();
  const nps = npsFrom(feedbacks);

  const average = (key) => {
    const values = feedbacks.map((row) => row.ratings?.[key]).filter((value) => value != null);
    if (values.length === 0) return null;
    return round2(values.reduce((sum, value) => sum + value, 0) / values.length);
  };

  res.json({
    from,
    to,
    nps,
    averages: { food: average("food"), service: average("service"), ambience: average("ambience") },
    // The comments worth reading first: unhappy guests who explained why.
    detractors: feedbacks
      .filter((row) => row.sentiment === "detractor" && row.comment)
      .slice(0, 20)
      .map((row) => ({ orderNumber: row.orderNumber, score: row.score, comment: row.comment, at: row.createdAt })),
  });
}];
