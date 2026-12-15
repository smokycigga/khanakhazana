import express from "express";

import {
  adjustStockHandler,
  createIngredient,
  deleteRecipe,
  getRecipe,
  listIngredients,
  listLedger,
  lowStock,
  removeIngredient,
  summary,
  updateIngredient,
  upsertRecipe,
} from "../controllers/inventoryController.js";

const router = express.Router();

// Stock on hand and what it is worth.
router.get("/summary", summary);

// Ingredients (raw materials).
router.get("/ingredients", listIngredients);
router.post("/ingredients", createIngredient);
router.put("/ingredients/:id", updateIngredient);
router.delete("/ingredients/:id", removeIngredient);

// Movement.
router.post("/stock/adjust", adjustStockHandler);
router.get("/stock/low", lowStock);
router.get("/ledger", listLedger);

// Recipes — what one sellable unit consumes.
router.get("/recipes/:productId", getRecipe);
router.put("/recipes/:productId", upsertRecipe);
router.delete("/recipes/:productId", deleteRecipe);

export default router;
