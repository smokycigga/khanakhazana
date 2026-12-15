// The arithmetic behind stock deduction, tested without a database.
//
// This is the part that decides how much of each ingredient an order consumed.
// If it is wrong, every consumption report, food-cost figure and reorder
// suggestion downstream is wrong in the same direction — so it is pinned here
// rather than only exercised through an endpoint.
import { describe, expect, it } from "vitest";

import {
  computeUsage,
  isLowStock,
  perUnitQty,
  recipeKey,
  round3,
  statusConsumesStock,
  stockValueOf,
} from "../utils/inventory.js";

const ing = (id) => id; // ingredient ids are opaque in these tests

const recipe = ({ lines, yieldQty = 1 }) => ({ lines, yieldQty });

const line = (ingredient, qty) => ({ ingredient, qty });

describe("round3", () => {
  it("keeps three decimal places and drops float noise", () => {
    expect(round3(0.1 + 0.2)).toBe(0.3);
    expect(round3(1.23456)).toBe(1.235);
    expect(round3(-2.0004)).toBe(-2);
  });

  it("treats junk as zero rather than NaN", () => {
    expect(round3(undefined)).toBe(0);
    expect(round3("abc")).toBe(0);
  });
});

describe("perUnitQty", () => {
  it("divides a batch recipe by what the batch yields", () => {
    // A tray of 12 brownies using 600g of chocolate is 50g each.
    expect(perUnitQty(600, 12)).toBe(50);
  });

  it("defaults to one unit when no yield is recorded", () => {
    expect(perUnitQty(250, 1)).toBe(250);
    expect(perUnitQty(250, undefined)).toBe(250);
  });

  it("treats a zero or missing yield as one unit rather than dividing by zero", () => {
    // The schema refuses to store yieldQty 0, so this only guards legacy rows.
    // Returning NaN here would poison every line of the order's usage.
    expect(perUnitQty(250, 0)).toBe(250);
    expect(perUnitQty(250, -3)).toBe(250);
    expect(Number.isNaN(perUnitQty(250, 0))).toBe(false);
  });
});

describe("recipeKey", () => {
  it("distinguishes variants but treats a missing variant as the base", () => {
    expect(recipeKey("p1", "1 kg")).toBe("p1::1 kg");
    expect(recipeKey("p1", "")).toBe("p1::");
    expect(recipeKey("p1", null)).toBe("p1::");
    expect(recipeKey("p1", "  1 kg  ")).toBe("p1::1 kg");
  });
});

describe("computeUsage", () => {
  it("multiplies per-unit usage by the quantity ordered", () => {
    const recipes = new Map([
      [recipeKey("cake", "1 kg"), recipe({ lines: [line(ing("flour"), 500), line(ing("butter"), 200)] })],
    ]);

    const usage = computeUsage([{ product: "cake", variantName: "1 kg", quantity: 2 }], recipes);

    expect(usage.get(ing("flour"))).toBe(1000);
    expect(usage.get(ing("butter"))).toBe(400);
  });

  it("falls back to the base recipe when a variant has none of its own", () => {
    const recipes = new Map([
      [recipeKey("cake", ""), recipe({ lines: [line(ing("flour"), 300)] })],
    ]);

    const usage = computeUsage([{ product: "cake", variantName: "500 g", quantity: 3 }], recipes);

    expect(usage.get(ing("flour"))).toBe(900);
  });

  it("prefers the variant recipe over the base one", () => {
    const recipes = new Map([
      [recipeKey("cake", ""), recipe({ lines: [line(ing("flour"), 300)] })],
      [recipeKey("cake", "1 kg"), recipe({ lines: [line(ing("flour"), 600)] })],
    ]);

    const usage = computeUsage([{ product: "cake", variantName: "1 kg", quantity: 1 }], recipes);

    expect(usage.get(ing("flour"))).toBe(600);
  });

  it("applies the yield so a batch recipe is costed per unit", () => {
    const recipes = new Map([
      [recipeKey("brownie", ""), recipe({ lines: [line(ing("chocolate"), 600)], yieldQty: 12 })],
    ]);

    const usage = computeUsage([{ product: "brownie", quantity: 6 }], recipes);

    expect(usage.get(ing("chocolate"))).toBe(300);
  });

  it("sums one ingredient shared by two different products", () => {
    const recipes = new Map([
      [recipeKey("cake", ""), recipe({ lines: [line(ing("butter"), 200)] })],
      [recipeKey("cookie", ""), recipe({ lines: [line(ing("butter"), 50)] })],
    ]);

    const usage = computeUsage(
      [
        { product: "cake", quantity: 1 },
        { product: "cookie", quantity: 4 },
      ],
      recipes
    );

    expect(usage.get(ing("butter"))).toBe(400);
  });

  it("ignores custom lines, which have no product to look up", () => {
    const recipes = new Map([
      [recipeKey("cake", ""), recipe({ lines: [line(ing("flour"), 500)] })],
    ]);

    const usage = computeUsage(
      [
        { product: null, name: "Bespoke wedding cake", quantity: 1 },
        { product: "cake", quantity: 1 },
      ],
      recipes
    );

    expect([...usage.keys()]).toEqual([ing("flour")]);
  });

  it("skips products with no recipe instead of inventing usage", () => {
    const usage = computeUsage([{ product: "unmapped", quantity: 5 }], new Map());
    expect(usage.size).toBe(0);
  });

  it("ignores zero and negative quantities", () => {
    const recipes = new Map([
      [recipeKey("cake", ""), recipe({ lines: [line(ing("flour"), 500)] })],
    ]);

    const usage = computeUsage(
      [
        { product: "cake", quantity: 0 },
        { product: "cake", quantity: -2 },
      ],
      recipes
    );

    expect(usage.size).toBe(0);
  });

  it("ignores a recipe whose lines were left empty", () => {
    const recipes = new Map([[recipeKey("cake", ""), recipe({ lines: [] })]]);
    expect(computeUsage([{ product: "cake", quantity: 1 }], recipes).size).toBe(0);
  });
});

describe("isLowStock", () => {
  it("is true at or below the reorder level", () => {
    expect(isLowStock({ currentStock: 10, reorderLevel: 10 })).toBe(true);
    expect(isLowStock({ currentStock: 4, reorderLevel: 10 })).toBe(true);
  });

  it("is false above it", () => {
    expect(isLowStock({ currentStock: 11, reorderLevel: 10 })).toBe(false);
  });

  it("never flags an ingredient with no reorder level set", () => {
    // A zero threshold means "not tracked", not "always low" — otherwise every
    // untracked ingredient would fill the alert list.
    expect(isLowStock({ currentStock: 0, reorderLevel: 0 })).toBe(false);
    expect(isLowStock({ currentStock: -5, reorderLevel: 0 })).toBe(false);
  });

  it("handles missing documents", () => {
    expect(isLowStock(null)).toBe(false);
    expect(isLowStock(undefined)).toBe(false);
  });
});

describe("statusConsumesStock", () => {
  it("treats the committed half of the order lifecycle as consuming", () => {
    for (const status of ["confirmed", "in_preparation", "ready", "out_for_delivery", "completed"]) {
      expect(statusConsumesStock(status), status).toBe(true);
    }
  });

  it("does not consume before confirmation or after release", () => {
    for (const status of ["pending_payment", "cancelled", "refunded", "partially_refunded"]) {
      expect(statusConsumesStock(status), status).toBe(false);
    }
  });
});

describe("stockValueOf", () => {
  it("values stock at cost", () => {
    expect(stockValueOf([
      { currentStock: 1000, costPerUnit: 0.5 },
      { currentStock: 4, costPerUnit: 250 },
    ])).toBe(1500);
  });

  it("counts negative stock as negative value rather than zero", () => {
    expect(stockValueOf([{ currentStock: -2, costPerUnit: 10 }])).toBe(-20);
  });
});
