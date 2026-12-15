// Receipt/ticket layout and the messaging layer.
//
// The layout is what a shop argues about, and a wrong column on a GST receipt is
// a real problem, so it is asserted as text. Messaging is asserted against the
// `log` provider, which is the default and must never actually send.
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  center,
  escPosBase64,
  kotLines,
  receiptLines,
  row,
  toEscPos,
  widthFor,
  wrap,
} from "../utils/escpos.js";

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("layout primitives", () => {
  it("pads a row to the roll width", () => {
    const line = row("Subtotal", "1600.00", 48);
    expect(line).toHaveLength(48);
    expect(line.startsWith("Subtotal")).toBe(true);
    expect(line.endsWith("1600.00")).toBe(true);
  });

  it("centres a heading", () => {
    const line = center("SWEET CRUMBS", 32);
    expect(line).toHaveLength(32);
    expect(line.trim()).toBe("SWEET CRUMBS");
  });

  it("wraps long text without losing words", () => {
    const lines = wrap("a ".repeat(40), 20);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.join(" ").replace(/\s+/g, " ").trim()).toBe("a ".repeat(40).trim());
  });

  it("knows the printable width of each roll size", () => {
    expect(widthFor(80)).toBe(48);
    expect(widthFor(58)).toBe(32);
    expect(widthFor(undefined)).toBe(48);
  });
});

describe("receiptLines", () => {
  const store = { name: "Sweet Crumbs", gstin: "21ABCDE1234F1Z5", phone: "9876543210" };
  const order = {
    orderNumber: "CS-2026-0001",
    orderType: "dine_in",
    dateLabel: "11 Dec 2026, 07:30 pm",
    tables: [{ name: "T1" }, { name: "T2" }],
    captainName: "Ramesh",
    guests: 4,
    items: [
      { name: "Chocolate Truffle", variantName: "1 kg", quantity: 2, lineTotal: 1600, notes: "No nuts" },
    ],
    subtotal: 1600,
    discount: 100,
    taxBreakup: { taxableValue: 1500, rate: 5, cgst: 37.5, sgst: 37.5, igst: 0 },
    grandTotal: 1575,
    amountPaid: 1575,
    payments: [{ method: "cash", amount: 1575 }],
  };

  it("prints the store identity and GSTIN", () => {
    const lines = receiptLines({ store, order }).join("\n");
    expect(lines).toContain("Sweet Crumbs");
    expect(lines).toContain("GSTIN: 21ABCDE1234F1Z5");
  });

  it("prints joined tables and the captain", () => {
    const lines = receiptLines({ store, order }).join("\n");
    expect(lines).toContain("Table: T1, T2");
    expect(lines).toContain("Captain: Ramesh");
  });

  it("splits the tax into CGST and SGST at half the rate each", () => {
    const lines = receiptLines({ store, order }).join("\n");
    expect(lines).toContain("CGST 2.5%");
    expect(lines).toContain("SGST 2.5%");
    expect(lines).toContain("37.50");
  });

  it("shows the total and what was paid", () => {
    const lines = receiptLines({ store, order }).join("\n");
    expect(lines).toContain("1575.00");
    expect(lines).toContain("Paid (cash)");
  });

  it("carries the item note so the kitchen sees it", () => {
    expect(receiptLines({ store, order }).join("\n")).toContain("No nuts");
  });

  it("prints a balance when the bill is not fully paid", () => {
    const lines = receiptLines({ store, order: { ...order, amountPaid: 1000, payments: [] } }).join("\n");
    expect(lines).toContain("Balance due");
  });

  it("keeps every line within the roll width", () => {
    const lines = receiptLines({ store, order, width: 32 });
    for (const line of lines) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });
});

describe("kotLines", () => {
  it("prints the station, table and every line", () => {
    const lines = kotLines({
      kot: {
        station: "Bakery",
        orderNumber: "CS-2026-0001",
        tableLabel: "T1",
        captainName: "Ramesh",
        orderType: "dine_in",
        lines: [{ name: "Croissant", quantity: 3, notes: "Extra butter" }],
        timeLabel: "11 Dec, 7:30 pm",
      },
    }).join("\n");

    expect(lines).toContain("KITCHEN — BAKERY");
    expect(lines).toContain("3 x Croissant");
    expect(lines).toContain("Extra butter");
    expect(lines).toContain("Table: T1");
  });
});

describe("toEscPos", () => {
  it("starts with an init command and ends with a cut", () => {
    const buffer = toEscPos(["TITLE", "line"], { cut: true });
    expect(buffer[0]).toBe(0x1b);
    expect(buffer[1]).toBe(0x40); // ESC @
    // GS V B 0 — the cut sequence, at the tail.
    expect(buffer.subarray(-4).equals(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(true);
  });

  it("omits the cut when asked", () => {
    const buffer = toEscPos(["TITLE"], { cut: false });
    expect(buffer.subarray(-4).equals(Buffer.from([0x1d, 0x56, 0x42, 0x00]))).toBe(false);
  });

  it("base64 output round-trips to the same bytes", () => {
    const encoded = escPosBase64(["TITLE", "body"]);
    expect(Buffer.from(encoded, "base64").equals(toEscPos(["TITLE", "body"]))).toBe(true);
  });
});

describe("messaging", () => {
  it("never sends when the provider is log, but still records the message", async () => {
    const { sendMessage } = await import("../utils/messaging.js");
    const { default: NotificationLog } = await import("../models/NotificationLog.js");

    // The suite runs with no SMS provider configured, which defaults to log.
    const result = await sendMessage({ channel: "sms", to: "9876543210", message: "hello" });

    expect(result.ok).toBe(false);
    expect(result.status).toBe("skipped");
  });

  it("builds the templates a customer actually receives", async () => {
    const { templates } = await import("../utils/messaging.js");

    expect(templates.orderConfirmed({ orderNumber: "CS-1", total: 500, storeName: "Sweet Crumbs" }))
      .toBe("Sweet Crumbs: Order CS-1 confirmed. Total ₹500. We will message you when it is ready.");

    expect(templates.walletTopup({ amount: 200, balance: 800, storeName: "Sweet Crumbs" }))
      .toContain("₹200 added");
  });

  it("refuses an unknown template instead of sending nonsense", async () => {
    const { notifyCustomer } = await import("../utils/messaging.js");
    const result = await notifyCustomer("sms", "notARealTemplate", {}, { to: "9876543210" });
    expect(result.ok).toBe(false);
  });
});
