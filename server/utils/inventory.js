import mongoose from "mongoose";

import Ingredient from "../models/Ingredient.js";
import Recipe from "../models/Recipe.js";
import StockLedger from "../models/StockLedger.js";

// ---------------------------------------------------------------------------
// Pure helpers
//
// Kept free of database access so the arithmetic can be tested directly. The
// money in this file is stock, not rupees, but the same rule applies: the
// calculation is the part that has to be provably right.
// ---------------------------------------------------------------------------

// Quantities are fractional (0.5 kg of butter, 2.5 litres of cream). Three
// decimal places is finer than any kitchen scale and stops float noise from
// accumulating into a ledger that no longer sums.
export const round3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;

export const recipeKey = (productId, variantName = "") =>
  `${String(productId)}::${String(variantName || "").trim()}`;

// A recipe's lines describe one full run. If a run yields 12 units, each unit
// costs a twelfth of each line.
//
// A missing, zero or negative yield is treated as one unit. The schema already
// refuses to store 0, so this only guards legacy or hand-edited rows — but the
// alternative (dividing by zero) would poison a whole order's usage with NaN.
export const perUnitQty = (lineQty, yieldQty = 1) => {
  const qty = Number(lineQty) || 0;
  const produced = Number(yieldQty);
  return produced > 0 ? qty / produced : qty;
};

/**
 * Total ingredient draw for a set of order lines.
 *
 * @param {Array} items        order.items — each { product, variantName, quantity }
 * @param {Map}   recipesByKey recipeKey() -> recipe document
 * @returns {Map<string, number>} ingredientId -> quantity to deduct
 */
export const computeUsage = (items = [], recipesByKey = new Map()) => {
  const usage = new Map();

  for (const item of items) {
    if (!item?.product) continue; // custom / free-text lines have no recipe

    const units = Number(item.quantity) || 0;
    if (units <= 0) continue;

    // Exact variant recipe first, then the base recipe as a fallback.
    const recipe =
      recipesByKey.get(recipeKey(item.product, item.variantName)) ||
      recipesByKey.get(recipeKey(item.product, ""));
    if (!recipe || !Array.isArray(recipe.lines) || recipe.lines.length === 0) continue;

    for (const line of recipe.lines) {
      const total = perUnitQty(line.qty, recipe.yieldQty) * units;
      if (!Number.isFinite(total) || total <= 0) continue;
      const id = String(line.ingredient);
      usage.set(id, round3((usage.get(id) || 0) + total));
    }
  }

  return usage;
};

export const isLowStock = (ingredient) => {
  if (!ingredient) return false;
  const reorder = Number(ingredient.reorderLevel) || 0;
  if (reorder <= 0) return false;
  return (Number(ingredient.currentStock) || 0) <= reorder;
};

export const stockValueOf = (ingredients = []) =>
  Math.round(
    ingredients.reduce(
      (sum, ing) => sum + (Number(ing.currentStock) || 0) * (Number(ing.costPerUnit) || 0),
      0
    ) * 100
  ) / 100;

// Statuses at which goods are considered committed to the kitchen. Deduction
// happens on the first of these; anything earlier (pending_payment) has not
// been promised to a customer yet.
export const DEDUCTING_STATUSES = [
  "confirmed",
  "in_preparation",
  "ready",
  "out_for_delivery",
  "completed",
];

export const statusConsumesStock = (status) => DEDUCTING_STATUSES.includes(status);

// ---------------------------------------------------------------------------
// Database operations
// ---------------------------------------------------------------------------

const actorOf = (actor) => ({
  userId: actor?.userId || actor?._id || null,
  name: actor?.name || "system",
});

/** Load every recipe that could apply to an order's products. */
export const loadRecipesFor = async (items = [], session = null) => {
  const ids = [...new Set(items.filter((i) => i?.product).map((i) => String(i.product)))];
  if (ids.length === 0) return new Map();

  const query = Recipe.find({ product: { $in: ids }, active: true });
  if (session) query.session(session);
  const recipes = await query.lean();

  const map = new Map();
  for (const recipe of recipes) {
    map.set(recipeKey(recipe.product, recipe.variantName), recipe);
  }
  return map;
};

/**
 * Draw down stock for an order, once per active confirmation cycle.
 *
 * All ledger checks and updates run inside a transaction so concurrent
 * transitions serialize and cannot double-deduct. If an order was previously
 * cancelled/restored (net ledger delta == 0) and is re-confirmed, it deducts
 * again cleanly.
 */
export const deductStockForOrder = async (order, actor = null) => {
  if (!order?._id) return { skipped: true, reason: "no-order" };

  const by = actorOf(actor);
  const session = await mongoose.startSession();
  let earlyResult = null;
  let applied = [];

  try {
    await session.withTransaction(async () => {
      earlyResult = null;
      applied = [];

      const entries = await StockLedger.find({
        refType: "order",
        refId: order._id,
        reason: { $in: ["consumption", "return"] },
      })
        .select("ingredient delta reason")
        .session(session)
        .lean();

      const netByIngredient = new Map();
      for (const entry of entries) {
        const key = String(entry.ingredient);
        netByIngredient.set(key, round3((netByIngredient.get(key) || 0) + (Number(entry.delta) || 0)));
      }
      const currentlyDeducted = [...netByIngredient.values()].some((net) => net < -0.0005);
      if (currentlyDeducted) {
        earlyResult = { skipped: true, reason: "already-deducted" };
        return;
      }

      const recipes = await loadRecipesFor(order.items || [], session);
      if (recipes.size === 0) {
        earlyResult = { skipped: true, reason: "no-recipes" };
        return;
      }

      const usage = computeUsage(order.items || [], recipes);
      if (usage.size === 0) {
        earlyResult = { skipped: true, reason: "no-recipe-match" };
        return;
      }

      for (const [ingredientId, qty] of usage) {
        // findOneAndUpdate keeps the decrement atomic, so two orders confirmed
        // at the same instant cannot both read the same starting balance.
        const updated = await Ingredient.findOneAndUpdate(
          { _id: ingredientId },
          { $inc: { currentStock: -qty } },
          { new: true, session }
        );
        if (!updated) continue; // ingredient deleted since the recipe was written

        await StockLedger.create(
          [
            {
              ingredient: updated._id,
              delta: -qty,
              reason: "consumption",
              refType: "order",
              refId: order._id,
              balanceAfter: round3(updated.currentStock),
              note: `Order ${order.orderNumber || ""}`.trim(),
              by,
            },
          ],
          { session }
        );

        applied.push({
          ingredient: updated._id,
          name: updated.name,
          unit: updated.unit,
          qty,
          balanceAfter: round3(updated.currentStock),
        });
      }
    });
  } finally {
    await session.endSession();
  }

  if (earlyResult) return earlyResult;
  return { skipped: false, deducted: applied.length, lines: applied };
};

/**
 * Deduct stock incrementally when additional items are appended to an already
 * confirmed open order (e.g. second QR round at a dine-in table).
 */
export const deductAdditionalItemsForOrder = async (order, items = [], actor = null) => {
  if (!order?._id) return { skipped: true, reason: "no-order" };
  if (!Array.isArray(items) || items.length === 0) return { skipped: true, reason: "no-items" };

  const by = actorOf(actor);
  const session = await mongoose.startSession();
  let earlyResult = null;
  let applied = [];

  try {
    await session.withTransaction(async () => {
      earlyResult = null;
      applied = [];

      const recipes = await loadRecipesFor(items, session);
      if (recipes.size === 0) {
        earlyResult = { skipped: true, reason: "no-recipes" };
        return;
      }

      const usage = computeUsage(items, recipes);
      if (usage.size === 0) {
        earlyResult = { skipped: true, reason: "no-recipe-match" };
        return;
      }

      for (const [ingredientId, qty] of usage) {
        const updated = await Ingredient.findOneAndUpdate(
          { _id: ingredientId },
          { $inc: { currentStock: -qty } },
          { new: true, session }
        );
        if (!updated) continue;

        await StockLedger.create(
          [
            {
              ingredient: updated._id,
              delta: -qty,
              reason: "consumption",
              refType: "order",
              refId: order._id,
              balanceAfter: round3(updated.currentStock),
              note: `Added items to ${order.orderNumber || ""}`.trim(),
              by,
            },
          ],
          { session }
        );

        applied.push({
          ingredient: updated._id,
          name: updated.name,
          unit: updated.unit,
          qty,
          balanceAfter: round3(updated.currentStock),
        });
      }
    });
  } finally {
    await session.endSession();
  }

  if (earlyResult) return earlyResult;
  return { skipped: false, deducted: applied.length, lines: applied };
};

/**
 * Put stock back when a confirmed order is cancelled or refunded.
 *
 * Reverses the net unreturned consumption from the ledger inside a transaction
 * so concurrent calls or multiple confirm->cancel cycles never over-restore.
 */
export const restoreStockForOrder = async (order, actor = null) => {
  if (!order?._id) return { skipped: true, reason: "no-order" };

  const by = actorOf(actor);
  const session = await mongoose.startSession();
  let earlyResult = null;
  let applied = [];

  try {
    await session.withTransaction(async () => {
      earlyResult = null;
      applied = [];

      const entries = await StockLedger.find({
        refType: "order",
        refId: order._id,
        reason: { $in: ["consumption", "return"] },
      })
        .select("ingredient delta reason")
        .session(session)
        .lean();

      if (!entries.some((entry) => entry.reason === "consumption")) {
        earlyResult = { skipped: true, reason: "nothing-consumed" };
        return;
      }

      const netByIngredient = new Map();
      for (const entry of entries) {
        const key = String(entry.ingredient);
        netByIngredient.set(key, round3((netByIngredient.get(key) || 0) + (Number(entry.delta) || 0)));
      }

      const toRestore = [];
      for (const [ingredientId, net] of netByIngredient) {
        const qty = round3(-net);
        if (qty > 0.0005) toRestore.push([ingredientId, qty]);
      }

      if (toRestore.length === 0) {
        earlyResult = { skipped: true, reason: "already-restored" };
        return;
      }

      for (const [ingredientId, qty] of toRestore) {
        const updated = await Ingredient.findOneAndUpdate(
          { _id: ingredientId },
          { $inc: { currentStock: qty } },
          { new: true, session }
        );
        if (!updated) continue;

        await StockLedger.create(
          [
            {
              ingredient: updated._id,
              delta: qty,
              reason: "return",
              refType: "order",
              refId: order._id,
              balanceAfter: round3(updated.currentStock),
              note: `Reversal for ${order.orderNumber || "order"}`,
              by,
            },
          ],
          { session }
        );

        applied.push({ ingredient: updated._id, qty });
      }
    });
  } finally {
    await session.endSession();
  }

  if (earlyResult) return earlyResult;
  return { skipped: false, restored: applied.length };
};

/**
 * Single entry point for the order pipeline: keep stock in step with status.
 *
 * Called after any status change. It decides whether to deduct or restore, so
 * the callers never have to know the rules.
 */
export const syncStockForOrderStatus = async (order, previousStatus, actor = null) => {
  if (!order?._id) return { action: "none" };

  const consumesNow = statusConsumesStock(order.status);
  // Partially refunded orders still hold committed stock until fully cancelled/refunded.
  const consumedBefore = statusConsumesStock(previousStatus) || previousStatus === "partially_refunded";

  if (!consumedBefore && consumesNow) {
    return { action: "deduct", ...(await deductStockForOrder(order, actor)) };
  }

  // Cancelled or refunded after goods were already committed: put them back.
  const releasedNow = order.status === "cancelled" || order.status === "refunded";
  if (consumedBefore && releasedNow) {
    return { action: "restore", ...(await restoreStockForOrder(order, actor)) };
  }

  return { action: "none" };
};

/** Manual adjustment, written by a person from the inventory screen. */
export const adjustStock = async ({ ingredient, delta, reason, note, actor, session = null }) => {
  const run = async (s) => {
    const updated = await Ingredient.findOneAndUpdate(
      { _id: ingredient },
      { $inc: { currentStock: delta } },
      { new: true, session: s }
    );
    if (!updated) {
      throw Object.assign(new Error("Ingredient not found"), { status: 404 });
    }

    const [entry] = await StockLedger.create(
      [
        {
          ingredient: updated._id,
          delta,
          reason,
          refType: "manual",
          refId: null,
          balanceAfter: round3(updated.currentStock),
          note: note || "",
          by: actorOf(actor),
        },
      ],
      { session: s }
    );

    return { ingredient: updated, entry };
  };

  if (session) return run(session);

  const own = await mongoose.startSession();
  try {
    let result;
    await own.withTransaction(async () => {
      result = await run(own);
    });
    return result;
  } finally {
    await own.endSession();
  }
};
