// Inventory end to end: raw materials, the stock ledger, recipes, and the
// deduction that fires when an order is confirmed.
//
// The behaviour that matters most here is the coupling to orders. Stock that
// silently fails to move is worse than no inventory module at all, because the
// reports built on it look authoritative while being wrong.
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { makeOrder, makeProduct, orderItem } from "./helpers/factories.js";
import { signIn, useMemoryDatabase } from "./helpers/integration.js";
import app from "../app.js";
import Ingredient from "../models/Ingredient.js";
import Recipe from "../models/Recipe.js";
import StockLedger from "../models/StockLedger.js";
import { deductStockForOrder } from "../utils/inventory.js";

useMemoryDatabase();

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

let owner;

beforeEach(async () => {
  owner = await signIn("owner");
});

const as = (who = owner) => ({ Authorization: who.auth });

const createIngredient = (overrides = {}) =>
  Ingredient.create({
    name: `Ingredient ${Math.random().toString(36).slice(2, 8)}`,
    unit: "g",
    costPerUnit: 0.5,
    currentStock: 0,
    ...overrides,
  });

describe("ingredients", () => {
  it("creates an ingredient with an opening balance and records it in the ledger", async () => {
    const res = await request(app)
      .post("/api/inventory/ingredients")
      .set(as())
      .send({ name: "Refined flour", unit: "kg", costPerUnit: 60, reorderLevel: 5, currentStock: 20 });

    expect(res.status).toBe(201);
    expect(res.body.ingredient.name).toBe("Refined flour");
    expect(res.body.ingredient.currentStock).toBe(20);

    const ledger = await StockLedger.find({ ingredient: res.body.ingredient._id }).lean();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].reason).toBe("opening");
    expect(ledger[0].delta).toBe(20);
    expect(ledger[0].balanceAfter).toBe(20);
  });

  it("rejects a duplicate name", async () => {
    const body = { name: "Fresh cream", unit: "l" };
    await request(app).post("/api/inventory/ingredients").set(as()).send(body);
    const dup = await request(app).post("/api/inventory/ingredients").set(as()).send(body);

    expect(dup.status).toBe(409);
  });

  it("refuses to set currentStock through an update, so the ledger stays the only source", async () => {
    const ingredient = await createIngredient({ currentStock: 10 });

    const res = await request(app)
      .put(`/api/inventory/ingredients/${ingredient._id}`)
      .set(as())
      .send({ name: "Renamed", currentStock: 9999 });

    expect(res.status).toBe(200);
    expect(res.body.ingredient.name).toBe("Renamed");

    const after = await Ingredient.findById(ingredient._id);
    expect(after.currentStock).toBe(10); // unchanged
  });

  it("archives an ingredient that has stock history instead of deleting it", async () => {
    const ingredient = await createIngredient({ currentStock: 5 });
    await request(app)
      .post("/api/inventory/stock/adjust")
      .set(as())
      .send({ ingredient: String(ingredient._id), delta: 5, reason: "purchase" });

    const res = await request(app)
      .delete(`/api/inventory/ingredients/${ingredient._id}`)
      .set(as());

    expect(res.status).toBe(200);
    expect(res.body.archived).toBe(true);
    expect(await Ingredient.findById(ingredient._id)).toBeTruthy();
  });

  it("deletes an ingredient that has never been used", async () => {
    const ingredient = await createIngredient();
    const res = await request(app)
      .delete(`/api/inventory/ingredients/${ingredient._id}`)
      .set(as());

    expect(res.status).toBe(200);
    expect(await Ingredient.findById(ingredient._id)).toBeNull();
  });
});

describe("stock movement", () => {
  it("adds a purchase to the balance and writes one ledger row", async () => {
    const ingredient = await createIngredient({ currentStock: 10 });

    const res = await request(app)
      .post("/api/inventory/stock/adjust")
      .set(as())
      .send({ ingredient: String(ingredient._id), delta: 25, reason: "purchase", note: "Weekly delivery" });

    expect(res.status).toBe(200);
    expect(res.body.ingredient.currentStock).toBe(35);
    expect(res.body.entry.balanceAfter).toBe(35);

    const ledger = await StockLedger.find({ ingredient: ingredient._id, reason: "purchase" }).lean();
    expect(ledger).toHaveLength(1);
  });

  it("allows stock to go negative rather than hiding an unrecorded purchase", async () => {
    const ingredient = await createIngredient({ currentStock: 2 });

    const res = await request(app)
      .post("/api/inventory/stock/adjust")
      .set(as())
      .send({ ingredient: String(ingredient._id), delta: -10, reason: "wastage" });

    expect(res.status).toBe(200);
    expect(res.body.ingredient.currentStock).toBe(-8);
  });

  it("rejects a zero delta", async () => {
    const ingredient = await createIngredient();
    const res = await request(app)
      .post("/api/inventory/stock/adjust")
      .set(as())
      .send({ ingredient: String(ingredient._id), delta: 0 });

    expect(res.status).toBe(400);
  });

  it("lists only ingredients at or below their reorder level", async () => {
    await createIngredient({ name: "Low butter", currentStock: 2, reorderLevel: 5 });
    await createIngredient({ name: "Plenty sugar", currentStock: 50, reorderLevel: 5 });
    await createIngredient({ name: "Untracked cocoa", currentStock: 0, reorderLevel: 0 });

    const res = await request(app).get("/api/inventory/stock/low").set(as());

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.ingredients[0].name).toBe("Low butter");
    expect(res.body.ingredients[0].shortfall).toBe(3);
  });

  it("reports stock value and the number of products with no recipe", async () => {
    await createIngredient({ name: "Value A", currentStock: 100, costPerUnit: 2 });
    await makeProduct();

    const res = await request(app).get("/api/inventory/summary").set(as());

    expect(res.status).toBe(200);
    expect(res.body.stockValue).toBe(200);
    expect(res.body.withoutRecipe).toBe(1);
  });
});

describe("recipes", () => {
  it("saves a recipe and prices one unit from ingredient costs", async () => {
    const product = await makeProduct();
    const flour = await createIngredient({ name: "Flour R", unit: "g", costPerUnit: 0.1 });
    const butter = await createIngredient({ name: "Butter R", unit: "g", costPerUnit: 1 });

    const res = await request(app)
      .put(`/api/inventory/recipes/${product._id}`)
      .set(as())
      .send({
        variantName: "1 kg",
        lines: [
          { ingredient: String(flour._id), qty: 500 },
          { ingredient: String(butter._id), qty: 200 },
        ],
      });

    expect(res.status).toBe(200);
    expect(res.body.recipe.lines).toHaveLength(2);

    const read = await request(app).get(`/api/inventory/recipes/${product._id}`).set(as());
    expect(read.status).toBe(200);
    // 500 * 0.1 + 200 * 1 = 250
    expect(read.body.recipes[0].unitCost).toBe(250);
  });

  it("clears the recipe when the lines are emptied", async () => {
    const product = await makeProduct();
    const flour = await createIngredient();

    await request(app)
      .put(`/api/inventory/recipes/${product._id}`)
      .set(as())
      .send({ lines: [{ ingredient: String(flour._id), qty: 100 }] });

    const res = await request(app)
      .put(`/api/inventory/recipes/${product._id}`)
      .set(as())
      .send({ lines: [] });

    expect(res.status).toBe(200);
    expect(await Recipe.countDocuments({ product: product._id })).toBe(0);
  });

  it("rejects a line pointing at an ingredient that does not exist", async () => {
    const product = await makeProduct();
    const res = await request(app)
      .put(`/api/inventory/recipes/${product._id}`)
      .set(as())
      .send({ lines: [{ ingredient: "651111111111111111111111", qty: 100 }] });

    expect(res.status).toBe(400);
  });

  it("answers 404 for a product that does not exist", async () => {
    const res = await request(app)
      .get("/api/inventory/recipes/651111111111111111111111")
      .set(as());

    expect(res.status).toBe(404);
  });
});

describe("order confirmation draws stock down", () => {
  const setup = async ({ stock = 1000 } = {}) => {
    const product = await makeProduct();
    const flour = await createIngredient({ name: `Flour ${Math.random().toString(36).slice(2, 7)}`, currentStock: stock, costPerUnit: 0.1 });

    await request(app)
      .put(`/api/inventory/recipes/${product._id}`)
      .set(as())
      .send({ variantName: "1 kg", lines: [{ ingredient: String(flour._id), qty: 500 }] });

    const order = await makeOrder({
      items: [orderItem({ product: product._id, variantName: "1 kg", quantity: 2 })],
      status: "pending_payment",
    });

    return { product, flour, order };
  };

  it("deducts recipe quantities when the order is confirmed", async () => {
    const { flour, order } = await setup({ stock: 1000 });

    const res = await request(app)
      .put(`/api/orders/${order._id}/status`)
      .set(as())
      .send({ status: "confirmed" });

    expect(res.status).toBe(200);

    const after = await Ingredient.findById(flour._id);
    expect(after.currentStock).toBe(0); // 1000 - (500 * 2)

    const ledger = await StockLedger.find({ refId: order._id, reason: "consumption" }).lean();
    expect(ledger).toHaveLength(1);
    expect(ledger[0].delta).toBe(-1000);
    expect(ledger[0].balanceAfter).toBe(0);
  });

  it("does not deduct twice when the status is confirmed again", async () => {
    const { flour, order } = await setup({ stock: 1000 });

    await request(app).put(`/api/orders/${order._id}/status`).set(as()).send({ status: "confirmed" });
    await request(app).put(`/api/orders/${order._id}/status`).set(as()).send({ status: "confirmed" });

    const after = await Ingredient.findById(flour._id);
    expect(after.currentStock).toBe(0);

    const ledger = await StockLedger.find({ refId: order._id, reason: "consumption" }).lean();
    expect(ledger).toHaveLength(1);
  });

  it("is idempotent even when called directly twice", async () => {
    const { flour, order } = await setup({ stock: 1000 });

    const first = await deductStockForOrder(order, { name: "test" });
    const second = await deductStockForOrder(order, { name: "test" });

    expect(first.deducted).toBe(1);
    expect(second.skipped).toBe(true);
    expect(second.reason).toBe("already-deducted");
    expect((await Ingredient.findById(flour._id)).currentStock).toBe(0);
  });

  it("returns the stock when the order is cancelled", async () => {
    const { flour, order } = await setup({ stock: 1000 });

    await request(app).put(`/api/orders/${order._id}/status`).set(as()).send({ status: "confirmed" });
    expect((await Ingredient.findById(flour._id)).currentStock).toBe(0);

    const res = await request(app)
      .put(`/api/orders/${order._id}/status`)
      .set(as())
      .send({ status: "cancelled", note: "Customer changed their mind" });

    expect(res.status).toBe(200);
    expect((await Ingredient.findById(flour._id)).currentStock).toBe(1000);

    const returns = await StockLedger.find({ refId: order._id, reason: "return" }).lean();
    expect(returns).toHaveLength(1);
    expect(returns[0].delta).toBe(1000);
  });

  it("does not deduct for an order whose product has no recipe", async () => {
    const product = await makeProduct();
    const flour = await createIngredient({ currentStock: 500 });

    const order = await makeOrder({
      items: [orderItem({ product: product._id, quantity: 3 })],
      status: "pending_payment",
    });

    const res = await request(app)
      .put(`/api/orders/${order._id}/status`)
      .set(as())
      .send({ status: "confirmed" });

    expect(res.status).toBe(200);
    expect((await Ingredient.findById(flour._id)).currentStock).toBe(500);
    expect(await StockLedger.countDocuments({ refId: order._id })).toBe(0);
  });

  it("uses the base recipe when the ordered variant has none", async () => {
    const product = await makeProduct();
    const flour = await createIngredient({ currentStock: 900 });

    await request(app)
      .put(`/api/inventory/recipes/${product._id}`)
      .set(as())
      .send({ lines: [{ ingredient: String(flour._id), qty: 300 }] });

    const order = await makeOrder({
      items: [orderItem({ product: product._id, variantName: "500 g", quantity: 3 })],
      status: "pending_payment",
    });

    await request(app).put(`/api/orders/${order._id}/status`).set(as()).send({ status: "confirmed" });

    expect((await Ingredient.findById(flour._id)).currentStock).toBe(0); // 900 - 900
  });
});

describe("permissions", () => {
  it("lets accounts read stock but not change it", async () => {
    const accounts = await signIn("accounts");
    const ingredient = await createIngredient();

    const read = await request(app).get("/api/inventory/ingredients").set(as(accounts));
    expect(read.status).toBe(200);

    const write = await request(app)
      .post("/api/inventory/stock/adjust")
      .set(as(accounts))
      .send({ ingredient: String(ingredient._id), delta: 5 });
    expect(write.status).toBe(403);
  });

  it("refuses staff entirely", async () => {
    const staff = await signIn("staff");
    const res = await request(app).get("/api/inventory/ingredients").set(as(staff));
    expect(res.status).toBe(403);
  });
});
