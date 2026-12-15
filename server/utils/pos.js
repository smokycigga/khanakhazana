import { round2 } from "./pricing.js";

// ---------------------------------------------------------------------------
// Pure helpers for the counter. No database access, so the arithmetic that
// decides what a guest owes and what a captain earns can be tested directly.
// ---------------------------------------------------------------------------

/**
 * Net sales: what the restaurant actually sold, in its own right.
 *
 * Tax is collected on behalf of the government and a delivery fee is usually
 * passed to a rider, so neither belongs in the base a captain is paid
 * commission on. Discount is already off the subtotal.
 */
export const netSalesOf = (order) => {
  const subtotal = Number(order?.subtotal) || 0;
  const discount = Number(order?.discount) || 0;
  const taxTotal = Number(order?.taxTotal) || 0;
  const fee = Number(order?.deliveryFee) || 0;
  const base = round2(Math.max(0, subtotal - discount));
  const isTaxInclusive =
    order?.grandTotal != null &&
    taxTotal > 0 &&
    Math.abs(round2(base + fee) - round2(order.grandTotal)) <= 0.01;
  return isTaxInclusive ? round2(Math.max(0, base - taxTotal)) : base;
};

export const computeIncentive = ({ baseAmount, percent = 0, flat = 0 }) => {
  const base = Math.max(0, Number(baseAmount) || 0);
  const pct = Math.max(0, Number(percent) || 0);
  const fixed = Math.max(0, Number(flat) || 0);
  return round2((base * pct) / 100 + fixed);
};

/**
 * Divide a bill into equal shares that still sum to the total.
 *
 * The last share absorbs the remainder in paise, so three guests splitting
 * ₹100 pay 33.33, 33.33 and 33.34 rather than 99.99 — a one-paisa gap is the
 * difference between a balanced day-end and a till that never reconciles.
 */
export const splitEvenly = (total, guests) => {
  const amount = Math.max(0, Number(total) || 0);
  const count = Math.max(1, Math.floor(Number(guests) || 1));
  const totalPaise = Math.round(amount * 100);
  const base = Math.floor(totalPaise / count);
  const remainder = totalPaise - base * count;

  const parts = Array.from({ length: count }, () => base);
  parts[count - 1] += remainder;

  return parts.map((paise) => paise / 100);
};

/**
 * Validate a hand-entered split against the bill.
 *
 * Over-paying is always a mistake. Under-paying is allowed because a guest may
 * settle part of their share and leave the balance on the tab.
 */
export const validateSplitParts = (parts = [], total = 0) => {
  const bill = round2(Number(total) || 0);
  const amounts = parts.map((part) => round2(Number(part?.amount) || 0));

  if (amounts.length === 0) return "Add at least one split";
  if (amounts.some((amount) => amount <= 0)) return "Every split must be more than zero";

  const sum = round2(amounts.reduce((acc, amount) => acc + amount, 0));
  if (sum > bill + 0.001) {
    return `Splits total ${sum}, which exceeds the bill of ${bill}`;
  }
  return null;
};

/**
 * Group order lines by the station that cooks them.
 *
 * @param {Array}  items              order.items
 * @param {Object} stationByProductId productId -> station name
 * @returns {Map<string, Array>} station -> lines
 */
export const groupItemsByStation = (items = [], stationByProductId = {}) => {
  const groups = new Map();

  for (const item of items) {
    if (!item) continue;
    const key = item.product ? String(item.product) : "";
    const station = (key && stationByProductId[key]) || "Kitchen";

    if (!groups.has(station)) groups.set(station, []);
    groups.get(station).push({
      name: item.name || "Item",
      variantName: item.variantName || "",
      quantity: Number(item.quantity) || 0,
      notes: item.notes || "",
    });
  }

  return groups;
};

/** "T3, T4" for a joined tab; "" when there is no table. */
export const tableLabelFor = (tables = []) => {
  const names = tables
    .map((table) => (typeof table === "string" ? table : table?.name))
    .filter(Boolean);
  return names.join(", ");
};

/** A short, human-readable receipt number for one split of a bill. */
export const receiptNumberFor = (orderNumber, index) =>
  `${orderNumber || "ORD"}-S${String(index + 1).padStart(2, "0")}`;
