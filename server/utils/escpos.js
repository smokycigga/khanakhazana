import { round2 } from "./pricing.js";

// ---------------------------------------------------------------------------
// ESC/POS receipt and kitchen-ticket rendering.
//
// The text layout is built as plain lines first and only then wrapped in printer
// control bytes. That split is deliberate: the layout is what a shop argues
// about ("put the GSTIN at the top"), and it can be asserted in a test without
// a printer. The bytes are mechanical.
//
// Widths: an 80mm roll fits 48 characters at Font A, 58mm fits 32.
// ---------------------------------------------------------------------------

export const CHARS_PER_LINE = { 80: 48, 58: 32 };

export const widthFor = (mm = 80) => CHARS_PER_LINE[mm] || CHARS_PER_LINE[80];

const money = (value) => (Number(value) || 0).toFixed(2);

/** Left label, right amount, padded to the roll width. */
export const row = (left, right, width = 48) => {
  const r = String(right);
  const maxLeft = Math.max(0, width - r.length - 1);
  const l = String(left).slice(0, maxLeft);
  const space = Math.max(1, width - l.length - r.length);
  return `${l}${" ".repeat(space)}${r}`.slice(0, width);
};

export const center = (text, width = 48) => {
  const s = String(text);
  if (s.length >= width) return s.slice(0, width);
  const pad = Math.floor((width - s.length) / 2);
  // Padded on both sides so the line is exactly the roll width — a printer
  // aligns on the character grid, not on trailing whitespace.
  return `${" ".repeat(pad)}${s}`.padEnd(width, " ");
};

export const rule = (width = 48, char = "-") => char.repeat(width);

/** Wrap a long line, keeping the indent of the first line. */
export const wrap = (text, width = 48, indent = "") => {
  const words = String(text).split(/\s+/).filter(Boolean);
  const lines = [];
  let current = indent;

  for (const word of words) {
    if ((current + word).length > width) {
      lines.push(current.trimEnd());
      current = indent;
    }
    current += `${word} `;
  }
  if (current.trim()) lines.push(current.trimEnd());
  return lines.length ? lines : [indent];
};

/**
 * Build the printable lines for a customer receipt.
 * @returns {string[]}
 */
export const receiptLines = ({
  store = {},
  order = {},
  width = 48,
  footer = "",
} = {}) => {
  const lines = [];
  const add = (line = "") => lines.push(line);

  add(center(store.name || "Receipt", width));
  if (store.address) add(center(store.address, width));
  if (store.phone) add(center(store.phone, width));
  if (store.gstin) add(center(`GSTIN: ${store.gstin}`, width));
  add(rule(width));

  add(row(`Bill: ${order.orderNumber || ""}`, order.orderType === "dine_in" ? "DINE-IN" : String(order.orderType || "").toUpperCase(), width));
  add(`Date: ${order.dateLabel || ""}`);
  const tables = (order.tables || []).map((table) => (typeof table === "string" ? table : table?.name)).filter(Boolean);
  if (tables.length) add(`Table: ${tables.join(", ")}`);
  if (order.captainName) add(`Captain: ${order.captainName}`);
  if (order.guests) add(`Guests: ${order.guests}`);
  add(rule(width));

  for (const item of order.items || []) {
    const label = `${item.quantity} x ${item.name}${item.variantName ? ` (${item.variantName})` : ""}`;
    add(row(label, money(item.lineTotal), width));
    for (const addOn of item.addOns || []) {
      if (!addOn?.name) continue;
      if (Number(addOn.price)) {
        add(row(`  + ${addOn.name}`, money(addOn.price), width));
      } else {
        wrap(`+ ${addOn.name}`, width, "  ").forEach(add);
      }
    }
    if (item.notes) wrap(item.notes, width, "  ").forEach(add);
  }

  add(rule(width));
  add(row("Subtotal", money(order.subtotal), width));
  if (Number(order.discount)) add(row("Discount", `-${money(order.discount)}`, width));

  // Prefer the stored GST split: it is what was actually charged.
  const breakup = order.taxBreakup || null;
  if (breakup && (breakup.cgst || breakup.sgst || breakup.igst)) {
    const halfRate = round2((Number(breakup.rate) || 0) / 2);
    if (breakup.cgst) add(row(`CGST ${halfRate}%`, money(breakup.cgst), width));
    if (breakup.sgst) add(row(`SGST ${halfRate}%`, money(breakup.sgst), width));
    if (breakup.igst) add(row(`IGST ${breakup.rate}%`, money(breakup.igst), width));
  } else if (Number(order.taxTotal)) {
    add(row(`Tax ${order.taxRate ? `${order.taxRate}%` : ""}`.trim(), money(order.taxTotal), width));
  }

  if (Number(order.deliveryFee)) add(row("Delivery", money(order.deliveryFee), width));
  add(rule(width));
  add(row("TOTAL", money(order.grandTotal), width));

  for (const payment of order.payments || []) {
    add(row(`Paid (${payment.method || "cash"})`, money(payment.amount), width));
  }
  if (Number(order.amountPaid) && !(order.payments || []).length) {
    add(row("Paid", money(order.amountPaid), width));
  }
  const due = round2((Number(order.grandTotal) || 0) - (Number(order.amountPaid) || 0));
  if (due > 0.001) add(row("Balance due", money(due), width));

  add(rule(width));
  if (footer) wrap(footer, width).map((line) => center(line, width)).forEach(add);

  return lines;
};

/**
 * Build the printable lines for one kitchen ticket.
 */
export const kotLines = ({ kot = {}, width = 48 } = {}) => {
  const lines = [];
  const add = (line = "") => lines.push(line);

  add(center(`KITCHEN — ${kot.station || "Kitchen"}`.toUpperCase(), width));
  add(rule(width, "="));
  add(`Order: ${kot.orderNumber || ""}`);
  if (kot.tableLabel) add(`Table: ${kot.tableLabel}`);
  if (kot.captainName) add(`Captain: ${kot.captainName}`);
  add(`Type: ${String(kot.orderType || "").replace("_", "-")}`);
  add(rule(width));

  for (const line of kot.lines || []) {
    add(`${line.quantity} x ${line.name}${line.variantName ? ` (${line.variantName})` : ""}`);
    if (line.notes) wrap(`** ${line.notes} **`, width, "  ").forEach(add);
  }

  add(rule(width));
  add(kot.timeLabel || "");
  return lines;
};

// ---------------------------------------------------------------------------
// ESC/POS byte wrapping
// ---------------------------------------------------------------------------

const ESC = 0x1b;
const GS = 0x1d;

export const COMMANDS = {
  init: [ESC, 0x40],
  boldOn: [ESC, 0x45, 0x01],
  boldOff: [ESC, 0x45, 0x00],
  alignLeft: [ESC, 0x61, 0x00],
  alignCenter: [ESC, 0x61, 0x01],
  doubleHeight: [ESC, 0x21, 0x10],
  normal: [ESC, 0x21, 0x00],
  feed: [0x0a],
  cut: [GS, 0x56, 0x42, 0x00],
};

const sanitizeEscPos = (text) =>
  String(text ?? "")
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u20B9/g, "Rs.")
    .replace(/\u00D7/g, "x")
    .replace(/[\x00-\x1f\x7f]/g, "")
    .replace(/[^\x20-\x7e]/g, "");

/**
 * Convert lines to an ESC/POS byte payload.
 *
 * The first line is printed double-height and centred — a shop's name is the
 * one thing a customer should be able to read from a distance.
 */
export const toEscPos = (lines = [], { cut = true, width = 48 } = {}) => {
  const chunks = [];

  chunks.push(Buffer.from(COMMANDS.init));
  chunks.push(Buffer.from(COMMANDS.alignCenter));
  chunks.push(Buffer.from(COMMANDS.boldOn));
  chunks.push(Buffer.from(COMMANDS.doubleHeight));
  if (lines[0]) chunks.push(Buffer.from(`${sanitizeEscPos(lines[0])}\n`, "ascii"));
  chunks.push(Buffer.from(COMMANDS.normal));
  chunks.push(Buffer.from(COMMANDS.boldOff));
  chunks.push(Buffer.from(COMMANDS.alignLeft));

  for (const line of lines.slice(1)) {
    chunks.push(Buffer.from(`${sanitizeEscPos(line)}\n`, "ascii"));
  }

  chunks.push(Buffer.from("\n\n\n", "ascii"));
  if (cut) chunks.push(Buffer.from(COMMANDS.cut));

  return Buffer.concat(chunks);
};

export const escPosBase64 = (lines, options) => toEscPos(lines, options).toString("base64");
