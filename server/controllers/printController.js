import { z } from "zod";

import Order from "../models/Order.js";
import Kot from "../models/Kot.js";
import Setting from "../models/Setting.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { printer as printerConfig } from "../config/integrations.js";
import { escPosBase64, kotLines, receiptLines, widthFor } from "../utils/escpos.js";

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

const dateLabel = (value = new Date()) =>
  new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  }).format(new Date(value));

const storeFor = async () => {
  const settings = await Setting.getSettings();
  return {
    name: settings.store?.name || "Receipt",
    address: [settings.store?.address?.line1, settings.store?.address?.city].filter(Boolean).join(", "),
    phone: settings.store?.phone || "",
    gstin: settings.tax?.gstin || "",
  };
};

const loadOrder = (id) =>
  Order.findById(id)
    .populate("dining.tables", "name")
    .populate("dining.captain", "name")
    .lean();

const orderForPrint = (order) => ({
  orderNumber: order.orderNumber,
  orderType: order.orderType,
  dateLabel: dateLabel(order.createdAt),
  tables: order.dining?.tables || [],
  captainName: order.dining?.captain?.name || "",
  guests: order.dining?.guests || 0,
  items: order.items || [],
  subtotal: order.subtotal,
  discount: order.discount,
  taxTotal: order.taxTotal,
  taxRate: order.taxRate,
  taxBreakup: order.taxBreakup,
  deliveryFee: order.deliveryFee,
  grandTotal: order.grandTotal,
  amountPaid: order.amountPaid,
  payments: order.payment?.payments || [],
});

export const renderReceipt = [protect, requirePerm("pos:operate"), async (req, res) => {
  const order = await loadOrder(req.params.orderId);
  if (!order) return res.status(404).json({ message: "Order not found" });

  const config = printerConfig();
  const width = widthFor(config.widthMm);
  const lines = receiptLines({
    store: await storeFor(),
    order: orderForPrint(order),
    width,
    footer: config.footer,
  });

  res.json({
    lines,
    text: lines.join("\n"),
    escpos: escPosBase64(lines, { width }),
    width,
  });
}];

export const renderKot = [protect, requirePerm("pos:operate"), async (req, res) => {
  const kot = await Kot.findById(req.params.kotId).lean();
  if (!kot) return res.status(404).json({ message: "Ticket not found" });

  const config = printerConfig();
  const width = widthFor(config.widthMm);
  const lines = kotLines({ kot: { ...kot, timeLabel: dateLabel(kot.createdAt) }, width });

  res.json({ lines, text: lines.join("\n"), escpos: escPosBase64(lines, { width }), width });
}];

export const renderOrderKots = [protect, requirePerm("pos:operate"), async (req, res) => {
  const order = await Order.findById(req.params.orderId).select("_id orderNumber").lean();
  if (!order) return res.status(404).json({ message: "Order not found" });

  const kots = await Kot.find({ order: order._id }).lean();
  const config = printerConfig();
  const width = widthFor(config.widthMm);

  res.json({
    tickets: kots.map((kot) => {
      const lines = kotLines({ kot: { ...kot, timeLabel: dateLabel(kot.createdAt) }, width });
      return { kotId: kot._id, station: kot.station, lines, escpos: escPosBase64(lines, { width }) };
    }),
    width,
  });
}];

const sendSchema = z.object({
  target: z.enum(["receipt", "kot"]),
  orderId: objectId.optional(),
  kotId: objectId.optional(),
});

/**
 * Hand a rendered payload to the local print bridge.
 *
 * A browser cannot open a USB printer, so the bytes go to a small service on
 * the counter PC. When no bridge is configured the payload is returned instead
 * of failing — the UI then opens a print window, which works for A4 and for
 * any printer the OS already knows about.
 */
export const sendToPrinter = [protect, requirePerm("pos:operate"), validate(sendSchema), async (req, res) => {
  const config = printerConfig();
  const width = widthFor(config.widthMm);

  let lines;
  let label;

  if (req.body.target === "receipt") {
    if (!req.body.orderId) return res.status(400).json({ message: "orderId is required for a receipt" });
    const order = await loadOrder(req.body.orderId);
    if (!order) return res.status(404).json({ message: "Order not found" });
    lines = receiptLines({ store: await storeFor(), order: orderForPrint(order), width, footer: config.footer });
    label = order.orderNumber;
  } else {
    if (!req.body.kotId) return res.status(400).json({ message: "kotId is required for a ticket" });
    const kot = await Kot.findById(req.body.kotId).lean();
    if (!kot) return res.status(404).json({ message: "Ticket not found" });
    lines = kotLines({ kot: { ...kot, timeLabel: dateLabel(kot.createdAt) }, width });
    label = `${kot.orderNumber}/${kot.station}`;
  }

  const escpos = escPosBase64(lines, { width });

  if (!config.configured) {
    return res.json({
      delivered: false,
      reason: "no print bridge configured",
      target: req.body.target,
      escpos,
      lines,
    });
  }

  try {
    const response = await fetch(`${config.bridgeUrl.replace(/\/$/, "")}/print`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(config.token ? { Authorization: `Bearer ${config.token}` } : {}),
      },
      body: JSON.stringify({ target: req.body.target, escpos }),
      signal: AbortSignal.timeout(6000),
    });

    if (!response.ok) {
      return res.status(502).json({ message: `Print bridge answered ${response.status}` });
    }

    await writeAudit({
      req, action: "print.send", entity: req.body.target === "receipt" ? "Order" : "Kot",
      entityId: req.body.orderId || req.body.kotId, meta: label,
    });

    res.json({ delivered: true, target: req.body.target });
  } catch (err) {
    res.status(502).json({
      message: `Could not reach the print bridge: ${err.name === "TimeoutError" ? "timed out" : err.message}`,
    });
  }
}];
