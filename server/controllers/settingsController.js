import { z } from "zod";
import Setting from "../models/Setting.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { writeAudit } from "../utils/audit.js";
import { alertRecipients, channelStatus, sendTestAlert } from "../utils/notify.js";

// Public subset — powers checkout rules, store info and the menu header.
export const publicSettings = async (req, res) => {
  const s = await Setting.getSettings();
  res.json({
    store: s.store,
    currency: s.currency,
    timezone: s.timezone,
    tax: s.tax,
    delivery: s.delivery,
    pickup: s.pickup,
    paymentMethods: s.paymentMethods,
  });
};

const EDITABLE_FIELDS = ["store", "tax", "delivery", "pickup", "paymentMethods", "invoice", "loyalty", "alerts", "integrations"];

export const getSettings = [protect, requirePerm("settings:read"), async (req, res) => {
  const s = await Setting.getSettings();
  const settings = s.toObject();
  // Webhook secrets are only needed by the owner; omit them for other roles.
  if (req.user.role !== "owner" && settings.integrations) {
    for (const provider of ["zomato", "swiggy"]) {
      if (settings.integrations[provider]) {
        const { secret: _secret, ...safeProvider } = settings.integrations[provider];
        settings.integrations[provider] = safeProvider;
      }
    }
  }
  res.json({ settings });
}];

// What the Settings screen needs to explain itself: which channels are live,
// who would receive an order email, and what is still missing for the rest.
export const alertSettings = [protect, requirePerm("settings:read"), async (req, res) => {
  res.json({
    channels: channelStatus(),
    recipients: await alertRecipients(),
  });
}];

// Sends a real alert through every configured channel. Owner-only because it
// can put a message on someone's phone.
export const testAlert = [protect, requirePerm("settings:write"), async (req, res) => {
  const results = await sendTestAlert();
  const delivered = results.filter((result) => result.ok);
  res.json({
    results,
    delivered: delivered.map((result) => result.channel),
    ok: delivered.length > 0,
  });
}];

// Settings are written straight onto the document, and the schema has no range
// validators on the numbers — so a typo was accepted silently. Entering -18 for
// the tax rate made every order total come out below its subtotal (a ₹400 order
// billed ₹200), and nothing anywhere complained. These are the fields that move
// money; anything outside the range is rejected with a message the person who
// typed it can act on.
const NUMBER_RULES = [
  ["tax.rate", 0, 100, "Tax rate must be between 0 and 100%"],
  ["delivery.fee", 0, 100000, "Delivery fee cannot be negative"],
  ["delivery.freeOver", 0, 1000000, "Free-delivery threshold cannot be negative"],
  ["pickup.cutoffHours", 0, 720, "Pickup notice must be between 0 and 720 hours"],
  ["loyalty.earnPerRupee", 0, 1000, "Points per rupee must be between 0 and 1000"],
  ["loyalty.redemptionValue", 0, 100000, "Point value cannot be negative"],
  ["loyalty.minRedeem", 0, 10000000, "Minimum redemption cannot be negative"],
  ["integrations.zomato.commissionPercent", 0, 100, "Zomato commission must be between 0 and 100%"],
  ["integrations.swiggy.commissionPercent", 0, 100, "Swiggy commission must be between 0 and 100%"],
];

const at = (body, path) =>
  path.split(".").reduce((node, key) => (node == null ? undefined : node[key]), body);

const isHttpUrl = (value) => /^https?:\/\/.+/i.test(String(value).trim());

const aggregatorConfigSchema = z
  .object({
    enabled: z.boolean().optional(),
    storeId: z.string().trim().max(120).optional(),
    secret: z.string().max(256).optional(),
    commissionPercent: z.number().min(0).max(100).optional(),
    pushUrl: z.string().trim().max(500).optional(),
  })
  .optional();

const updateSettingsSchema = z.object({
  store: z
    .object({
      name: z.string().trim().min(1).max(120).optional(),
      tagline: z.string().max(240).optional(),
      description: z.string().max(2000).optional(),
      phone: z.string().max(40).optional(),
      email: z.string().max(120).optional(),
      whatsapp: z.string().max(40).optional(),
      instagram: z.string().max(120).optional(),
      address: z
        .object({
          line1: z.string().max(240).optional(),
          city: z.string().max(120).optional(),
          pincode: z.string().max(20).optional(),
        })
        .optional(),
      hours: z
        .array(
          z.object({
            days: z.string().max(80).optional(),
            open: z.string().max(20).optional(),
            close: z.string().max(20).optional(),
          })
        )
        .optional(),
    })
    .optional(),
  tax: z
    .object({
      enabled: z.boolean().optional(),
      gstin: z.string().trim().max(30).optional(),
      stateCode: z.string().trim().max(10).optional(),
      rate: z.number().min(0).max(100).optional(),
      label: z.string().max(40).optional(),
      inclusive: z.boolean().optional(),
    })
    .optional(),
  delivery: z
    .object({
      enabled: z.boolean().optional(),
      fee: z.number().min(0).max(100000).optional(),
      freeOver: z.number().min(0).max(1000000).optional(),
      pincodes: z.array(z.string().trim().max(20)).optional(),
      notes: z.string().max(500).optional(),
    })
    .optional(),
  pickup: z
    .object({
      slots: z.array(z.string().trim().max(80)).optional(),
      cutoffHours: z.number().min(0).max(720).optional(),
    })
    .optional(),
  paymentMethods: z
    .object({
      online: z
        .object({
          enabled: z.boolean().optional(),
          provider: z.string().max(40).optional(),
        })
        .optional(),
      offline: z.array(z.string().trim().max(40)).optional(),
    })
    .optional(),
  invoice: z
    .object({
      prefix: z.string().trim().min(1).max(20).optional(),
    })
    .optional(),
  alerts: z
    .object({
      emails: z.array(z.string().trim().email()).optional(),
    })
    .optional(),
  integrations: z
    .object({
      zomato: aggregatorConfigSchema,
      swiggy: aggregatorConfigSchema,
    })
    .optional(),
  loyalty: z
    .object({
      enabled: z.boolean().optional(),
      earnPerRupee: z.number().min(0).max(1000).optional(),
      redemptionValue: z.number().min(0).max(100000).optional(),
      minRedeem: z.number().min(0).max(10000000).optional(),
      tierThresholds: z
        .array(
          z.object({
            name: z.string().trim().min(1).max(40),
            minPoints: z.number().min(0),
          })
        )
        .optional(),
    })
    .optional(),
});

const validateSettings = (body) => {
  for (const [path, min, max, message] of NUMBER_RULES) {
    const value = at(body, path);
    if (value == null) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return `${message} — enter a number`;
    }
    if (value < min || value > max) return message;
  }
  for (const provider of ["zomato", "swiggy"]) {
    const pushUrl = body?.integrations?.[provider]?.pushUrl;
    if (pushUrl != null && String(pushUrl).trim() !== "" && !isHttpUrl(pushUrl)) {
      return `${provider[0].toUpperCase()}${provider.slice(1)} pushUrl must start with http:// or https://`;
    }
  }
  return null;
};

const isPlainObject = (value) =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value) && !(value instanceof Date);

const mergePlain = (target, source) => {
  const merged = isPlainObject(target) ? { ...target } : {};
  for (const [key, value] of Object.entries(source)) {
    if (key === "__proto__" || key === "constructor" || key === "prototype") continue;
    if (value === undefined) continue;
    merged[key] =
      isPlainObject(value) && isPlainObject(merged[key]) ? mergePlain(merged[key], value) : value;
  }
  return merged;
};

export const updateSettings = [protect, requirePerm("settings:write"), async (req, res) => {
  const problem = validateSettings(req.body);
  if (problem) return res.status(400).json({ message: problem });

  const parsed = updateSettingsSchema.safeParse(req.body || {});
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path?.join(".") || "settings";
    return res.status(400).json({ message: `Invalid ${path}: ${issue?.message || "invalid value"}` });
  }

  const s = await Setting.getSettings();
  const before = s.toObject();

  // Deep-merge partial nested objects so updating e.g. integrations.zomato or
  // tax.rate does not wipe sibling keys such as integrations.swiggy or tax.gstin.
  for (const field of EDITABLE_FIELDS) {
    if (parsed.data[field] !== undefined) {
      const current = s[field]?.toObject ? s[field].toObject() : s[field];
      s[field] = mergePlain(current, parsed.data[field]);
    }
  }
  await s.save();

  await writeAudit({
    req,
    action: "settings.update",
    entity: "Setting",
    entityId: s._id,
    before,
    after: s.toObject(),
    fields: EDITABLE_FIELDS,
  });

  res.json({ settings: s });
}];

