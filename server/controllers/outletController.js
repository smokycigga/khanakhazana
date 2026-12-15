import { z } from "zod";

import Outlet from "../models/Outlet.js";
import Order from "../models/Order.js";
import Product from "../models/Product.js";
import User from "../models/User.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { PERMISSIONS } from "../middleware/permissions.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { round2 } from "../utils/pricing.js";
import { currentOutletId } from "../models/base.js";

const objectIdSchema = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

const outletSchema = z.object({
  name: z.string().min(1).max(120),
  code: z.string().max(20).optional(),
  phone: z.string().max(20).optional(),
  address: z
    .object({
      line1: z.string().optional(),
      city: z.string().optional(),
      pincode: z.string().optional(),
    })
    .optional(),
  active: z.boolean().optional(),
});

export const listOutlets = [protect, requirePerm("outlets:read"), async (req, res) => {
  const allOutlets = await Outlet.find().sort({ isDefault: -1, name: 1 }).lean();
  const outlets = allOutlets.filter((outlet) => req.user.canSeeOutlet(outlet._id));
  const canSeeAnalytics = PERMISSIONS["analytics:read"].includes(req.user.role);

  let byOutlet = {};
  if (canSeeAnalytics && outlets.length > 0) {
    // Order counts per outlet, so the switcher can show which branch is busy.
    const counts = await Order.aggregate([
      {
        $match: {
          outlet: { $in: outlets.map((o) => o._id) },
          status: { $nin: ["cancelled", "refunded"] },
        },
      },
      { $group: { _id: "$outlet", orders: { $sum: 1 }, sales: { $sum: "$grandTotal" } } },
    ]);
    byOutlet = Object.fromEntries(
      counts.map((row) => [String(row._id), { orders: row.orders, sales: round2(row.sales) }])
    );
  }

  const current = currentOutletId();
  res.json({
    outlets: outlets.map((outlet) =>
      canSeeAnalytics
        ? { ...outlet, stats: byOutlet[String(outlet._id)] || { orders: 0, sales: 0 } }
        : outlet
    ),
    current: current && req.user.canSeeOutlet(current) ? current : null,
  });
}];

export const createOutlet = [protect, requirePerm("outlets:write"), validate(outletSchema), async (req, res) => {
  const outlet = await Outlet.create({ ...req.body, name: req.body.name.trim() });
  await writeAudit({ req, action: "outlet.create", entity: "Outlet", entityId: outlet._id, meta: outlet.name });
  res.status(201).json({ outlet });
}];

export const updateOutlet = [protect, requirePerm("outlets:write"), validate(outletSchema.partial()), async (req, res) => {
  const outlet = await Outlet.findById(req.params.id);
  if (!outlet) return res.status(404).json({ message: "Outlet not found" });

  const before = outlet.toObject();
  Object.assign(outlet, req.body);
  if (req.body.name) outlet.name = req.body.name.trim();
  await outlet.save();

  await writeAudit({
    req, action: "outlet.update", entity: "Outlet", entityId: outlet._id,
    before, after: outlet.toObject(), fields: ["name", "code", "phone", "address", "active"],
  });
  res.json({ outlet });
}];

export const removeOutlet = [protect, requirePerm("outlets:write"), async (req, res) => {
  const outlet = await Outlet.findById(req.params.id);
  if (!outlet) return res.status(404).json({ message: "Outlet not found" });

  const [orders, staff] = await Promise.all([
    Order.countDocuments({ outlet: outlet._id }),
    User.countDocuments({ $or: [{ outlets: outlet._id }, { defaultOutlet: outlet._id }] }),
  ]);

  // Deleting an outlet that has trading history would orphan its orders and
  // quietly change every consolidated report.
  if (orders > 0 || staff > 0) {
    outlet.active = false;
    await outlet.save();
    await writeAudit({ req, action: "outlet.archive", entity: "Outlet", entityId: outlet._id });
    return res.json({
      outlet,
      archived: true,
      message: `Outlet has ${orders} order(s) and ${staff} staff member(s), so it was archived instead of deleted`,
    });
  }

  await outlet.deleteOne();
  await writeAudit({ req, action: "outlet.delete", entity: "Outlet", entityId: outlet._id });
  res.json({ message: "Outlet deleted" });
}];

// ---------------------------------------------------------------------------
// Catalogue sync across restaurants
//
// The catalogue is shared at tenant level, so a new item is already available
// everywhere. What a chain actually needs is the opposite: choosing which
// branches sell which items. These two calls manage that list.
// ---------------------------------------------------------------------------

const assignSchema = z.object({
  productIds: z.array(objectIdSchema).min(1).max(500),
});

export const assignProducts = [protect, requirePerm("outlets:write"), validate(assignSchema), async (req, res) => {
  const outlet = await Outlet.findById(req.params.id);
  if (!outlet) return res.status(404).json({ message: "Outlet not found" });

  const result = await Product.updateMany(
    { _id: { $in: req.body.productIds } },
    { $addToSet: { outlets: outlet._id } }
  );

  await writeAudit({
    req, action: "outlet.assignProducts", entity: "Outlet", entityId: outlet._id,
    meta: `${result.modifiedCount} product(s)`,
  });

  res.json({ assigned: result.modifiedCount, outlet });
}];

export const unassignProducts = [protect, requirePerm("outlets:write"), validate(assignSchema), async (req, res) => {
  const outlet = await Outlet.findById(req.params.id);
  if (!outlet) return res.status(404).json({ message: "Outlet not found" });

  const result = await Product.updateMany(
    { _id: { $in: req.body.productIds } },
    { $pull: { outlets: outlet._id } }
  );

  await writeAudit({
    req, action: "outlet.unassignProducts", entity: "Outlet", entityId: outlet._id,
    meta: `${result.modifiedCount} product(s)`,
  });

  res.json({ unassigned: result.modifiedCount, outlet });
}];

// ---------------------------------------------------------------------------
// Consolidated view across restaurants
// ---------------------------------------------------------------------------

export const consolidated = [protect, requirePerm("outlets:read"), async (req, res) => {
  const from = req.query.from ? new Date(req.query.from) : new Date(Date.now() - 30 * 864e5);
  const to = req.query.to ? new Date(`${req.query.to}T23:59:59.999Z`) : new Date();

  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return res.status(400).json({ message: "Invalid date range" });
  }

  // Keep route-level outlets:read compatibility while preventing staff without
  // analytics:read from viewing chain-wide financial revenue.
  if (!PERMISSIONS["analytics:read"].includes(req.user.role)) {
    return res.json({
      from,
      to,
      byOutlet: [],
      totals: { orders: 0, sales: 0, guests: 0 },
    });
  }

  const allOutlets = await Outlet.find().select("name code").lean();
  const visibleOutlets = allOutlets.filter((outlet) => req.user.canSeeOutlet(outlet._id));
  const restricted = req.user.role !== "owner" && req.user.outlets?.length > 0;

  const match = {
    createdAt: { $gte: from, $lte: to },
    status: { $nin: ["cancelled", "refunded"] },
    ...(restricted ? { outlet: { $in: visibleOutlets.map((o) => o._id) } } : {}),
  };

  const rows = await Order.aggregate([
    { $match: match },
    {
      $group: {
        _id: "$outlet",
        orders: { $sum: 1 },
        sales: { $sum: "$grandTotal" },
        guests: { $sum: "$dining.guests" },
      },
    },
    { $sort: { sales: -1 } },
  ]);

  const byId = Object.fromEntries(visibleOutlets.map((outlet) => [String(outlet._id), outlet]));

  const byOutlet = rows.map((row) => ({
    outletId: row._id,
    name: byId[String(row._id)]?.name || "Unassigned",
    code: byId[String(row._id)]?.code || "",
    orders: row.orders,
    sales: round2(row.sales),
    guests: row.guests || 0,
    averageBill: row.orders ? round2(row.sales / row.orders) : 0,
  }));

  res.json({
    from,
    to,
    byOutlet,
    totals: {
      orders: byOutlet.reduce((sum, row) => sum + row.orders, 0),
      sales: round2(byOutlet.reduce((sum, row) => sum + row.sales, 0)),
      guests: byOutlet.reduce((sum, row) => sum + row.guests, 0),
    },
  });
}];
