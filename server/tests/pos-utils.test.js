// The arithmetic behind split bills, captain incentives and KOT routing.
//
// These decide what a guest owes and what a captain is paid, so they are pinned
// directly rather than only through an endpoint. The rounding cases matter more
// than they look: a one-paisa split error means the till never reconciles.
import { describe, expect, it } from "vitest";

import {
  computeIncentive,
  groupItemsByStation,
  netSalesOf,
  receiptNumberFor,
  splitEvenly,
  tableLabelFor,
  validateSplitParts,
} from "../utils/pos.js";

const sum = (values) => Math.round(values.reduce((acc, value) => acc + value, 0) * 100) / 100;

describe("splitEvenly", () => {
  it("divides a bill into shares that sum exactly to the total", () => {
    const parts = splitEvenly(100, 3);
    expect(parts).toEqual([33.33, 33.33, 33.34]);
    expect(sum(parts)).toBe(100);
  });

  it("never loses a paisa on an awkward total", () => {
    for (const total of [0.05, 99.99, 1234.57, 7, 10000.01]) {
      for (const guests of [1, 2, 3, 6, 7]) {
        const parts = splitEvenly(total, guests);
        expect(sum(parts), `${total} / ${guests}`).toBeCloseTo(total, 2);
        expect(parts).toHaveLength(guests);
      }
    }
  });

  it("gives the whole bill to one guest", () => {
    expect(splitEvenly(850, 1)).toEqual([850]);
  });

  it("handles a zero bill without inventing money", () => {
    expect(splitEvenly(0, 4)).toEqual([0, 0, 0, 0]);
  });

  it("treats a nonsense guest count as one", () => {
    expect(splitEvenly(500, 0)).toEqual([500]);
    expect(splitEvenly(500, -3)).toEqual([500]);
    expect(splitEvenly(500, undefined)).toEqual([500]);
  });
});

describe("validateSplitParts", () => {
  it("accepts parts that fit inside the bill", () => {
    expect(validateSplitParts([{ amount: 300 }, { amount: 200 }], 500)).toBeNull();
    expect(validateSplitParts([{ amount: 200 }], 500)).toBeNull(); // partial is allowed
  });

  it("rejects parts that exceed the bill", () => {
    expect(validateSplitParts([{ amount: 400 }, { amount: 300 }], 500)).toContain("exceeds");
  });

  it("rejects even a paisa over the bill", () => {
    // Deliberately strict: amountPaid must never exceed grandTotal, or the
    // balance due goes negative and the day-end no longer reconciles.
    expect(validateSplitParts([{ amount: 250 }, { amount: 250.01 }], 500)).toContain("exceeds");
  });

  it("rejects an empty or non-positive split", () => {
    expect(validateSplitParts([], 500)).toContain("at least one");
    expect(validateSplitParts([{ amount: 0 }], 500)).toContain("more than zero");
    expect(validateSplitParts([{ amount: -50 }], 500)).toContain("more than zero");
  });
});

describe("netSalesOf", () => {
  it("is the subtotal less discount, before tax", () => {
    // Tax is collected for the government, so it must not pay commission.
    expect(netSalesOf({ subtotal: 1000, discount: 100, taxTotal: 180, grandTotal: 1080 })).toBe(900);
  });

  it("never goes negative", () => {
    expect(netSalesOf({ subtotal: 100, discount: 250 })).toBe(0);
  });

  it("handles a missing order", () => {
    expect(netSalesOf(null)).toBe(0);
    expect(netSalesOf({})).toBe(0);
  });
});

describe("computeIncentive", () => {
  it("applies percent and flat together", () => {
    expect(computeIncentive({ baseAmount: 1000, percent: 5, flat: 20 })).toBe(70);
  });

  it("works with only a percentage", () => {
    expect(computeIncentive({ baseAmount: 2000, percent: 2.5 })).toBe(50);
  });

  it("works with only a flat amount", () => {
    expect(computeIncentive({ baseAmount: 2000, flat: 15 })).toBe(15);
  });

  it("pays nothing when no rule is configured", () => {
    expect(computeIncentive({ baseAmount: 5000 })).toBe(0);
  });

  it("rounds to paise", () => {
    expect(computeIncentive({ baseAmount: 333.33, percent: 7.5 })).toBe(25);
  });
});

describe("groupItemsByStation", () => {
  const map = { p1: "Bakery", p2: "Kitchen", p3: "Bar" };

  it("routes each line to its product's station", () => {
    const groups = groupItemsByStation(
      [
        { product: "p1", name: "Croissant", quantity: 2 },
        { product: "p2", name: "Sandwich", quantity: 1 },
        { product: "p3", name: "Cold coffee", quantity: 3 },
      ],
      map
    );

    expect([...groups.keys()].sort()).toEqual(["Bakery", "Bar", "Kitchen"]);
    expect(groups.get("Bakery")[0].name).toBe("Croissant");
    expect(groups.get("Bar")[0].quantity).toBe(3);
  });

  it("puts unmapped and custom lines on the default station", () => {
    const groups = groupItemsByStation(
      [
        { product: "unknown", name: "Mystery", quantity: 1 },
        { product: null, name: "Custom cake", quantity: 1 },
      ],
      map
    );

    expect(groups.get("Kitchen")).toHaveLength(2);
  });

  it("keeps the notes that the kitchen needs to read", () => {
    const groups = groupItemsByStation(
      [{ product: "p1", name: "Cake", quantity: 1, notes: "No nuts — allergy" }],
      map
    );
    expect(groups.get("Bakery")[0].notes).toBe("No nuts — allergy");
  });

  it("returns nothing for an empty order", () => {
    expect(groupItemsByStation([], map).size).toBe(0);
    expect(groupItemsByStation(undefined, map).size).toBe(0);
  });
});

describe("tableLabelFor", () => {
  it("lists joined tables in order", () => {
    expect(tableLabelFor([{ name: "T3" }, { name: "T4" }])).toBe("T3, T4");
  });

  it("accepts plain strings", () => {
    expect(tableLabelFor(["T1", "T2"])).toBe("T1, T2");
  });

  it("is empty when there is no table", () => {
    expect(tableLabelFor([])).toBe("");
    expect(tableLabelFor(undefined)).toBe("");
  });
});

describe("receiptNumberFor", () => {
  it("numbers splits from one, zero-padded", () => {
    expect(receiptNumberFor("CS-2026-0001", 0)).toBe("CS-2026-0001-S01");
    expect(receiptNumberFor("CS-2026-0001", 9)).toBe("CS-2026-0001-S10");
  });
});
