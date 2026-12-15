// GST and coupon arithmetic, without a database.
//
// Both decide money that appears on a filed return or a customer's bill, so the
// rules are pinned directly. The recurring theme in these tests is that the
// components must always reconcile to the total.
import { describe, expect, it } from "vitest";

import { hsnSummary, gstr1Row, rateForLine, splitGst, supplyTypeFor } from "../utils/gst.js";
import { evaluateCoupon, walletDelta } from "../utils/promo.js";

const sum = (...values) => Math.round(values.reduce((acc, value) => acc + value, 0) * 100) / 100;

describe("splitGst", () => {
  it("splits an intra-state sale into equal CGST and SGST", () => {
    const split = splitGst({ taxableValue: 1000, rate: 18, supplyType: "intra" });
    expect(split.cgst).toBe(90);
    expect(split.sgst).toBe(90);
    expect(split.igst).toBe(0);
    expect(split.total).toBe(180);
  });

  it("charges a single IGST for an inter-state sale", () => {
    const split = splitGst({ taxableValue: 1000, rate: 18, supplyType: "inter" });
    expect(split.cgst).toBe(0);
    expect(split.sgst).toBe(0);
    expect(split.igst).toBe(180);
  });

  it("never loses a paisa when the tax is an odd number", () => {
    // 999 * 5% = 49.95 -> 24.97 + 24.98
    for (const taxable of [999, 333.33, 7, 1234.57]) {
      for (const rate of [5, 12, 18, 28]) {
        const split = splitGst({ taxableValue: taxable, rate, supplyType: "intra" });
        expect(sum(split.cgst, split.sgst), `${taxable} @ ${rate}%`).toBe(split.total);
        expect(split.igst).toBe(0);
      }
    }
  });

  it("treats an exempt line as zero tax", () => {
    const split = splitGst({ taxableValue: 500, rate: 0 });
    expect(split.total).toBe(0);
    expect(split.cgst).toBe(0);
  });
});

describe("supplyTypeFor", () => {
  it("is intra-state when the codes match", () => {
    expect(supplyTypeFor({ storeStateCode: "21", placeOfSupply: "21" })).toBe("intra");
  });

  it("is inter-state when they differ", () => {
    expect(supplyTypeFor({ storeStateCode: "21", placeOfSupply: "07" })).toBe("inter");
  });

  it("assumes intra-state when either code is missing", () => {
    // A single-outlet shop almost always sells in its own state, and guessing
    // inter-state would wrongly zero CGST/SGST on every bill.
    expect(supplyTypeFor({ storeStateCode: "21", placeOfSupply: "" })).toBe("intra");
    expect(supplyTypeFor({})).toBe("intra");
  });
});

describe("rateForLine", () => {
  it("uses the product rate when it has one", () => {
    expect(rateForLine({ taxRate: 12 }, 18)).toBe(12);
  });

  it("falls back to the shop default", () => {
    expect(rateForLine({ taxRate: null }, 18)).toBe(18);
    expect(rateForLine({}, 5)).toBe(5);
  });

  it("respects an explicit zero as exempt", () => {
    expect(rateForLine({ taxRate: 0 }, 18)).toBe(0);
  });
});

describe("hsnSummary", () => {
  it("groups lines by HSN and totals them", () => {
    const rows = hsnSummary(
      [
        { hsn: "1905", lineTotal: 100, quantity: 2 },
        { hsn: "1905", lineTotal: 50, quantity: 1 },
        { hsn: "2105", lineTotal: 200, quantity: 4 },
      ],
      { defaultRate: 5, supplyType: "intra" }
    );

    const cake = rows.find((row) => row.hsn === "1905");
    expect(cake.taxableValue).toBe(150);
    expect(cake.quantity).toBe(3);
    expect(cake.cgst).toBe(3.75);
  });

  it("puts an unclassified line in the generic bucket", () => {
    const rows = hsnSummary([{ lineTotal: 100 }], { defaultRate: 5 });
    expect(rows[0].hsn).toBe("9999");
  });
});

describe("gstr1Row", () => {
  it("uses the stored breakup when there is one", () => {
    const row = gstr1Row({
      invoiceNumber: "INV-1",
      grandTotal: 1180,
      taxTotal: 180,
      taxBreakup: { taxableValue: 1000, rate: 18, cgst: 90, sgst: 90, igst: 0 },
      storeGstin: "21ABCDE1234F1Z5",
    });

    expect(row.taxableValue).toBe(1000);
    expect(row.cgst).toBe(90);
    expect(row.total).toBe(1180);
  });

  it("derives the breakup for an invoice raised before breakup was stored", () => {
    const row = gstr1Row(
      { invoiceNumber: "INV-2", grandTotal: 1180, taxTotal: 180, taxRate: 18 },
      { storeStateCode: "21" }
    );

    expect(row.taxableValue).toBe(1000);
    expect(row.cgst).toBe(90);
    expect(row.sgst).toBe(90);
  });
});

describe("evaluateCoupon", () => {
  const base = { active: true, type: "percent", value: 10, appliesTo: "all" };

  it("applies a percentage discount", () => {
    expect(evaluateCoupon(base, { subtotal: 1000 })).toEqual({ ok: true, discount: 100 });
  });

  it("applies a flat discount", () => {
    expect(evaluateCoupon({ ...base, type: "flat", value: 150 }, { subtotal: 1000 }).discount).toBe(150);
  });

  it("honours a maximum discount cap", () => {
    const result = evaluateCoupon({ ...base, value: 50, maxDiscount: 200 }, { subtotal: 1000 });
    expect(result.discount).toBe(200);
  });

  it("never discounts more than the bill", () => {
    expect(evaluateCoupon({ ...base, type: "flat", value: 5000 }, { subtotal: 300 }).discount).toBe(300);
  });

  it("refuses when the bill is below the minimum", () => {
    const result = evaluateCoupon({ ...base, minOrderValue: 500 }, { subtotal: 200 });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/minimum/i);
  });

  it("refuses an expired coupon", () => {
    const result = evaluateCoupon(
      { ...base, validUntil: new Date("2020-01-01") },
      { subtotal: 1000, now: new Date("2026-01-01") }
    );
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/expired/i);
  });

  it("refuses a coupon that has not started yet", () => {
    const result = evaluateCoupon(
      { ...base, validFrom: new Date("2030-01-01") },
      { subtotal: 1000, now: new Date("2026-01-01") }
    );
    expect(result.ok).toBe(false);
  });

  it("refuses once the usage limit is reached", () => {
    const result = evaluateCoupon({ ...base, usageLimit: 5 }, { subtotal: 1000, usedTotal: 5 });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/usage limit/i);
  });

  it("refuses a repeat use by the same customer", () => {
    const result = evaluateCoupon({ ...base, perCustomerLimit: 1 }, { subtotal: 1000, usedByCustomer: 1 });
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/already used/i);
  });

  it("refuses an inactive coupon", () => {
    expect(evaluateCoupon({ ...base, active: false }, { subtotal: 1000 }).ok).toBe(false);
  });

  it("refuses a coupon for the wrong order type", () => {
    const result = evaluateCoupon({ ...base, appliesTo: "delivery" }, { subtotal: 1000, orderType: "dine_in" });
    expect(result.ok).toBe(false);
  });

  it("handles a missing coupon without throwing", () => {
    expect(evaluateCoupon(null, { subtotal: 100 }).ok).toBe(false);
  });
});

describe("walletDelta", () => {
  it("adds for money coming in and subtracts for money going out", () => {
    expect(walletDelta("topup", 500)).toBe(500);
    expect(walletDelta("refund", 200)).toBe(200);
    expect(walletDelta("spend", 300)).toBe(-300);
    expect(walletDelta("adjustment", 50)).toBe(-50);
  });
});
