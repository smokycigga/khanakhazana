import { z } from "zod";

import Ingredient from "../models/Ingredient.js";
import Recipe from "../models/Recipe.js";
import StockLedger from "../models/StockLedger.js";
import Product from "../models/Product.js";
import {
  INGREDIENT_UNITS,
  MANUAL_STOCK_REASONS,
} from "../config/constants.js";
import { protect, requirePerm } from "../middleware/auth.js";
import { validate } from "../middleware/validate.js";
import { writeAudit } from "../utils/audit.js";
import { adjustStock, isLowStock, round3, stockValueOf } from "../utils/inventory.js";

const objectId = z
  .string()
  .regex(/^[0-9a-fA-F]{24}$/, "must be a valid id");

// ---------------------------------------------------------------------------
// Ingredients
// ---------------------------------------------------------------------------

const ingredientFields = {
  name: z.string().min(1).max(120),
  sku: z.string().max(60).optional(),
  unit: z.enum(INGREDIENT_UNITS).optional(),
  costPerUnit: z.number().min(0).optional(),
  reorderLevel: z.number().min(0).optional(),
  supplier: z.string().max(160).optional(),
  notes: z.string().max(1000).optional(),
  active: z.boolean().optional(),
};

// currentStock appears only on create, as an opening balance. On update it is
// rejected by the schema so stock can only move through the ledger.
const createIngredientSchema = z.object({
  ...ingredientFields,
  currentStock: z.number().optional(),
});
const updateIngredientSchema = z.object(ingredientFields).partial();

export const listIngredients = [protect, requirePerm("inventory:read"), async (req, res) => {
  const { search = "", low = "", active = "" } = req.query;

  const filter = {};
  if (active === "1") filter.active = true;
  if (active === "0") filter.active = false;
  if (search.trim()) {
    // Anchored, escaped: a supplier typing "(" must not become a regex.
    const safe = search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    filter.$or = [
      { name: { $regex: safe, $options: "i" } },
      { sku: { $regex: safe, $options: "i" } },
      { supplier: { $regex: safe, $options: "i" } },
    ];
  }

  let ingredients = await Ingredient.find(filter).sort({ name: 1 }).lean();

  // Low-stock is a computed comparison ($lte against another field), so it is
  // filtered here rather than expressed as a query the index could not use.
  if (low === "1") ingredients = ingredients.filter(isLowStock);

  res.json({
    ingredients: ingredients.map((ing) => ({ ...ing, low: isLowStock(ing) })),
  });
}];

export const createIngredient = [protect, requirePerm("inventory:write"), validate(createIngredientSchema), async (req, res) => {
  const existing = await Ingredient.findOne({ name: req.body.name.trim() });
  if (existing) {
    return res.status(409).json({ message: "An ingredient with this name already exists" });
  }

  const ingredient = await Ingredient.create({
    ...req.body,
    name: req.body.name.trim(),
    // New ingredients may be created with an opening balance so the first
    // recipe does not immediately drive stock negative.
    currentStock: Number(req.body.currentStock) || 0,
  });

  if (Number(req.body.currentStock)) {
    await StockLedger.create({
      ingredient: ingredient._id,
      delta: Number(req.body.currentStock),
      reason: "opening",
      refType: "manual",
      balanceAfter: round3(ingredient.currentStock),
      note: "Opening balance",
      by: { userId: req.user._id, name: req.user.name },
    });
  }

  await writeAudit({ req, action: "ingredient.create", entity: "Ingredient", entityId: ingredient._id });
  res.status(201).json({ ingredient });
}];

export const updateIngredient = [protect, requirePerm("inventory:write"), validate(updateIngredientSchema), async (req, res) => {
  const ingredient = await Ingredient.findById(req.params.id);
  if (!ingredient) return res.status(404).json({ message: "Ingredient not found" });

  const before = ingredient.toObject();

  // currentStock is deliberately not assignable here: it only moves through the
  // ledger, or the balance stops matching the rows that explain it.
  const { currentStock, ...safe } = req.body;
  Object.assign(ingredient, safe);
  if (safe.name) ingredient.name = safe.name.trim();
  await ingredient.save();

  await writeAudit({
    req,
    action: "ingredient.update",
    entity: "Ingredient",
    entityId: ingredient._id,
    before,
    after: ingredient.toObject(),
    fields: ["name", "sku", "unit", "costPerUnit", "reorderLevel", "supplier", "notes", "active"],
  });

  res.json({ ingredient });
}];

export const removeIngredient = [protect, requirePerm("inventory:write"), async (req, res) => {
  const ingredient = await Ingredient.findById(req.params.id);
  if (!ingredient) return res.status(404).json({ message: "Ingredient not found" });

  // Anything with history is archived, not deleted — deleting it would orphan
  // ledger rows and silently change every past consumption report.
  const [usedInLedger, usedInRecipe] = await Promise.all([
    StockLedger.exists({ ingredient: ingredient._id }),
    Recipe.exists({ "lines.ingredient": ingredient._id }),
  ]);

  if (usedInLedger || usedInRecipe) {
    ingredient.active = false;
    await ingredient.save();
    await writeAudit({ req, action: "ingredient.archive", entity: "Ingredient", entityId: ingredient._id });
    return res.json({
      ingredient,
      archived: true,
      message: "Ingredient is used by recipes or stock history, so it was archived instead of deleted",
    });
  }

  await ingredient.deleteOne();
  await writeAudit({ req, action: "ingredient.delete", entity: "Ingredient", entityId: ingredient._id });
  res.json({ message: "Ingredient deleted" });
}];

// ---------------------------------------------------------------------------
// Stock
// ---------------------------------------------------------------------------

const adjustSchema = z.object({
  ingredient: objectId,
  delta: z.number().refine((value) => value !== 0, "delta cannot be zero"),
  reason: z.enum(MANUAL_STOCK_REASONS).optional(),
  note: z.string().max(300).optional(),
});

export const adjustStockHandler = [protect, requirePerm("inventory:write"), validate(adjustSchema), async (req, res) => {
  const { ingredient, delta, reason = "adjustment", note = "" } = req.body;

  try {
    const result = await adjustStock({
      ingredient,
      delta,
      reason,
      note,
      actor: { userId: req.user._id, name: req.user.name },
    });

    await writeAudit({
      req,
      action: "stock.adjust",
      entity: "Ingredient",
      entityId: ingredient,
      meta: `${delta > 0 ? "+" : ""}${delta} (${reason})`,
    });

    res.json({ ingredient: result.ingredient, entry: result.entry });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ message: err.message });
    throw err;
  }
}];

export const lowStock = [protect, requirePerm("inventory:read"), async (req, res) => {
  const ingredients = await Ingredient.find({ active: true }).sort({ name: 1 }).lean();
  const low = ingredients.filter(isLowStock);
  res.json({
    count: low.length,
    ingredients: low.map((ing) => ({
      ...ing,
      shortfall: round3((Number(ing.reorderLevel) || 0) - (Number(ing.currentStock) || 0)),
    })),
  });
}];

export const listLedger = [protect, requirePerm("inventory:read"), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);

  const filter = {};
  if (req.query.ingredient && /^[0-9a-fA-F]{24}$/.test(req.query.ingredient)) {
    filter.ingredient = req.query.ingredient;
  }
  if (req.query.reason) filter.reason = req.query.reason;

  const entries = await StockLedger.find(filter)
    .sort({ at: -1 })
    .limit(limit)
    .populate("ingredient", "name unit")
    .lean();

  res.json({ entries });
}];

export const summary = [protect, requirePerm("inventory:read"), async (req, res) => {
  const ingredients = await Ingredient.find({ active: true }).lean();
  const low = ingredients.filter(isLowStock);
  const negative = ingredients.filter((ing) => (Number(ing.currentStock) || 0) < 0);

  res.json({
    ingredients: ingredients.length,
    stockValue: stockValueOf(ingredients),
    lowStock: low.length,
    negativeStock: negative.length,
    withoutRecipe: await countProductsWithoutRecipe(),
  });
}];

// Products that will never draw stock down, because nobody wrote their recipe.
// Surfaced so "inventory is on" does not quietly mean "half the menu is on".
const countProductsWithoutRecipe = async () => {
  const products = await Product.find({ status: { $ne: "archived" } }).select("_id").lean();
  if (products.length === 0) return 0;
  const withRecipe = await Recipe.distinct("product", {
    product: { $in: products.map((p) => p._id) },
    active: true,
  });
  return products.length - withRecipe.length;
};

// ---------------------------------------------------------------------------
// Recipes
// ---------------------------------------------------------------------------

const recipeSchema = z.object({
  variantName: z.string().max(80).optional(),
  lines: z
    .array(
      z.object({
        ingredient: objectId,
        qty: z.number().positive(),
      })
    )
    .max(80),
  yieldQty: z.number().positive().optional(),
  notes: z.string().max(1000).optional(),
  active: z.boolean().optional(),
});

export const getRecipe = [protect, requirePerm("inventory:read"), async (req, res) => {
  const product = await Product.findById(req.params.productId).select("name variants").lean();
  if (!product) return res.status(404).json({ message: "Product not found" });

  const recipes = await Recipe.find({ product: product._id })
    .populate("lines.ingredient", "name unit costPerUnit")
    .lean();

  // Cost of goods for one unit, so the product form can show food cost next to
  // the selling price without a second request.
  const withCost = recipes.map((recipe) => {
    const yieldQty = Number(recipe.yieldQty) || 1;
    const unitCost =
      Math.round(
        recipe.lines.reduce(
          (sum, line) =>
            sum + ((Number(line.ingredient?.costPerUnit) || 0) * (Number(line.qty) || 0)) / yieldQty,
          0
        ) * 100
      ) / 100;
    return { ...recipe, unitCost };
  });

  res.json({ product, recipes: withCost });
}];

export const upsertRecipe = [protect, requirePerm("inventory:write"), validate(recipeSchema), async (req, res) => {
  const product = await Product.findById(req.params.productId).select("_id name").lean();
  if (!product) return res.status(404).json({ message: "Product not found" });

  const variantName = (req.body.variantName || "").trim();

  // Every referenced ingredient must exist, otherwise deduction would silently
  // skip lines and under-report usage forever.
  const ids = [...new Set(req.body.lines.map((line) => line.ingredient))];
  if (ids.length) {
    const found = await Ingredient.find({ _id: { $in: ids } }).select("_id").lean();
    if (found.length !== ids.length) {
      return res.status(400).json({ message: "One or more ingredients no longer exist" });
    }
  }

  // A variant with no lines means "remove this recipe", not "a recipe that
  // uses nothing" — the latter would silently disable deduction.
  if (req.body.lines.length === 0) {
    await Recipe.deleteOne({ product: product._id, variantName });
    await writeAudit({
      req,
      action: "recipe.delete",
      entity: "Product",
      entityId: product._id,
      meta: variantName || "base",
    });
    return res.json({ recipe: null, message: "Recipe cleared" });
  }

  const before = await Recipe.findOne({ product: product._id, variantName }).lean();

  const recipe = await Recipe.findOneAndUpdate(
    { product: product._id, variantName },
    {
      $set: {
        lines: req.body.lines,
        yieldQty: req.body.yieldQty ?? 1,
        notes: req.body.notes ?? "",
        active: req.body.active ?? true,
      },
    },
    { new: true, upsert: true, runValidators: true, setDefaultsOnInsert: true }
  ).populate("lines.ingredient", "name unit costPerUnit");

  await writeAudit({
    req,
    action: before ? "recipe.update" : "recipe.create",
    entity: "Product",
    entityId: product._id,
    before,
    after: recipe.toObject(),
    fields: ["lines", "yieldQty", "notes", "active"],
    meta: variantName || "base",
  });

  res.json({ recipe });
}];

export const deleteRecipe = [protect, requirePerm("inventory:write"), async (req, res) => {
  const variantName = String(req.query.variantName || "").trim();
  const result = await Recipe.deleteOne({ product: req.params.productId, variantName });

  if (result.deletedCount === 0) {
    return res.status(404).json({ message: "Recipe not found" });
  }

  await writeAudit({
    req,
    action: "recipe.delete",
    entity: "Product",
    entityId: req.params.productId,
    meta: variantName || "base",
  });
  res.json({ message: "Recipe deleted" });
}];
