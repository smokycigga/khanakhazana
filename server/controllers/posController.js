import crypto from "crypto";
import { z } from "zod";

import Order from "../models/Order.js";
import Table from "../models/Table.js";
import Captain from "../models/Captain.js";
import Kot from "../models/Kot.js";
import Product from "../models/Product.js";
import Customer from "../models/Customer.js";
import Setting from "../models/Setting.js";
import {
  KITCHEN_STATIONS,
  KOT_STATUSES,
  ORDER_SOURCES,
  PAYMENT_METHODS,
  TABLE_STATUSES,
} from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { currentOutletId } from "../models/base.js";
import { writeAudit } from "../utils/audit.js";
import { nextOrderNumber } from "../utils/numbers.js";
import { computeTotals, lineTotal, paymentStatusFor, round2, sumPayments } from "../utils/pricing.js";
import { quantitySchema } from "../utils/quantity.js";
import { istDateString } from "../utils/dates.js";
import { normalizePhone } from "../utils/misc.js";
import { syncStockForOrderStatus } from "../utils/inventory.js";
import {
  groupItemsByStation,
  receiptNumberFor,
  splitEvenly,
  tableLabelFor,
  validateSplitParts,
} from "../utils/pos.js";
import {
  accrueCaptainIncentive,
  awardLoyaltyForCompletedOrder,
  findOrCreateCustomer,
  priceCatalogItems,
  releaseOrderTables,
} from "./orderController.js";

const objectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

const actorOf = (user) => ({ userId: user._id, name: user.name });

// ---------------------------------------------------------------------------
// Tables
// ---------------------------------------------------------------------------

const tableSchema = z.object({
  name: z.string().min(1).max(40),
  area: z.string().max(60).optional(),
  seats: z.number().int().min(1).max(60).optional(),
  status: z.enum(TABLE_STATUSES).optional(),
  note: z.string().max(300).optional(),
  order: z.number().optional(),
  active: z.boolean().optional(),
});

export const listTables = [protect, requirePerm("pos:operate"), async (req, res) => {
  const filter = { active: true };
  if (currentOutletId()) filter.outlet = currentOutletId();

  const tables = await Table.find(filter)
    .sort({ area: 1, order: 1, name: 1 })
    .populate({
      path: "currentOrder",
      select: "orderNumber grandTotal status createdAt dining.guests dining.captain items",
      populate: { path: "dining.captain", select: "name" },
    })
    .lean();

  // A tab that was settled elsewhere can leave a stale pointer; report the
  // table as free rather than showing a bill that no longer exists.
  const cleaned = tables.map((table) => {
    const order = table.currentOrder;
    if (order && ["completed", "cancelled", "refunded"].includes(order.status)) {
      return { ...table, status: "free", currentOrder: null };
    }
    return table;
  });

  res.json({ tables: cleaned });
}];

export const createTable = [protect, requirePerm("pos:operate"), validate(tableSchema), async (req, res) => {
  const exists = await Table.findOne({ name: req.body.name.trim(), outlet: currentOutletId() || null });
  if (exists) return res.status(409).json({ message: "A table with this name already exists" });

  const table = await Table.create({
    ...req.body,
    name: req.body.name.trim(),
    // Every table gets its own unguessable token, which is what the QR encodes.
    qrToken: crypto.randomBytes(16).toString("hex"),
  });
  await writeAudit({ req, action: "table.create", entity: "Table", entityId: table._id, meta: table.name });
  res.status(201).json({ table });
}];

export const updateTable = [protect, requirePerm("pos:operate"), validate(tableSchema.partial()), async (req, res) => {
  const table = await Table.findById(req.params.id);
  if (!table) return res.status(404).json({ message: "Table not found" });

  const { name, ...rest } = req.body;
  if (name !== undefined) {
    const trimmed = name.trim();
    const outlet = table.outlet ?? currentOutletId() ?? null;
    const clash = await Table.exists({ name: trimmed, outlet, _id: { $ne: table._id } });
    if (clash) return res.status(409).json({ message: "A table with this name already exists" });
    table.name = trimmed;
  }

  const before = table.toObject();
  Object.assign(table, rest);
  await table.save();

  await writeAudit({
    req, action: "table.update", entity: "Table", entityId: table._id,
    before, after: table.toObject(), fields: ["name", "area", "seats", "status", "note", "order", "active"],
  });
  res.json({ table });
}];

export const removeTable = [protect, requirePerm("pos:operate"), async (req, res) => {
  const table = await Table.findById(req.params.id);
  if (!table) return res.status(404).json({ message: "Table not found" });

  if (table.currentOrder) {
    return res.status(400).json({ message: "This table has an open bill. Settle or move it first." });
  }

  await table.deleteOne();
  await writeAudit({ req, action: "table.delete", entity: "Table", entityId: table._id, meta: table.name });
  res.json({ message: "Table deleted" });
}];

const joinSchema = z.object({
  orderId: objectIdSchema,
  tableIds: z.array(objectIdSchema).min(1).max(12),
});

// Join tables onto one tab. This is how a party of ten sitting across three
// two-seaters gets one bill instead of three.
export const joinTables = [protect, requirePerm("pos:operate"), validate(joinSchema), async (req, res) => {
  const { orderId, tableIds } = req.body;

  const order = await Order.findById(orderId);
  if (!order) return res.status(404).json({ message: "Order not found" });
  if (order.orderType !== "dine_in") {
    return res.status(400).json({ message: "Only dine-in bills can have tables" });
  }
  if (["completed", "cancelled", "refunded"].includes(order.status)) {
    return res.status(400).json({ message: "This bill is already closed" });
  }

  const tables = await Table.find({ _id: { $in: tableIds }, active: true });
  if (tables.length !== tableIds.length) {
    return res.status(404).json({ message: "One or more tables no longer exist" });
  }

  const taken = tables.find(
    (table) => table.currentOrder && String(table.currentOrder) !== String(order._id)
  );
  if (taken) {
    return res.status(409).json({ message: `Table ${taken.name} already has an open bill` });
  }

  const existing = new Set((order.dining?.tables || []).map(String));
  for (const table of tables) {
    if (!existing.has(String(table._id))) order.dining.tables.push(table._id);
  }
  order.dining.area = order.dining.area || tables[0]?.area || "";
  await order.save();

  await Table.updateMany(
    { _id: { $in: tableIds } },
    { $set: { status: "occupied", currentOrder: order._id } }
  );

  await writeAudit({
    req, action: "table.join", entity: "Order", entityId: order._id,
    meta: `${order.orderNumber}: joined ${tables.map((t) => t.name).join(", ")}`,
  });

  const refreshed = await Order.findById(order._id).populate("dining.tables", "name area seats status");
  res.json({ order: refreshed });
}];

const transferSchema = z.object({
  orderId: objectIdSchema,
  fromTableId: objectIdSchema,
  toTableId: objectIdSchema,
});

export const transferTable = [protect, requirePerm("pos:operate"), validate(transferSchema), async (req, res) => {
  const { orderId, fromTableId, toTableId } = req.body;

  const order = await Order.findById(orderId);
  if (!order) return res.status(404).json({ message: "Order not found" });

  const holds = (order.dining?.tables || []).some((id) => String(id) === String(fromTableId));
  if (!holds) {
    return res.status(400).json({ message: "That table is not on this bill" });
  }

  const target = await Table.findById(toTableId);
  if (!target) return res.status(404).json({ message: "Target table not found" });
  if (target.currentOrder && String(target.currentOrder) !== String(order._id)) {
    return res.status(409).json({ message: `Table ${target.name} already has an open bill` });
  }

  order.dining.tables = order.dining.tables.filter((id) => String(id) !== String(fromTableId));
  if (!order.dining.tables.some((id) => String(id) === String(toTableId))) {
    order.dining.tables.push(target._id);
  }
  await order.save();

  await Table.updateOne({ _id: fromTableId }, { $set: { status: "free", currentOrder: null } });
  await Table.updateOne({ _id: toTableId }, { $set: { status: "occupied", currentOrder: order._id } });

  await writeAudit({
    req, action: "table.transfer", entity: "Order", entityId: order._id,
    meta: `${order.orderNumber}: moved to ${target.name}`,
  });

  const refreshed = await Order.findById(order._id).populate("dining.tables", "name area seats status");
  res.json({ order: refreshed });
}];

export const releaseTable = [protect, requirePerm("pos:operate"), async (req, res) => {
  const table = await Table.findById(req.params.id);
  if (!table) return res.status(404).json({ message: "Table not found" });

  table.status = "free";
  table.currentOrder = null;
  await table.save();

  await writeAudit({ req, action: "table.release", entity: "Table", entityId: table._id, meta: table.name });
  res.json({ table });
}];

// ---------------------------------------------------------------------------
// Counter billing
// ---------------------------------------------------------------------------

const counterItemSchema = z.union([
  z.object({
    productId: objectIdSchema,
    variantName: z.string().optional(),
    quantity: quantitySchema,
    addOns: z.array(z.string()).optional(),
    notes: z.string().max(500).optional(),
  }),
  z.object({
    name: z.string().min(1),
    unitPrice: z.number().min(0),
    quantity: quantitySchema,
    notes: z.string().max(500).optional(),
  }),
]);

const counterOrderSchema = z.object({
  orderType: z.enum(["takeaway", "delivery", "dine_in"]),
  items: z.array(counterItemSchema).min(1).max(120),
  tableIds: z.array(objectIdSchema).optional(),
  guests: z.number().int().min(0).max(200).optional(),
  captainId: objectIdSchema.nullable().optional(),
  customerId: objectIdSchema.optional(),
  newCustomer: z
    .object({ name: z.string().min(1), phone: z.string().min(8), email: z.string().optional() })
    .optional(),
  guest: z.object({ name: z.string().min(1).optional(), phone: z.string().optional() }).optional(),
  discount: z.number().min(0).optional(),
  specialInstructions: z.string().max(1000).optional(),
  source: z.enum(ORDER_SOURCES).optional(),
  address: z
    .object({
      line1: z.string().min(1),
      line2: z.string().optional(),
      city: z.string().min(1),
      pincode: z.string().min(1),
      notes: z.string().optional(),
    })
    .optional(),
  clientRef: z.string().max(64).optional(),
  payments: z
    .array(
      z.object({
        amount: z.number().min(0.01),
        method: z.enum(PAYMENT_METHODS),
        ref: z.string().max(100).optional(),
        note: z.string().max(300).optional(),
      })
    )
    .optional(),
});

/** Create the KOTs for an order, one per station. */
export const createKotsForOrder = async (order, { tableLabel = "", captainName = "" } = {}) => {
  const productIds = (order.items || []).filter((item) => item.product).map((item) => String(item.product));
  if (productIds.length === 0) return [];

  const products = await Product.find({ _id: { $in: productIds } }).select("_id station").lean();
  const stationByProductId = Object.fromEntries(
    products.map((product) => [String(product._id), product.station || "Kitchen"])
  );

  const grouped = groupItemsByStation(order.items || [], stationByProductId);
  const created = [];

  for (const [station, lines] of grouped) {
    const kot = await Kot.create({
      order: order._id,
      orderNumber: order.orderNumber,
      station,
      tableLabel,
      captainName,
      orderType: order.orderType || "takeaway",
      lines,
      status: "pending",
    });
    created.push(kot);
  }

  return created;
};

// Shared close-out: settle the bill, pay the captain, free the tables.
const finalizeOrder = async (order, req, { freeTables = true } = {}) => {
  const previousStatus = order.status;
  const actor = actorOf(req.user);

  if (order.status !== "completed") {
    order.status = "completed";
    order.statusHistory.push({ status: "completed", by: actor, note: "Settled at counter" });
    await order.save();
  }

  // Captain incentive: accrued once, guarded by both a flag on the order and a
  // unique index on (captain, order).
  await accrueCaptainIncentive(order);

  if (freeTables) {
    await releaseOrderTables(order);
  }

  try {
    await syncStockForOrderStatus(order, previousStatus, actor);
  } catch (err) {
    console.error("Stock sync failed on settle", order.orderNumber, err.message);
  }

  if (order.customer) {
    try {
      await awardLoyaltyForCompletedOrder(order._id, actor);
    } catch (err) {
      console.error("Loyalty award failed on settle", order.orderNumber, err.message);
    }
  }

  return order;
};

export const createCounterOrder = [protect, requirePerm("pos:operate"), validate(counterOrderSchema), async (req, res) => {
  const body = req.body;

  // A retried offline bill returns the original instead of ringing it up again.
  if (body.clientRef) {
    const existing = await Order.findOne({ clientRef: body.clientRef });
    if (existing) {
      return res.json({ order: existing, duplicate: true });
    }
  }

  // --- who is paying -------------------------------------------------------
  let customer = null;
  if (body.customerId) {
    customer = await Customer.findById(body.customerId);
    if (!customer) return res.status(404).json({ message: "Customer not found" });
  } else if (body.newCustomer) {
    customer = await findOrCreateCustomer({
      ...body.newCustomer,
      phone: normalizePhone(body.newCustomer.phone),
      leadSource: body.source || "walk_in",
    });
  } else if (body.guest?.phone) {
    customer = await findOrCreateCustomer({
      name: body.guest.name || "Walk-in",
      phone: normalizePhone(body.guest.phone),
      leadSource: body.source || "walk_in",
    });
  }

  // --- pricing (never trust a client-sent price) ---------------------------
  const catalogRaw = body.items.filter((item) => item.productId);
  const customRaw = body.items.filter((item) => !item.productId && item.name);

  // A counter sale may sell a browse-only item: that flag governs the website,
  // not what the shop is allowed to hand across its own counter.
  const pricedCatalog = catalogRaw.length
    ? await priceCatalogItems(catalogRaw, { allowBrowseOnly: true })
    : [];
  const pricedCustom = customRaw.map((item) => ({
    name: item.name,
    variantName: "",
    unitPrice: item.unitPrice,
    quantity: item.quantity,
    addOns: [],
    lineTotal: lineTotal(item),
    isCustom: true,
    notes: item.notes || "",
  }));

  const items = [...pricedCatalog, ...pricedCustom];
  if (items.length === 0) {
    return res.status(400).json({ message: "Add at least one item" });
  }

  const subtotal = round2(items.reduce((sum, item) => sum + (Number(item.lineTotal) || 0), 0));
  const discount = round2(Number(body.discount) || 0);
  if (discount > subtotal + 0.001) {
    return res.status(400).json({ message: `Discount cannot exceed the subtotal of ₹${round2(subtotal)}` });
  }

  const settings = await Setting.getSettings();
  const totals = computeTotals({
    items,
    discount,
    taxRate: settings.tax.enabled ? settings.tax.rate : 0,
    taxInclusive: settings.tax.inclusive,
  });

  // --- tables --------------------------------------------------------------
  let tables = [];
  if (body.orderType === "dine_in") {
    const ids = body.tableIds || [];
    if (ids.length === 0) {
      return res.status(400).json({ message: "Pick a table for a dine-in bill" });
    }
    tables = await Table.find({ _id: { $in: ids }, active: true });
    if (tables.length !== ids.length) {
      return res.status(404).json({ message: "One or more tables no longer exist" });
    }
    const taken = tables.find((table) => table.currentOrder);
    if (taken) {
      return res.status(409).json({ message: `Table ${taken.name} already has an open bill` });
    }
  }

  if (body.orderType === "delivery" && !body.address) {
    return res.status(400).json({ message: "A delivery address is required" });
  }

  let captain = null;
  if (body.captainId) {
    captain = await Captain.findById(body.captainId);
    if (!captain) return res.status(404).json({ message: "Captain not found" });
  }

  const fulfilment =
    body.orderType === "delivery"
      ? { type: "delivery", date: istDateString(), slot: "", address: body.address }
      : body.orderType === "dine_in"
        ? { type: "dine_in", date: istDateString(), slot: "" }
        : { type: "pickup", date: istDateString(), slot: "" };

  const payments = (body.payments || []).map((payment) => ({
    amount: round2(payment.amount),
    method: payment.method,
    ref: payment.ref || "",
    note: payment.note || "",
    paidAt: new Date(),
    recordedBy: actorOf(req.user),
  }));

  const amountPaid = sumPayments(payments);
  if (amountPaid > totals.grandTotal + 0.001) {
    return res.status(400).json({ message: "Payment exceeds the bill total" });
  }

  const order = await Order.create({
    orderNumber: await nextOrderNumber(),
    ...(customer ? { customer: customer._id } : {}),
    customerSnapshot: customer
      ? { name: customer.name, phone: customer.phone, email: customer.email || "" }
      : { name: body.guest?.name || "Walk-in", phone: body.guest?.phone || "", email: "" },
    source: body.source || (body.orderType === "dine_in" ? "walk_in" : "phone"),
    channel: body.orderType === "dine_in" ? "dine_in" : "counter",
    orderType: body.orderType,
    fulfilment,
    items,
    ...totals,
    amountPaid,
    specialInstructions: body.specialInstructions || "",
    payment: {
      status: paymentStatusFor(totals.grandTotal, amountPaid),
      method: payments[0]?.method || null,
      payments,
    },
    status: "confirmed",
    statusHistory: [{ status: "confirmed", by: actorOf(req.user), note: "Counter bill opened" }],
    dining: {
      tables: tables.map((table) => table._id),
      guests: body.guests || 0,
      captain: captain?._id || null,
      area: tables[0]?.area || "",
    },
    createdBy: actorOf(req.user),
    clientRef: body.clientRef || undefined,
  });

  if (tables.length) {
    await Table.updateMany(
      { _id: { $in: tables.map((table) => table._id) } },
      { $set: { status: "occupied", currentOrder: order._id } }
    );
  }

  const kots = await createKotsForOrder(order, {
    tableLabel: tableLabelFor(tables),
    captainName: captain?.name || "",
  });

  // The kitchen is committed the moment a counter bill opens.
  try {
    await syncStockForOrderStatus(order, "pending_payment", actorOf(req.user));
  } catch (err) {
    console.error("Stock sync failed for counter order", order.orderNumber, err.message);
  }

  // A bill paid in full at the counter closes immediately.
  if (amountPaid >= totals.grandTotal - 0.001) {
    await finalizeOrder(order, req);
  }

  await writeAudit({
    req, action: "order.counter", entity: "Order", entityId: order._id,
    meta: `${order.orderNumber} (${body.orderType})`,
  });

  res.status(201).json({ order, kots });
}];

const settleSchema = z.object({
  payments: z
    .array(
      z.object({
        amount: z.number().min(0.01),
        method: z.enum(PAYMENT_METHODS),
        ref: z.string().max(100).optional(),
        note: z.string().max(300).optional(),
      })
    )
    .default([]),
  freeTables: z.boolean().optional(),
});

export const settleOrder = [protect, requirePerm("pos:operate"), validate(settleSchema), async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: "Order not found" });
  if (["completed", "cancelled", "refunded"].includes(order.status)) {
    return res.status(400).json({ message: "This bill is already closed" });
  }

  const incoming = req.body.payments.map((payment) => ({
    amount: round2(payment.amount),
    method: payment.method,
    ref: payment.ref || "",
    note: payment.note || "",
    paidAt: new Date(),
    recordedBy: actorOf(req.user),
  }));

  const total = sumPayments([...(order.payment?.payments || []), ...incoming]);
  if (total > order.grandTotal + 0.001) {
    return res.status(400).json({
      message: `Payment exceeds the balance. Due is ₹${round2(order.grandTotal - (order.amountPaid || 0))}`,
    });
  }

  if (incoming.length) order.payment.payments.push(...incoming);
  order.amountPaid = total;
  order.payment.status = paymentStatusFor(order.grandTotal, total);
  if (!order.payment.method && incoming[0]) order.payment.method = incoming[0].method;

  const settled = await finalizeOrder(order, req, { freeTables: req.body.freeTables !== false });

  await writeAudit({
    req, action: "order.settle", entity: "Order", entityId: settled._id,
    meta: `${settled.orderNumber}: ₹${round2(total)} collected`,
  });

  res.json({ order: settled });
}];

// ---------------------------------------------------------------------------
// Split billing
// ---------------------------------------------------------------------------

const splitSchema = z.object({
  mode: z.enum(["equal", "custom"]),
  guests: z.number().int().min(1).max(50).optional(),
  parts: z
    .array(
      z.object({
        label: z.string().max(60).optional(),
        amount: z.number().min(0),
        method: z.enum(PAYMENT_METHODS).optional(),
      })
    )
    .optional(),
});

/**
 * Split a bill into per-guest shares, each with its own receipt.
 *
 * The order total is untouched: splits are recorded as payments against the one
 * bill, so revenue is counted once. Only what is actually collected moves.
 */
export const splitBill = [protect, requirePerm("pos:operate"), validate(splitSchema), async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: "Order not found" });
  if (["completed", "cancelled", "refunded"].includes(order.status)) {
    return res.status(400).json({ message: "This bill is already closed" });
  }

  // Splits are recorded as payments, so they are already inside amountPaid.
  // Subtracting billSplits as well would count the same money twice and let a
  // guest split more than the bill.
  const remaining = round2(order.grandTotal - (Number(order.amountPaid) || 0));
  if (remaining <= 0) {
    return res.status(400).json({ message: "Nothing left to split on this bill" });
  }

  let parts;
  if (req.body.mode === "equal") {
    const guests = req.body.guests || 1;
    parts = splitEvenly(remaining, guests).map((amount, index) => ({
      label: `Guest ${index + 1}`,
      amount,
      method: "cash",
    }));
  } else {
    parts = req.body.parts || [];
    const problem = validateSplitParts(parts, remaining);
    if (problem) return res.status(400).json({ message: problem });
  }

  const startIndex = (order.billSplits || []).length;
  const created = parts.map((part, index) => ({
    label: part.label || `Guest ${startIndex + index + 1}`,
    amount: round2(part.amount),
    method: part.method || "cash",
    receiptNo: receiptNumberFor(order.orderNumber, startIndex + index),
    paidAt: new Date(),
    recordedBy: actorOf(req.user),
  }));

  order.billSplits.push(...created);

  // Each split is a real payment against the bill.
  order.payment.payments.push(
    ...created.map((part) => ({
      amount: part.amount,
      method: part.method,
      ref: part.receiptNo,
      note: `Split — ${part.label}`,
      paidAt: part.paidAt,
      recordedBy: actorOf(req.user),
    }))
  );
  order.amountPaid = sumPayments(order.payment.payments);
  order.payment.status = paymentStatusFor(order.grandTotal, order.amountPaid);
  if (!order.payment.method && created[0]) order.payment.method = created[0].method;
  await order.save();

  await writeAudit({
    req, action: "order.splitBill", entity: "Order", entityId: order._id,
    meta: `${order.orderNumber}: ${created.length} split(s)`,
  });

  const fullyPaid = order.amountPaid >= order.grandTotal - 0.001;
  res.json({
    order,
    splits: created,
    remaining: round2(order.grandTotal - order.amountPaid),
    fullyPaid,
  });
}];

// ---------------------------------------------------------------------------
// Menu for the counter
//
// Deliberately not /api/products/admin: that is gated on catalog:read, which
// staff do not hold, and it exposes cost price, B2B price and internal notes.
// A cashier needs a short, cheap list of what can be sold right now.
// ---------------------------------------------------------------------------

export const posMenu = [protect, requirePerm("pos:operate"), async (req, res) => {
  const outletId = currentOutletId();

  const filter = { status: "published", availability: "active" };
  // A product with no outlet list is sold everywhere; one with a list is sold
  // only there. This is how a chain runs one master menu but keeps a branch's
  // exclusive items off other counters.
  if (outletId) {
    filter.$or = [{ outlets: { $size: 0 } }, { outlets: outletId }];
  }

  const products = await Product.find(filter)
    .select("name basePrice variants addOns category station sku")
    .populate("category", "name")
    .sort({ name: 1 })
    .lean();

  res.json({
    products: products.map((product) => ({
      _id: product._id,
      name: product.name,
      sku: product.sku || "",
      price: product.basePrice,
      station: product.station || "Kitchen",
      category: product.category?.name || "Uncategorised",
      categoryId: product.category?._id || null,
      variants: (product.variants || []).map((variant) => ({
        name: variant.name,
        price: variant.price,
      })),
      addOns: (product.addOns || []).map((addOn) => ({ name: addOn.name, price: addOn.price })),
    })),
  });
}];

// ---------------------------------------------------------------------------
// Kitchen board
// ---------------------------------------------------------------------------

export const listKots = [protect, requirePerm("pos:operate"), async (req, res) => {
  const filter = { status: { $in: ["pending", "preparing", "ready"] } };
  if (currentOutletId()) filter.outlet = currentOutletId();
  if (req.query.station) filter.station = req.query.station;

  const orderId = req.params.id || req.query.orderId;
  if (req.params.id && !/^[0-9a-fA-F]{24}$/.test(req.params.id)) {
    return res.status(400).json({ message: "Invalid order id" });
  }
  if (orderId && /^[0-9a-fA-F]{24}$/.test(orderId)) {
    filter.order = orderId;
    delete filter.status;
  }

  const kots = await Kot.find(filter).sort({ createdAt: 1 }).limit(200).lean();
  res.json({ kots, stations: KITCHEN_STATIONS });
}];

const kotStatusSchema = z.object({ status: z.enum(KOT_STATUSES) });

export const updateKotStatus = [protect, requirePerm("pos:operate"), validate(kotStatusSchema), async (req, res) => {
  const kot = await Kot.findById(req.params.id);
  if (!kot) return res.status(404).json({ message: "Ticket not found" });

  kot.status = req.body.status;
  if (req.body.status === "ready" && !kot.bumpedAt) kot.bumpedAt = new Date();
  if (!kot.printedAt) kot.printedAt = new Date();
  await kot.save();

  res.json({ kot });
}];

export const markKotsPrinted = [protect, requirePerm("pos:operate"), async (req, res) => {
  const order = await Order.findById(req.params.id);
  if (!order) return res.status(404).json({ message: "Order not found" });

  await Kot.updateMany({ order: order._id, printedAt: null }, { $set: { printedAt: new Date() } });
  const kots = await Kot.find({ order: order._id }).sort({ createdAt: 1 }).lean();
  res.json({ kots });
}];
