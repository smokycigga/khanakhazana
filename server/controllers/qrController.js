import crypto from "crypto";
import { z } from "zod";

import Order from "../models/Order.js";
import Table from "../models/Table.js";
import Outlet from "../models/Outlet.js";
import Product from "../models/Product.js";
import Setting from "../models/Setting.js";
import { PAYMENT_METHODS } from "../config/constants.js";
import { validate } from "../middleware/validate.js";
import { runWithContext } from "../models/base.js";
import { nextOrderNumber } from "../utils/numbers.js";
import { computeTotals, lineTotal, paymentStatusFor, round2 } from "../utils/pricing.js";
import { quantitySchema } from "../utils/quantity.js";
import { istDateString } from "../utils/dates.js";
import { normalizePhone } from "../utils/misc.js";
import { createKotsForOrder } from "./posController.js";
import { findOrCreateCustomer } from "./orderController.js";
import { deductAdditionalItemsForOrder, syncStockForOrderStatus } from "../utils/inventory.js";

// ---------------------------------------------------------------------------
// QR ordering.
//
// A guest scans a code on the table, sees the menu and orders without a login.
// The QR carries an opaque per-table token, not a table id: the token is the
// credential, so it must be long and random, and the tenant is derived from it
// rather than from the request.
// ---------------------------------------------------------------------------

export const newQrToken = () => crypto.randomBytes(16).toString("hex");

/**
 * Resolve a QR token to its table, outlet and tenant.
 *
 * Deliberately unscoped: the token is the only thing the guest has, so the
 * lookup cannot depend on a tenant context that does not exist yet. Everything
 * after this point runs inside the tenant the token resolved to.
 */
const resolveToken = async (token) => {
  if (!token || !/^[a-f0-9]{16,64}$/i.test(token)) return null;

  // Do not .populate("outlet") while tenant context is NO_TENANT — the tenancy
  // plugin would scope the populated Outlet query to NO_TENANT and drop it.
  const table = await Table.findOne({ qrToken: token, active: true })
    .setOptions({ skipTenant: true })
    .lean();

  if (!table) return null;
  if (table.outlet) {
    table.outlet = await Outlet.findById(table.outlet)
      .setOptions({ skipTenant: true })
      .select("name")
      .lean();
  }
  return table;
};

const publicMenuFor = async (outletId) => {
  const filter = { status: "published", availability: "active", orderability: "online" };
  if (outletId) {
    filter.$or = [{ outlets: { $size: 0 } }, { outlets: outletId }];
  }

  const products = await Product.find(filter)
    .select("name basePrice variants addOns category")
    .populate("category", "name")
    .sort({ name: 1 })
    .lean();

  return products.map((product) => ({
    _id: product._id,
    name: product.name,
    price: product.basePrice,
    category: product.category?.name || "Menu",
    variants: (product.variants || []).map((variant) => ({ name: variant.name, price: variant.price })),
    addOns: (product.addOns || []).map((addOn) => ({ name: addOn.name, price: addOn.price })),
  }));
};

export const getQrMenu = async (req, res) => {
  const table = await resolveToken(req.params.token);
  if (!table) {
    return res.status(404).json({ message: "This QR code is not valid. Please ask a member of staff." });
  }

  const context = {
    tenantId: table.tenant ? String(table.tenant) : null,
    outletId: table.outlet?._id ? String(table.outlet._id) : null,
  };

  const payload = await runWithContext(context, async () => {
    const settings = await Setting.getSettings();
    return {
      store: {
        name: settings.store?.name || "Our restaurant",
        phone: settings.store?.phone || "",
        currency: "INR",
      },
      table: { name: table.name, area: table.area, seats: table.seats, status: table.status },
      menu: await publicMenuFor(context.outletId),
      // A guest at an occupied table is joining an open tab, not starting one.
      openTab: Boolean(table.currentOrder),
    };
  });

  res.json(payload);
};

const orderSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().regex(/^[0-9a-fA-F]{24}$/, "must be a valid id"),
        variantName: z.string().optional(),
        quantity: quantitySchema,
        addOns: z.array(z.string()).optional(),
        notes: z.string().max(300).optional(),
      })
    )
    .min(1)
    .max(40),
  guests: z.number().int().min(1).max(40).optional(),
  name: z.string().max(80).optional(),
  phone: z.string().max(20).optional(),
  notes: z.string().max(500).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
});

export const placeQrOrder = [validate(orderSchema), async (req, res) => {
  const table = await resolveToken(req.params.token);
  if (!table) {
    return res.status(404).json({ message: "This QR code is not valid. Please ask a member of staff." });
  }
  if (table.status === "cleaning") {
    return res.status(409).json({ message: "This table is being cleaned. A member of staff will seat you shortly." });
  }

  const context = {
    tenantId: table.tenant ? String(table.tenant) : null,
    outletId: table.outlet?._id ? String(table.outlet._id) : (table.outlet ? String(table.outlet) : null),
  };

  const result = await runWithContext(context, async () => {
    const settings = await Setting.getSettings();

    // Prices come from the catalogue, never from the guest's device.
    const ids = [...new Set(req.body.items.map((item) => item.productId))];
    const products = await Product.find({ _id: { $in: ids } }).lean();
    const byId = new Map(products.map((product) => [String(product._id), product]));

    const items = [];
    for (const line of req.body.items) {
      const product = byId.get(line.productId);
      if (
        !product ||
        product.status !== "published" ||
        product.availability !== "active" ||
        product.orderability !== "online"
      ) {
        return { error: "One of the items is no longer available. Please refresh the menu." };
      }
      if (
        context.outletId &&
        product.outlets?.length &&
        !product.outlets.some((id) => String(id) === context.outletId)
      ) {
        return { error: `${product.name} is not available at this outlet.` };
      }

      const variants = product.variants || [];
      const variant = line.variantName ? variants.find((candidate) => candidate.name === line.variantName) : null;
      if (variantNameRequired(variants, line.variantName)) {
        return { error: `Please choose a size for ${product.name}` };
      }
      if (line.variantName && !variant) {
        return { error: `That size is not available for ${product.name}` };
      }

      const requestedAddOns = line.addOns || [];
      if (new Set(requestedAddOns).size !== requestedAddOns.length) {
        return { error: `Duplicate add-ons are not allowed for ${product.name}` };
      }
      const availableAddOns = product.addOns || [];
      const unknownAddOn = requestedAddOns.find((name) => !availableAddOns.some((addOn) => addOn.name === name));
      if (unknownAddOn) {
        return { error: `Add-on "${unknownAddOn}" not available for ${product.name}` };
      }
      const addOns = requestedAddOns.map((name) => {
        const addOn = availableAddOns.find((candidate) => candidate.name === name);
        return { name: addOn.name, price: addOn.price };
      });

      const unitPrice = variant ? variant.price : product.basePrice;
      items.push({
        product: product._id,
        name: product.name,
        variantName: variant?.name || "",
        unitPrice,
        quantity: line.quantity,
        addOns,
        lineTotal: lineTotal({ unitPrice, quantity: line.quantity, addOns }),
        hsn: product.hsn || "",
        taxRate: product.taxRate ?? null,
        isCustom: false,
        notes: line.notes || "",
      });
    }

    const rawPhone = String(req.body.phone || "").trim();
    const normalizedPhone = rawPhone ? normalizePhone(rawPhone) : "";
    if (rawPhone && normalizedPhone.length < 8) {
      return { error: "Please enter a valid phone number" };
    }

    // If the table already has an open dine-in order, append the new round to
    // that tab rather than overwriting currentOrder and orphaning the earlier bill.
    let existingOrder = null;
    if (table.currentOrder) {
      const candidate = await Order.findById(table.currentOrder);
      if (
        candidate &&
        candidate.orderType === "dine_in" &&
        !["completed", "cancelled", "refunded"].includes(candidate.status)
      ) {
        existingOrder = candidate;
      }
    }

    if (existingOrder) {
      existingOrder.items.push(...items);
      const totals = computeTotals({
        items: existingOrder.items,
        discount: existingOrder.discount || 0,
        deliveryFee: existingOrder.deliveryFee || 0,
        taxRate: settings.tax?.enabled ? settings.tax.rate : 0,
        taxInclusive: settings.tax?.inclusive,
      });
      Object.assign(existingOrder, totals);
      existingOrder.payment.status = paymentStatusFor(existingOrder.grandTotal, existingOrder.amountPaid || 0);
      if (req.body.guests) {
        existingOrder.dining.guests = Math.max(existingOrder.dining?.guests || 0, req.body.guests);
      }
      if (req.body.notes) {
        existingOrder.specialInstructions = [existingOrder.specialInstructions, req.body.notes]
          .filter(Boolean)
          .join(" | ")
          .slice(0, 1000);
      }
      existingOrder.statusHistory.push({
        status: existingOrder.status,
        note: "Additional items placed by guest from table QR",
      });
      await existingOrder.save();

      await createKotsForOrder(
        {
          _id: existingOrder._id,
          orderNumber: existingOrder.orderNumber,
          orderType: existingOrder.orderType,
          items,
        },
        { tableLabel: table.name, captainName: "" }
      );
      try {
        await deductAdditionalItemsForOrder(existingOrder, items, { name: "qr-guest" });
      } catch (err) {
        console.error("Incremental stock sync failed for QR order", existingOrder.orderNumber, err.message);
      }

      return { order: existingOrder, appended: true };
    }

    const totals = computeTotals({
      items,
      discount: 0,
      taxRate: settings.tax?.enabled ? settings.tax.rate : 0,
      taxInclusive: settings.tax?.inclusive,
    });

    const customer = normalizedPhone
      ? await findOrCreateCustomer({
          name: req.body.name || "Guest",
          phone: normalizedPhone,
          leadSource: "qr",
        })
      : null;

    const order = await Order.create({
      orderNumber: await nextOrderNumber(),
      ...(customer ? { customer: customer._id } : {}),
      customerSnapshot: {
        name: req.body.name || customer?.name || "Guest",
        phone: normalizedPhone || customer?.phone || "",
        email: customer?.email || "",
      },
      source: "walk_in",
      channel: "dine_in",
      orderType: "dine_in",
      fulfilment: { type: "dine_in", date: istDateString(), slot: "" },
      items,
      ...totals,
      amountPaid: 0,
      payment: { status: paymentStatusFor(totals.grandTotal, 0), method: null, payments: [] },
      status: "confirmed",
      statusHistory: [{ status: "confirmed", note: "Placed by guest from table QR" }],
      dining: { tables: [table._id], guests: req.body.guests || 0, captain: null, area: table.area || "" },
      specialInstructions: req.body.notes || "",
    });

    // The table is now this guest's.
    await Table.updateOne({ _id: table._id }, { $set: { status: "occupied", currentOrder: order._id } });

    await createKotsForOrder(order, { tableLabel: table.name, captainName: "" });
    try {
      await syncStockForOrderStatus(order, "pending_payment", { name: "qr-guest" });
    } catch (err) {
      console.error("Stock sync failed for QR order", order.orderNumber, err.message);
    }

    return { order };
  });

  if (result.error) return res.status(400).json({ message: result.error });

  res.status(201).json({
    order: {
      _id: result.order._id,
      orderNumber: result.order.orderNumber,
      subtotal: result.order.subtotal,
      taxTotal: result.order.taxTotal,
      grandTotal: result.order.grandTotal,
      items: result.order.items,
    },
    message: "Order sent to the kitchen",
  });
}];

const variantNameRequired = (variants, variantName) => variants.length > 0 && !variantName;
