// The operations batch: GST filing, coupons, prepaid wallet, day-end close,
// guest feedback and reservations — exercised over HTTP against a real database.
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { makeCustomer, makeInvoice, makeOrder, makeProduct } from "./helpers/factories.js";
import { signIn, useMemoryDatabase } from "./helpers/integration.js";
import app from "../app.js";
import Coupon from "../models/Coupon.js";
import DayClose from "../models/DayClose.js";
import Feedback from "../models/Feedback.js";
import Invoice from "../models/Invoice.js";
import Order from "../models/Order.js";
import Reservation from "../models/Reservation.js";
import Table from "../models/Table.js";
import Wallet from "../models/Wallet.js";
import WalletTransaction from "../models/WalletTransaction.js";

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

// ---------------------------------------------------------------------------
describe("GST", () => {
  it("reports a summary and warns when no GSTIN is configured", async () => {
    await makeOrder({ items: [{ name: "Cake", unitPrice: 1000, quantity: 1, lineTotal: 1000 }] });

    const res = await request(app).get("/api/gst/summary").set(as());
    expect(res.status).toBe(200);
    expect(res.body.ready).toBe(false);
    expect(res.body.note).toMatch(/GSTIN/i);
  });

  it("splits a stored invoice into CGST and SGST", async () => {
    const invoice = await makeInvoice({});
    await Invoice.updateOne(
      { _id: invoice._id },
      {
        $set: {
          taxRate: 18,
          taxTotal: 180,
          taxBreakup: { taxableValue: 1000, rate: 18, cgst: 90, sgst: 90, igst: 0, total: 180 },
          storeGstin: "21ABCDE1234F1Z5",
        },
      }
    );

    const res = await request(app).post("/api/gst/verify").set(as()).send({ invoiceId: String(invoice._id) });
    expect(res.status).toBe(200);
    expect(res.body.computed.cgst).toBe(90);
    expect(res.body.computed.sgst).toBe(90);
    expect(res.body.matches).toBe(true);
  });

  it("exports GSTR-1 as CSV with the portal columns", async () => {
    const invoice = await makeInvoice({});
    await Invoice.updateOne(
      { _id: invoice._id },
      {
        $set: {
          invoiceNumber: "INV-GST-2",
          taxRate: 18,
          taxTotal: 180,
          taxBreakup: { taxableValue: 1000, rate: 18, cgst: 90, sgst: 90, igst: 0, total: 180 },
        },
      }
    );

    const res = await request(app).get("/api/gst/gstr1.csv").set(as());
    expect(res.status).toBe(200);
    const header = res.text.split("\r\n")[0];
    expect(header).toContain("GSTIN");
    expect(header).toContain("CGST");
    expect(header).toContain("HSN");
    expect(res.text).toContain("INV-GST-2");
  });

  it("keeps GST filing away from staff", async () => {
    const staff = await signIn("staff");
    const res = await request(app).get("/api/gst/summary").set(as(staff));
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
describe("coupons", () => {
  const makeCoupon = (overrides = {}) =>
    Coupon.create({ code: `SAVE${Math.floor(Math.random() * 9000) + 1000}`, type: "percent", value: 10, ...overrides });

  it("creates a coupon and rejects a duplicate code", async () => {
    const created = await request(app)
      .post("/api/promo/coupons")
      .set(as())
      .send({ code: "WELCOME10", type: "percent", value: 10 });
    expect(created.status).toBe(201);

    const dup = await request(app)
      .post("/api/promo/coupons")
      .set(as())
      .send({ code: "welcome10", type: "percent", value: 10 });
    expect(dup.status).toBe(409);
  });

  it("quotes a discount without committing it", async () => {
    await makeCoupon({ code: "TEN", value: 10 });

    const res = await request(app)
      .post("/api/promo/coupons/check")
      .set(as())
      .send({ code: "ten", subtotal: 1000 });

    expect(res.status).toBe(200);
    expect(res.body.discount).toBe(100);
    expect(await Coupon.countDocuments({ usedCount: { $gt: 0 } })).toBe(0); // nothing consumed
  });

  it("refuses a coupon below its minimum bill", async () => {
    await makeCoupon({ code: "BIG", value: 20, minOrderValue: 2000 });

    const res = await request(app)
      .post("/api/promo/coupons/check")
      .set(as())
      .send({ code: "BIG", subtotal: 500 });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/minimum/i);
  });

  it("stops a customer using the same coupon twice", async () => {
    const coupon = await makeCoupon({ code: "ONCE", perCustomerLimit: 1 });
    await request(app)
      .post("/api/promo/coupons/check")
      .set(as())
      .send({ code: "ONCE", subtotal: 1000, phone: "9812345678" });

    // Record a redemption for that phone, then try again.
    const order = await makeOrder();
    await Order.updateOne({ _id: order._id }, { $set: { orderNumber: "CS-TEST-7001" } });
    await app; // no-op, keeps the import meaningful

    const { default: CouponRedemption } = await import("../models/CouponRedemption.js");
    await CouponRedemption.create({
      coupon: coupon._id,
      code: "ONCE",
      order: order._id,
      orderNumber: "CS-TEST-7001",
      phone: "9812345678",
      discount: 100,
    });

    const res = await request(app)
      .post("/api/promo/coupons/check")
      .set(as())
      .send({ code: "ONCE", subtotal: 1000, phone: "9812345678" });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/already used/i);
  });

  it("deactivates a used coupon instead of deleting it", async () => {
    const coupon = await makeCoupon({ code: "USED" });
    const order = await makeOrder();
    const { default: CouponRedemption } = await import("../models/CouponRedemption.js");
    await CouponRedemption.create({
      coupon: coupon._id,
      code: "USED",
      order: order._id,
      orderNumber: "CS-TEST-7002",
      discount: 50,
    });

    const res = await request(app).delete(`/api/promo/coupons/${coupon._id}`).set(as());
    expect(res.status).toBe(200);
    expect(res.body.archived).toBe(true);
    expect((await Coupon.findById(coupon._id)).active).toBe(false);
  });
});

// ---------------------------------------------------------------------------
describe("prepaid wallet", () => {
  it("tops up a wallet and records the entry", async () => {
    const customer = await makeCustomer();

    const res = await request(app)
      .post("/api/promo/wallets/topup")
      .set(as())
      .send({ customerId: String(customer._id), amount: 1000, method: "cash" });

    expect(res.status).toBe(201);
    expect(res.body.wallet.balance).toBe(1000);
    expect(res.body.entry.balanceAfter).toBe(1000);
    expect(await WalletTransaction.countDocuments({ customer: customer._id })).toBe(1);
  });

  it("spends from the wallet and refuses to overdraw", async () => {
    const customer = await makeCustomer();
    await request(app)
      .post("/api/promo/wallets/topup")
      .set(as())
      .send({ customerId: String(customer._id), amount: 500 });

    const spend = await request(app)
      .post("/api/promo/wallets/spend")
      .set(as())
      .send({ customerId: String(customer._id), amount: 200 });
    expect(spend.status).toBe(200);
    expect(spend.body.wallet.balance).toBe(300);

    const tooMuch = await request(app)
      .post("/api/promo/wallets/spend")
      .set(as())
      .send({ customerId: String(customer._id), amount: 10000 });
    expect(tooMuch.status).toBe(400);
    expect(tooMuch.body.message).toMatch(/insufficient/i);
  });

  it("reports total wallet liability", async () => {
    const customer = await makeCustomer();
    await request(app)
      .post("/api/promo/wallets/topup")
      .set(as())
      .send({ customerId: String(customer._id), amount: 750 });

    const res = await request(app).get("/api/promo/wallets").set(as());
    expect(res.status).toBe(200);
    expect(res.body.totalLiability).toBe(750);
  });
});

// ---------------------------------------------------------------------------
describe("day-end close", () => {
  it("previews the day before anything is closed", async () => {
    const res = await request(app).get("/api/day-close/preview").set(as());
    expect(res.status).toBe(200);
    expect(res.body.closed).toBe(false);
    expect(res.body.byMethod).toBeTruthy();
  });

  it("closes the day and computes the cash variance", async () => {
    const product = await makeProduct({ basePrice: 1000 });
    await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        items: [{ productId: String(product._id), quantity: 1 }],
        payments: [{ amount: 1000, method: "cash" }],
      });

    const res = await request(app)
      .post("/api/day-close")
      .set(as())
      .send({ openingFloat: 500, countedCash: 1400 });

    expect(res.status).toBe(201);
    expect(res.body.dayClose.byMethod.cash).toBe(1000);
    // 500 float + 1000 cash taken = 1500 expected, 1400 counted -> -100.
    expect(res.body.dayClose.expectedCash).toBe(1500);
    expect(res.body.dayClose.variance).toBe(-100);
    expect(res.body.dayClose.locked).toBe(true);
  });

  it("refuses to close the same day twice", async () => {
    await request(app).post("/api/day-close").set(as()).send({ countedCash: 0 });
    const again = await request(app).post("/api/day-close").set(as()).send({ countedCash: 0 });

    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/already closed/i);
    expect(await DayClose.countDocuments({})).toBe(1);
  });

  it("keeps day-end away from staff", async () => {
    const staff = await signIn("staff");
    const res = await request(app).get("/api/day-close/preview").set(as(staff));
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
describe("guest feedback", () => {
  const makeOrderWithNumber = async (orderNumber) => {
    const order = await makeOrder();
    await Order.updateOne({ _id: order._id }, { $set: { orderNumber } });
    return order;
  };

  it("accepts feedback from a guest with only an order number", async () => {
    await makeOrderWithNumber("CS-FB-0001");

    const res = await request(app)
      .post("/api/feedback")
      .send({ orderNumber: "cs-fb-0001", score: 9, comment: "Lovely cakes" });

    expect(res.status).toBe(201);
    // The guest gets a thank-you, not the internal record.
    expect(res.body.message).toMatch(/thank you/i);
    expect(res.body.sentiment).toBeUndefined();

    const saved = await Feedback.findOne({ orderNumber: "CS-FB-0001" });
    expect(saved.sentiment).toBe("promoter");
  });

  it("refuses a second response for the same order", async () => {
    await makeOrderWithNumber("CS-FB-0002");
    await request(app).post("/api/feedback").send({ orderNumber: "CS-FB-0002", score: 10 });
    const again = await request(app).post("/api/feedback").send({ orderNumber: "CS-FB-0002", score: 2 });

    expect(again.status).toBe(409);
  });

  it("rejects feedback for an order that does not exist", async () => {
    const res = await request(app).post("/api/feedback").send({ orderNumber: "NOPE-1", score: 5 });
    expect(res.status).toBe(404);
  });

  it("computes NPS from promoters minus detractors", async () => {
    const rows = [
      { orderNumber: "N1", score: 10 },
      { orderNumber: "N2", score: 9 },
      { orderNumber: "N3", score: 8 },
      { orderNumber: "N4", score: 4 },
    ];
    for (const row of rows) {
      await makeOrderWithNumber(row.orderNumber);
      await request(app).post("/api/feedback").send(row);
    }

    const res = await request(app).get("/api/feedback/summary").set(as());
    expect(res.status).toBe(200);
    // 2 promoters, 1 passive, 1 detractor -> (2-1)/4 = 25
    expect(res.body.nps.score).toBe(25);
    expect(res.body.nps.responses).toBe(4);
  });
});

// ---------------------------------------------------------------------------
describe("reservations", () => {
  const booking = (overrides = {}) => ({
    name: "Anita",
    phone: "9812345678",
    date: "2026-12-20",
    time: "19:30",
    guests: 4,
    ...overrides,
  });

  it("books a table", async () => {
    const res = await request(app).post("/api/reservations").set(as()).send(booking());
    expect(res.status).toBe(201);
    expect(res.body.reservation.status).toBe("booked");
  });

  it("refuses a double booking on the same table", async () => {
    const table = await Table.create({ name: "T1" });
    await request(app).post("/api/reservations").set(as()).send(booking({ tableIds: [String(table._id)] }));

    const clash = await request(app)
      .post("/api/reservations")
      .set(as())
      .send(booking({ name: "Ravi", tableIds: [String(table._id)] }));

    expect(clash.status).toBe(409);
    expect(clash.body.message).toMatch(/already booked/i);
  });

  it("seating a guest occupies the table", async () => {
    const table = await Table.create({ name: "T2" });
    const created = await request(app)
      .post("/api/reservations")
      .set(as())
      .send(booking({ tableIds: [String(table._id)] }));

    const res = await request(app)
      .put(`/api/reservations/${created.body.reservation._id}/status`)
      .set(as())
      .send({ status: "seated" });

    expect(res.status).toBe(200);
    expect((await Table.findById(table._id)).status).toBe("occupied");
  });

  it("cancelling frees the table again", async () => {
    const table = await Table.create({ name: "T3" });
    const created = await request(app)
      .post("/api/reservations")
      .set(as())
      .send(booking({ tableIds: [String(table._id)] }));

    await request(app)
      .put(`/api/reservations/${created.body.reservation._id}/status`)
      .set(as())
      .send({ status: "seated" });
    await request(app)
      .put(`/api/reservations/${created.body.reservation._id}/status`)
      .set(as())
      .send({ status: "cancelled" });

    expect((await Table.findById(table._id)).status).toBe("free");
    expect(await Reservation.countDocuments({ status: "cancelled" })).toBe(1);
  });
});
