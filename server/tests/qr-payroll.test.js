// QR ordering, payroll and the print bridge.
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { makeProduct } from "./helpers/factories.js";
import { signIn, useMemoryDatabase } from "./helpers/integration.js";
import app from "../app.js";
import Kot from "../models/Kot.js";
import Order from "../models/Order.js";
import Payroll from "../models/Payroll.js";
import Table from "../models/Table.js";
import User from "../models/User.js";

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
describe("QR ordering", () => {
  const setup = async () => {
    const product = await makeProduct({ name: "Chocolate Truffle", basePrice: 800 });
    const created = await request(app).post("/api/pos/tables").set(as()).send({ name: "T7", seats: 4 });
    return { product, table: created.body.table };
  };

  it("gives every table an unguessable token", async () => {
    const { table } = await setup();
    expect(table.qrToken).toMatch(/^[a-f0-9]{32}$/);
  });

  it("serves the menu to a guest with no login", async () => {
    const { table } = await setup();

    const res = await request(app).get(`/api/qr/${table.qrToken}`);
    expect(res.status).toBe(200);
    expect(res.body.table.name).toBe("T7");
    expect(res.body.menu.length).toBeGreaterThan(0);
    expect(res.body.menu[0].name).toBe("Chocolate Truffle");
  });

  it("rejects a made-up token", async () => {
    const res = await request(app).get("/api/qr/deadbeefdeadbeefdeadbeefdeadbeef");
    expect(res.status).toBe(404);
  });

  it("places an order from the table and sends a ticket to the kitchen", async () => {
    const { product, table } = await setup();

    const res = await request(app)
      .post(`/api/qr/${table.qrToken}/order`)
      .send({ items: [{ productId: String(product._id), quantity: 2 }], guests: 2, name: "Anita" });

    expect(res.status).toBe(201);
    expect(res.body.order.subtotal).toBe(1600); // priced from the catalogue

    const saved = await Table.findById(table._id);
    expect(saved.status).toBe("occupied");

    const kots = await Kot.find({ order: res.body.order._id }).lean();
    expect(kots.length).toBe(1);
    expect(kots[0].tableLabel).toBe("T7");
  });

  it("ignores any price the guest sends and uses the catalogue", async () => {
    const { product, table } = await setup();

    const res = await request(app)
      .post(`/api/qr/${table.qrToken}/order`)
      // A tampered client trying to pay ₹1.
      .send({ items: [{ productId: String(product._id), quantity: 1, unitPrice: 1 }] });

    expect(res.status).toBe(201);
    const order = await Order.findById(res.body.order._id);
    expect(order.items[0].unitPrice).toBe(800);
  });

  it("refuses an unavailable product", async () => {
    const { product, table } = await setup();
    await product.updateOne({ availability: "sold_out" });

    const res = await request(app)
      .post(`/api/qr/${table.qrToken}/order`)
      .send({ items: [{ productId: String(product._id), quantity: 1 }] });

    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/no longer available/i);
  });
});

// ---------------------------------------------------------------------------
describe("thermal printing", () => {
  const paidOrder = async () => {
    const product = await makeProduct({ name: "Truffle", basePrice: 500 });
    const res = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        items: [{ productId: String(product._id), quantity: 1 }],
        payments: [{ amount: 500, method: "cash" }],
      });
    return res.body.order;
  };

  it("renders a receipt with the store name and total", async () => {
    const order = await paidOrder();
    const res = await request(app).get(`/api/print/receipt/${order._id}`).set(as());

    expect(res.status).toBe(200);
    expect(res.body.text).toContain(order.orderNumber);
    expect(res.body.text).toContain("500.00");
    expect(res.body.escpos.length).toBeGreaterThan(0);
  });

  it("returns the payload instead of failing when no bridge is configured", async () => {
    const order = await paidOrder();
    const res = await request(app)
      .post("/api/print/send")
      .set(as())
      .send({ target: "receipt", orderId: String(order._id) });

    expect(res.status).toBe(200);
    expect(res.body.delivered).toBe(false);
    expect(res.body.lines.length).toBeGreaterThan(0);
  });

  it("renders every ticket for an order", async () => {
    const order = await paidOrder();
    const res = await request(app).get(`/api/print/order/${order._id}/kots`).set(as());

    expect(res.status).toBe(200);
    expect(res.body.tickets.length).toBeGreaterThan(0);
    expect(res.body.tickets[0].escpos.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
describe("payroll", () => {
  it("generates draft payslips from salary", async () => {
    await User.create({
      name: "Ramesh",
      email: "ramesh@test.local",
      passwordHash: "x",
      role: "staff",
      monthlySalary: 20000,
    });

    const res = await request(app)
      .post("/api/payroll/generate")
      .set(as())
      .send({ month: "2026-12" });

    expect(res.status).toBe(201);
    const row = res.body.rows.find((entry) => entry.name === "Ramesh");
    expect(row.baseSalary).toBe(20000);
    expect(row.netPay).toBe(20000);
    expect(row.status).toBe("draft");
  });

  it("skips people with no salary and no incentive", async () => {
    await User.create({ name: "Unpaid Intern", email: "intern@test.local", passwordHash: "x", role: "staff" });

    const res = await request(app)
      .post("/api/payroll/generate")
      .set(as())
      .send({ month: "2026-12" });

    expect(res.body.rows.some((row) => row.name === "Unpaid Intern")).toBe(false);
  });

  it("applies deductions and marks payslips paid", async () => {
    await User.create({ name: "Sita", email: "sita@test.local", passwordHash: "x", role: "staff", monthlySalary: 30000 });

    const generated = await request(app).post("/api/payroll/generate").set(as()).send({ month: "2026-12" });
    const row = generated.body.rows.find((entry) => entry.name === "Sita");

    const updated = await request(app)
      .put(`/api/payroll/${row._id}`)
      .set(as())
      .send({ deductions: 2000 });
    expect(updated.body.row.netPay).toBe(28000);

    const paid = await request(app)
      .post("/api/payroll/pay")
      .set(as())
      .send({ ids: [String(row._id)] });
    expect(paid.body.paid).toBe(1);
    expect(paid.body.amount).toBe(28000);

    expect((await Payroll.findById(row._id)).status).toBe("paid");
  });

  it("refuses to edit a payslip that is already paid", async () => {
    await User.create({ name: "Gita", email: "gita@test.local", passwordHash: "x", role: "staff", monthlySalary: 10000 });
    const generated = await request(app).post("/api/payroll/generate").set(as()).send({ month: "2026-12" });
    const row = generated.body.rows.find((entry) => entry.name === "Gita");

    await request(app).post("/api/payroll/pay").set(as()).send({ ids: [String(row._id)] });

    const res = await request(app).put(`/api/payroll/${row._id}`).set(as()).send({ deductions: 500 });
    expect(res.status).toBe(400);
  });

  it("keeps payroll away from staff", async () => {
    const staff = await signIn("staff");
    const res = await request(app).get("/api/payroll").set(as(staff));
    expect(res.status).toBe(403);
  });
});

// ---------------------------------------------------------------------------
describe("integration status", () => {
  it("reports which channels are wired without leaking secrets", async () => {
    const res = await request(app).get("/api/notifications/status").set(as());

    expect(res.status).toBe(200);
    expect(res.body.integrations.sms).toBeTruthy();
    expect(res.body.integrations.whatsapp).toBeTruthy();
    expect(JSON.stringify(res.body)).not.toMatch(/apiKey|accessToken|secret/i);
  });
});
