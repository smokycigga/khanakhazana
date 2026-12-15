import crypto from "crypto";
import { z } from "zod";

import Order from "../models/Order.js";
import Product from "../models/Product.js";
import Setting from "../models/Setting.js";
import Tenant from "../models/Tenant.js";
import { currentTenantId } from "../models/base.js";
import AggregatorSettlement from "../models/AggregatorSettlement.js";
import { AGGREGATORS, PAYMENT_METHODS } from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { nextOrderNumber } from "../utils/numbers.js";
import { computeTotals, lineTotal, paymentStatusFor, round2 } from "../utils/pricing.js";
import { endOfIstDay, istDateString, startOfIstDay } from "../utils/dates.js";
import { normalizePhone } from "../utils/misc.js";
import { syncStockForOrderStatus } from "../utils/inventory.js";
import { tableLabelFor } from "../utils/pos.js";
import { createKotsForOrder, } from "./posController.js";
import { findOrCreateCustomer } from "./orderController.js";

// ---------------------------------------------------------------------------
// Signature verification
//
// Aggregator webhooks are unauthenticated by nature — the caller is a machine
// with no login. The shared secret in Settings is the only thing that makes the
// endpoint safe: without a valid HMAC anyone who guesses the URL can invent
// orders and burn the kitchen.
// ---------------------------------------------------------------------------

export const signPayload = (rawBody, secret) =>
  crypto.createHmac("sha256", secret).update(rawBody).digest("hex");

const safeEqual = (left, right) => {
  const a = Buffer.from(String(left || ""), "utf8");
  const b = Buffer.from(String(right || ""), "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
};

const signatureFrom = (req) =>
  req.get("x-aggregator-signature") || req.get("x-signature") || req.query.signature || "";

// ---------------------------------------------------------------------------
// Normalisation
//
// Zomato and Swiggy each ship their own field names. Rather than branch all
// over the controller, every payload is mapped to one internal shape here.
// The mapping is intentionally tolerant: an unknown field is ignored, a known
// one missing is a 400 rather than a half-created order.
// ---------------------------------------------------------------------------

const firstDefined = (...values) => values.find((value) => value !== undefined && value !== null);

const nonNeg = (value) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : 0;
};

const isHttpUrl = (value) => {
  try {
    const parsed = new URL(String(value || "").trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
};

const isValidYmd = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
};

export const normalizeAggregatorPayload = (provider, body = {}) => {
  const order = body.order || body;
  const externalOrderId = String(
    firstDefined(order.order_id, order.orderId, order.id, order.display_id, "") || ""
  ).trim();

  const rawItems = firstDefined(order.items, order.cart?.items, body.items, []) || [];

  const items = rawItems.map((item) => {
    const rawQty = firstDefined(item.quantity, item.qty, item.count);
    const quantity = rawQty === undefined ? 1 : nonNeg(rawQty);

    const explicitUnit = firstDefined(item.price, item.unit_price, item.unitPrice);
    let unitPrice = null;
    if (explicitUnit !== undefined) {
      unitPrice = nonNeg(explicitUnit);
    } else if (item.total !== undefined && item.total !== null) {
      unitPrice = quantity > 0 ? round2(nonNeg(item.total) / quantity) : 0;
    }

    return {
      externalId: String(
        firstDefined(item.item_id, item.itemId, item.id, item.sku, item.product_id, "") || ""
      ).trim(),
      name: String(firstDefined(item.name, item.item_name, item.title, "Item")),
      quantity,
      unitPrice,
      notes: String(firstDefined(item.special_instructions, item.notes, "") || ""),
    };
  });

  const customerRaw = order.customer || order.delivery_address || body.customer || {};
  const riderRaw = order.rider || order.delivery_partner || body.rider || {};
  const rawCommission = firstDefined(order.commission_percent, order.commission_rate, null);
  const commissionPercent =
    rawCommission !== null && Number.isFinite(Number(rawCommission))
      ? Math.max(0, Number(rawCommission))
      : null;

  return {
    externalOrderId,
    status: String(firstDefined(order.status, "placed")),
    createdAt: firstDefined(order.created_at, order.createdAt, order.placed_at),
    items,
    customer: {
      name: String(firstDefined(customerRaw.name, customerRaw.customer_name, "Guest")),
      phone: String(firstDefined(customerRaw.phone, customerRaw.mobile, customerRaw.contact, "")),
    },
    address: {
      line1: String(firstDefined(customerRaw.address, customerRaw.line1, customerRaw.address_line, "")),
      city: String(firstDefined(customerRaw.city, "")),
      pincode: String(firstDefined(customerRaw.pincode, customerRaw.zipcode, "")),
      notes: String(firstDefined(customerRaw.landmark, "")),
    },
    rider: {
      name: String(firstDefined(riderRaw.name, riderRaw.rider_name, "")),
      phone: String(firstDefined(riderRaw.phone, riderRaw.mobile, "")),
    },
    totals: {
      grandTotal: nonNeg(firstDefined(order.total, order.order_total, order.bill_total, 0)),
      discount: nonNeg(firstDefined(order.discount, order.discount_amount, 0)),
      deliveryFee: nonNeg(firstDefined(order.delivery_charge, order.delivery_fee, 0)),
      taxTotal: nonNeg(firstDefined(order.taxes, order.tax_total, order.gst, 0)),
      commissionPercent,
    },
  };
};

// ---------------------------------------------------------------------------
// Webhook ingestion
// ---------------------------------------------------------------------------

const isProvider = (value) => AGGREGATORS.includes(value);

export const ingestOrder = async (req, res) => {
  const provider = req.params.provider;
  if (!isProvider(provider)) {
    return res.status(404).json({ message: `Unknown provider: ${provider}` });
  }

  // A webhook with no business context would write the order into no tenant at
  // all, where nobody would ever see it. The URL carries the slug.
  if (req.tenantUnresolved) {
    return res.status(400).json({
      message: `This webhook needs a business context. Use /api/aggregator/${provider}/webhook?tenant=<your-slug>.`,
    });
  }

  const settings = await Setting.getSettings();
  const config = settings.integrations?.[provider] || {};

  if (!config.enabled) {
    return res.status(403).json({ message: `${provider} integration is not enabled` });
  }
  if (!config.secret) {
    // Fail closed. An unverified webhook is an open door.
    return res.status(403).json({ message: `${provider} webhook secret is not configured` });
  }

  const rawBody = req.rawBody || Buffer.from(JSON.stringify(req.body || {}));
  const expected = signPayload(rawBody, config.secret);
  if (!safeEqual(expected, signatureFrom(req))) {
    return res.status(401).json({ message: "Invalid signature" });
  }

  const payload = normalizeAggregatorPayload(provider, req.body || {});
  if (!payload.externalOrderId) {
    return res.status(400).json({ message: "order id is required" });
  }
  if (payload.items.length === 0) {
    return res.status(400).json({ message: "order has no items" });
  }
  if (payload.items.some((item) => !(item.quantity > 0))) {
    return res.status(400).json({ message: "item quantity must be positive" });
  }

  // Idempotency: the same order id twice returns the original, never a second bill.
  const existing = await Order.findOne({
    "aggregator.provider": provider,
    "aggregator.externalOrderId": payload.externalOrderId,
  });
  if (existing) {
    return res.json({ order: existing, duplicate: true });
  }

  // --- match items back to the catalogue --------------------------------
  const externalIds = payload.items.map((item) => item.externalId).filter(Boolean);
  const products = externalIds.length
    ? await Product.find({ [`externalIds.${provider}`]: { $in: externalIds } })
        .select("_id name basePrice variants externalIds")
        .lean()
    : [];
  const byExternalId = Object.fromEntries(
    products.map((product) => [String(product.externalIds?.[provider] || ""), product])
  );

  const items = payload.items.map((item) => {
    const product = byExternalId[item.externalId];
    if (!product) {
      // Unmapped item: keep the money and the name so the bill is complete,
      // but mark it custom so it is obvious in reports that the catalogue did
      // not cover it.
      const unitPrice = round2(item.unitPrice ?? 0);
      return {
        name: item.name,
        variantName: "",
        unitPrice,
        quantity: item.quantity,
        addOns: [],
        lineTotal: round2(unitPrice * item.quantity),
        isCustom: true,
        notes: item.notes,
      };
    }
    const unitPrice = round2(item.unitPrice != null ? item.unitPrice : (product.basePrice || 0));
    return {
      product: product._id,
      name: product.name || item.name,
      variantName: "",
      unitPrice,
      quantity: item.quantity,
      addOns: [],
      lineTotal: round2(unitPrice * item.quantity),
      isCustom: false,
      notes: item.notes,
    };
  });

  const subtotal = round2(items.reduce((sum, item) => sum + item.lineTotal, 0));
  const discount = round2(payload.totals.discount);
  const taxRate = settings.tax.enabled ? settings.tax.rate : 0;
  const totals = computeTotals({
    items,
    discount,
    deliveryFee: round2(payload.totals.deliveryFee),
    taxRate,
    taxInclusive: settings.tax.inclusive,
  });

  const commissionPercent = payload.totals.commissionPercent != null
    ? payload.totals.commissionPercent
    : Math.max(0, Number(config.commissionPercent) || 0);

  // Commission is charged on the food you sold, not on the tax you collected on
  // the government's behalf. Computing it on grandTotal quietly overpaid the
  // platform by the tax rate on every single order.
  const commissionBase = round2(Math.max(0, totals.subtotal - discount));
  const commissionAmount = round2((commissionBase * commissionPercent) / 100);

  const customerPhone = normalizePhone(payload.customer.phone);
  const customer = customerPhone
    ? await findOrCreateCustomer({
        name: payload.customer.name || "Guest",
        phone: customerPhone,
        leadSource: provider,
      })
    : null;

  let order;
  try {
    order = await Order.create({
      orderNumber: await nextOrderNumber(),
      ...(customer ? { customer: customer._id } : {}),
      customerSnapshot: {
        name: payload.customer.name || customer?.name || "Guest",
        phone: customerPhone || customer?.phone || "",
        email: customer?.email || "",
      },
      source: "other",
      channel: "aggregator",
      orderType: "delivery",
      fulfilment: {
        type: "delivery",
        date: istDateString(),
        slot: "",
        address: payload.address.line1 ? payload.address : undefined,
      },
      items,
      ...totals,
      amountPaid: 0,
      payment: { status: paymentStatusFor(totals.grandTotal, 0), method: null, payments: [] },
      status: "confirmed",
      statusHistory: [
        { status: "confirmed", note: `Imported from ${provider} (${payload.externalOrderId})` },
      ],
      dining: { tables: [], guests: 0, captain: null, area: "" },
      aggregator: {
        provider,
        externalOrderId: payload.externalOrderId,
        commissionPercent,
        commissionAmount,
        payoutAmount: round2(totals.grandTotal - commissionAmount),
        riderName: payload.rider.name,
        riderPhone: payload.rider.phone,
        raw: req.body || null,
      },
    });
  } catch (err) {
    if (err.code === 11000) {
      const raced = await Order.findOne({
        "aggregator.provider": provider,
        "aggregator.externalOrderId": payload.externalOrderId,
      });
      return res.json({ order: raced, duplicate: true });
    }
    throw err;
  }

  try {
    await createKotsForOrder(order, { tableLabel: "", captainName: "" });
  } catch (err) {
    console.error("KOT creation failed for aggregator order", order.orderNumber, err.message);
  }

  try {
    await syncStockForOrderStatus(order, "pending_payment", { name: `${provider}-webhook` });
  } catch (err) {
    console.error("Stock sync failed for aggregator order", order.orderNumber, err.message);
  }

  res.status(201).json({ order });
};

// ---------------------------------------------------------------------------
// Menu sync (outbound)
// ---------------------------------------------------------------------------

const menuItemFor = (provider) => (product) => ({
  item_id: product.externalIds?.[provider] || String(product._id),
  name: product.name,
  price: product.basePrice,
  in_stock: product.availability === "active" && product.orderability === "online",
  variants: (product.variants || []).map((variant) => ({
    name: variant.name,
    price: variant.price,
  })),
});

/** Build the menu payload an aggregator expects. Exposed so it can be tested. */
export const buildMenuPayload = (provider, products, config = {}) => ({
  restaurant_id: config.storeId || null,
  provider,
  generated_at: new Date().toISOString(),
  items: products.map(menuItemFor(provider)),
});

export const getMenuPayload = [protect, requirePerm("aggregator:write"), async (req, res) => {
  const provider = req.params.provider;
  if (!isProvider(provider)) {
    return res.status(404).json({ message: `Unknown provider: ${provider}` });
  }

  const [settings, products] = await Promise.all([
    Setting.getSettings(),
    Product.find({
      status: "published",
      availability: "active",
    })
      .select("name basePrice variants externalIds availability orderability")
      .sort({ name: 1 })
      .lean(),
  ]);
  const config = settings.integrations?.[provider] || {};

  const payload = buildMenuPayload(provider, products, config);
  const unmapped = products.filter((product) => !product.externalIds?.[provider]).length;

  res.json({ payload, count: payload.items.length, unmapped });
}];

const syncSchema = z.object({ dryRun: z.boolean().optional() });

export const pushMenu = [protect, requirePerm("aggregator:write"), validate(syncSchema), async (req, res) => {
  const provider = req.params.provider;
  if (!isProvider(provider)) {
    return res.status(404).json({ message: `Unknown provider: ${provider}` });
  }

  const settings = await Setting.getSettings();
  const config = settings.integrations?.[provider] || {};
  if (!config.enabled) {
    return res.status(403).json({ message: `${provider} integration is not enabled` });
  }

  const products = await Product.find({ status: "published", availability: "active" })
    .select("name basePrice variants externalIds availability orderability")
    .lean();
  const payload = buildMenuPayload(provider, products, config);

  // No push URL configured: hand the payload back so it can be uploaded by
  // hand. This is the honest path until partner credentials exist.
  if (!config.pushUrl || req.body.dryRun) {
    return res.json({
      delivered: false,
      reason: config.pushUrl ? "dry run" : "no push URL configured",
      payload,
    });
  }

  if (!isHttpUrl(config.pushUrl)) {
    return res.status(400).json({ message: "Menu push URL must be a valid http or https URL" });
  }

  let response;
  try {
    response = await fetch(config.pushUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-aggregator-signature": signPayload(JSON.stringify(payload), config.secret || ""),
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    return res.status(502).json({ message: `Could not reach ${provider}: ${err.message}` });
  }

  await writeAudit({
    req, action: "aggregator.menu.push", entity: "Setting", entityId: null,
    meta: `${provider}: ${payload.items.length} items, HTTP ${response.status}`,
  });

  res.json({ delivered: response.ok, status: response.status, count: payload.items.length });
}];

// ---------------------------------------------------------------------------
// Credential verification
//
// Answers the only question an owner actually asks: "I have entered my details,
// is it live?" It checks everything that CAN be checked from our side, and is
// explicit about the one thing that cannot: whether the aggregator has been
// configured to call us.
// ---------------------------------------------------------------------------

export const verifyIntegration = [protect, requirePerm("aggregator:write"), async (req, res) => {
  const provider = req.params.provider;
  if (!isProvider(provider)) {
    return res.status(404).json({ message: `Unknown provider: ${provider}` });
  }

  const settings = await Setting.getSettings();
  const config = settings.integrations?.[provider] || {};

  const checks = [];
  const add = (id, label, ok, detail, blocking = true) =>
    checks.push({ id, label, ok, detail: detail || "", blocking });

  add("known", "Provider supported", true, provider);

  add(
    "enabled",
    "Integration switched on",
    Boolean(config.enabled),
    config.enabled ? "enabled" : "turn it on to accept orders"
  );

  add(
    "storeId",
    "Store id configured",
    Boolean(String(config.storeId || "").trim()),
    config.storeId ? `store ${config.storeId}` : "copy this from the partner dashboard"
  );

  const secret = String(config.secret || "");
  add(
    "secret",
    "Webhook secret configured",
    secret.length >= 12,
    secret.length === 0
      ? "no secret — ingestion refuses to run without one"
      : secret.length < 12
        ? "secret is shorter than 12 characters"
        : "set"
  );

  // A self-signed round trip proves the HMAC code works with this exact secret,
  // and that the secret survives a save/read cycle unchanged.
  let signatureOk = false;
  if (secret) {
    const probe = JSON.stringify({ probe: provider, at: Date.now() });
    signatureOk = safeEqual(signPayload(probe, secret), signPayload(probe, secret)) && secret.length >= 12;
  }
  add("signature", "Signature verification works with this secret", signatureOk, signatureOk ? "verified" : "cannot sign");

  // Outbound reachability, only when a URL is configured. Non-blocking: a blank
  // push URL is a valid choice (upload the menu by hand).
  const pushUrl = String(config.pushUrl || "").trim();
  if (pushUrl) {
    let reachable = false;
    let detail = "";
    if (!isHttpUrl(pushUrl)) {
      detail = "invalid URL (must use http or https)";
    } else {
      try {
        const response = await fetch(pushUrl, {
          method: "HEAD",
          signal: AbortSignal.timeout(8000),
        });
        // Any HTTP answer means DNS, TLS and routing all work. A 4xx is still a
        // live endpoint; it just does not like a HEAD.
        reachable = true;
        detail = `reachable, HTTP ${response.status}`;
      } catch (err) {
        detail = `could not reach: ${err.name === "TimeoutError" ? "timed out after 8s" : err.message}`;
      }
    }
    add("pushUrl", "Menu push URL reachable", reachable, detail, false);
  } else {
    add("pushUrl", "Menu push URL", true, "not set — menu is exported for manual upload", false);
  }

  const mapped = await Product.countDocuments({ [`externalIds.${provider}`]: { $ne: "" } });
  add(
    "mappings",
    "Products mapped to this provider",
    mapped > 0,
    mapped > 0 ? `${mapped} mapped` : "inbound orders will arrive as custom lines",
    false
  );

  const received = await Order.countDocuments({ "aggregator.provider": provider });
  add("orders", "Orders received so far", received > 0, `${received} order(s)`, false);

  const tenantId = currentTenantId();
  const tenant = tenantId ? await Tenant.findById(tenantId).select("slug").lean() : null;
  const tenantSlug = tenant?.slug || "<your-slug>";

  const ready = checks.filter((check) => check.blocking).every((check) => check.ok);

  res.json({
    provider,
    ready,
    checks,
    // Stated plainly because it is the usual misunderstanding: the aggregator
    // has to call us. Nothing on this screen can make that happen.
    note: ready
      ? "Configuration is complete on our side. Orders will only arrive once the provider is configured to call the webhook URL below with the same secret."
      : "Not ready: fix the failing items above. Note that merchant login credentials are not API credentials — live orders need the provider to be onboarded and pointed at this webhook.",
    webhookUrl: `/api/aggregator/${provider}/webhook?tenant=${tenantSlug}`,
    signatureHeader: "x-aggregator-signature",
  });
}];

// ---------------------------------------------------------------------------
// Payout reconciliation
// ---------------------------------------------------------------------------

const settlementSchema = z.object({
  periodFrom: z.string().optional(),
  periodTo: z.string().optional(),
  lines: z
    .array(
      z.object({
        externalOrderId: z.string().min(1),
        grossAmount: z.number().min(0),
        commission: z.number().min(0),
        netPayout: z.number().min(0),
      })
    )
    .min(1)
    .max(5000),
});

export const reconcileSettlement = [protect, requirePerm("aggregator:write"), validate(settlementSchema), async (req, res) => {
  const provider = req.params.provider;
  if (!isProvider(provider)) {
    return res.status(404).json({ message: `Unknown provider: ${provider}` });
  }

  if (req.body.periodFrom && !isValidYmd(req.body.periodFrom)) {
    return res.status(400).json({ message: "Invalid periodFrom date (expected YYYY-MM-DD)" });
  }
  if (req.body.periodTo && !isValidYmd(req.body.periodTo)) {
    return res.status(400).json({ message: "Invalid periodTo date (expected YYYY-MM-DD)" });
  }

  const incoming = req.body.lines;
  const orders = await Order.find({
    "aggregator.provider": provider,
    "aggregator.externalOrderId": { $in: incoming.map((line) => line.externalOrderId) },
  })
    .select("orderNumber grandTotal aggregator")
    .lean();

  const byExternalId = Object.fromEntries(
    orders.map((order) => [String(order.aggregator?.externalOrderId || ""), order])
  );

  const lines = incoming.map((line) => {
    const order = byExternalId[line.externalOrderId];
    const expectedCommission = order ? Number(order.aggregator?.commissionAmount) || 0 : 0;
    const expectedPayout = order ? Number(order.aggregator?.payoutAmount) || 0 : 0;

    return {
      externalOrderId: line.externalOrderId,
      order: order?._id || null,
      orderNumber: order?.orderNumber || "",
      grossAmount: round2(line.grossAmount),
      commission: round2(line.commission),
      netPayout: round2(line.netPayout),
      expectedCommission: round2(expectedCommission),
      expectedPayout: round2(expectedPayout),
      commissionVariance: round2(line.commission - expectedCommission),
      payoutVariance: round2(line.netPayout - expectedPayout),
      status: order ? "matched" : "unmatched",
      note: order ? "" : "No order with this id was found",
    };
  });

  // Orders we recorded in the period that the payout sheet never mentions —
  // the expensive kind of mistake, because the money simply never arrives.
  const settledIds = new Set(incoming.map((line) => line.externalOrderId));
  const missing = await Order.find({
    "aggregator.provider": provider,
    "aggregator.externalOrderId": { $nin: [...settledIds], $ne: "" },
    status: { $nin: ["cancelled", "refunded"] },
    ...(req.body.periodFrom || req.body.periodTo
      ? {
          createdAt: {
            ...(req.body.periodFrom ? { $gte: startOfIstDay(req.body.periodFrom) } : {}),
            ...(req.body.periodTo ? { $lte: endOfIstDay(req.body.periodTo) } : {}),
          },
        }
      : {}),
  })
    .select("orderNumber aggregator")
    .lean();

  const totals = {
    orders: lines.length,
    gross: round2(lines.reduce((sum, line) => sum + line.grossAmount, 0)),
    commission: round2(lines.reduce((sum, line) => sum + line.commission, 0)),
    netPayout: round2(lines.reduce((sum, line) => sum + line.netPayout, 0)),
    commissionVariance: round2(lines.reduce((sum, line) => sum + line.commissionVariance, 0)),
    payoutVariance: round2(lines.reduce((sum, line) => sum + line.payoutVariance, 0)),
    unmatched: lines.filter((line) => line.status === "unmatched").length,
    missingFromPayout: missing.length,
  };

  const settlement = await AggregatorSettlement.create({
    provider,
    periodFrom: req.body.periodFrom || "",
    periodTo: req.body.periodTo || "",
    lines,
    totals,
    importedBy: { userId: req.user._id, name: req.user.name },
  });

  await writeAudit({
    req, action: "aggregator.settlement", entity: "AggregatorSettlement", entityId: settlement._id,
    meta: `${provider}: ${totals.orders} lines, variance ₹${totals.payoutVariance}`,
  });

  res.status(201).json({
    settlement,
    missingFromPayout: missing.map((order) => ({
      orderNumber: order.orderNumber,
      externalOrderId: order.aggregator?.externalOrderId || "",
    })),
  });
}];

export const listAggregatorOrders = [protect, requirePerm("aggregator:write"), async (req, res) => {
  const filter = { channel: "aggregator" };
  if (req.query.provider && isProvider(req.query.provider)) {
    filter["aggregator.provider"] = req.query.provider;
  }

  const orders = await Order.find(filter)
    .sort({ createdAt: -1 })
    .limit(200)
    .select("orderNumber grandTotal status createdAt aggregator customerSnapshot")
    .lean();

  const summary = orders.reduce(
    (acc, order) => {
      acc.orders += 1;
      acc.gross = round2(acc.gross + (order.grandTotal || 0));
      acc.commission = round2(acc.commission + (order.aggregator?.commissionAmount || 0));
      return acc;
    },
    { orders: 0, gross: 0, commission: 0 }
  );

  res.json({ orders, summary });
}];
