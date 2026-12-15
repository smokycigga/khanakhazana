// Counter billing end to end: tables and joining, KOT routing, settling a bill,
// split billing, and the captain incentive that follows a closed tab.
//
// The behaviour pinned hardest here is the money: a split must not create
// revenue, an incentive must not be paid twice, and a settled table must go
// back to free.
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { makeCustomer, makeProduct } from "./helpers/factories.js";
import { signIn, useMemoryDatabase } from "./helpers/integration.js";
import app from "../app.js";
import Captain from "../models/Captain.js";
import CaptainIncentive from "../models/CaptainIncentive.js";
import Kot from "../models/Kot.js";
import Order from "../models/Order.js";
import Table from "../models/Table.js";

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

const makeTable = (name, overrides = {}) => Table.create({ name, area: "Main", seats: 4, ...overrides });

const makeCaptain = (overrides = {}) =>
  Captain.create({ name: `Captain ${Math.random().toString(36).slice(2, 7)}`, ...overrides });

describe("tables", () => {
  it("creates a table and rejects a duplicate name", async () => {
    const created = await request(app).post("/api/pos/tables").set(as()).send({ name: "T1", seats: 4 });
    expect(created.status).toBe(201);
    expect(created.body.table.status).toBe("free");

    const dup = await request(app).post("/api/pos/tables").set(as()).send({ name: "T1" });
    expect(dup.status).toBe(409);
  });

  it("lists the floor", async () => {
    await makeTable("T1");
    await makeTable("T2", { area: "Terrace" });

    const res = await request(app).get("/api/pos/tables").set(as());
    expect(res.status).toBe(200);
    expect(res.body.tables).toHaveLength(2);
  });

  it("refuses to delete a table with an open bill", async () => {
    const table = await makeTable("T9");
    const order = await Order.create({
      orderNumber: "CS-TEST-9001",
      customerSnapshot: { name: "Guest", phone: "9000000000" },
      source: "walk_in",
      channel: "dine_in",
      orderType: "dine_in",
      fulfilment: { type: "dine_in", date: "2026-12-11", slot: "" },
      items: [{ name: "Cake", unitPrice: 500, quantity: 1, lineTotal: 500 }],
      subtotal: 500,
      grandTotal: 500,
      status: "confirmed",
      dining: { tables: [table._id] },
    });
    await Table.updateOne({ _id: table._id }, { $set: { status: "occupied", currentOrder: order._id } });

    const res = await request(app).delete(`/api/pos/tables/${table._id}`).set(as());
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("open bill");
  });
});

describe("joining and transferring tables", () => {
  const openDineIn = async (tables = []) => {
    const order = await Order.create({
      orderNumber: `CS-TEST-${Math.floor(Math.random() * 9000) + 1000}`,
      customerSnapshot: { name: "Guest", phone: "9000000001" },
      source: "walk_in",
      channel: "dine_in",
      orderType: "dine_in",
      fulfilment: { type: "dine_in", date: "2026-12-11", slot: "" },
      items: [{ name: "Cake", unitPrice: 500, quantity: 1, lineTotal: 500 }],
      subtotal: 500,
      grandTotal: 500,
      status: "confirmed",
      dining: { tables: tables.map((table) => table._id) },
    });
    if (tables.length) {
      await Table.updateMany(
        { _id: { $in: tables.map((table) => table._id) } },
        { $set: { status: "occupied", currentOrder: order._id } }
      );
    }
    return order;
  };

  it("joins a second table onto one tab", async () => {
    const t1 = await makeTable("T1");
    const t2 = await makeTable("T2");
    const order = await openDineIn([t1]);

    const res = await request(app)
      .post("/api/pos/tables/join")
      .set(as())
      .send({ orderId: String(order._id), tableIds: [String(t2._id)] });

    expect(res.status).toBe(200);
    expect(res.body.order.dining.tables).toHaveLength(2);

    const refreshed = await Table.findById(t2._id);
    expect(refreshed.status).toBe("occupied");
    expect(String(refreshed.currentOrder)).toBe(String(order._id));
  });

  it("refuses to join a table that already has its own bill", async () => {
    const t1 = await makeTable("T1");
    const t2 = await makeTable("T2");
    const first = await openDineIn([t1]);
    await openDineIn([t2]);

    const res = await request(app)
      .post("/api/pos/tables/join")
      .set(as())
      .send({ orderId: String(first._id), tableIds: [String(t2._id)] });

    expect(res.status).toBe(409);
  });

  it("moves a tab to another table and frees the old one", async () => {
    const from = await makeTable("T5");
    const to = await makeTable("T6");
    const order = await openDineIn([from]);

    const res = await request(app)
      .post("/api/pos/tables/transfer")
      .set(as())
      .send({ orderId: String(order._id), fromTableId: String(from._id), toTableId: String(to._id) });

    expect(res.status).toBe(200);
    expect((await Table.findById(from._id)).status).toBe("free");
    expect((await Table.findById(to._id)).status).toBe("occupied");
    // The response populates tables, so compare by id.
    expect(res.body.order.dining.tables.map((table) => String(table._id))).toEqual([String(to._id)]);
  });
});

describe("counter billing", () => {
  const setupMenu = async () => {
    const bakery = await makeProduct({ name: "Croissant", basePrice: 120, station: "Bakery" });
    const kitchen = await makeProduct({ name: "Sandwich", basePrice: 180, station: "Kitchen" });
    return { bakery, kitchen };
  };

  it("opens a dine-in bill, routes KOTs by station, and occupies the table", async () => {
    const { bakery, kitchen } = await setupMenu();
    const table = await makeTable("T1");

    const res = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "dine_in",
        tableIds: [String(table._id)],
        guests: 2,
        items: [
          { productId: String(bakery._id), quantity: 2 },
          { productId: String(kitchen._id), quantity: 1 },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.order.orderType).toBe("dine_in");
    expect(res.body.order.subtotal).toBe(420); // 120*2 + 180
    expect(res.body.order.status).toBe("confirmed");

    const kots = await Kot.find({ order: res.body.order._id }).lean();
    expect(kots).toHaveLength(2);
    expect(kots.map((kot) => kot.station).sort()).toEqual(["Bakery", "Kitchen"]);
    expect(kots.find((kot) => kot.station === "Bakery").tableLabel).toBe("T1");

    expect((await Table.findById(table._id)).status).toBe("occupied");
  });

  it("requires a table for a dine-in bill", async () => {
    const { bakery } = await setupMenu();
    const res = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({ orderType: "dine_in", items: [{ productId: String(bakery._id), quantity: 1 }] });

    expect(res.status).toBe(400);
    expect(res.body.message).toContain("table");
  });

  it("refuses a table that is already occupied", async () => {
    const { bakery } = await setupMenu();
    const table = await makeTable("T2");

    await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "dine_in",
        tableIds: [String(table._id)],
        items: [{ productId: String(bakery._id), quantity: 1 }],
      });

    const second = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "dine_in",
        tableIds: [String(table._id)],
        items: [{ productId: String(bakery._id), quantity: 1 }],
      });

    expect(second.status).toBe(409);
  });

  it("closes a takeaway bill immediately when it is paid in full", async () => {
    const { bakery } = await setupMenu();

    const res = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        items: [{ productId: String(bakery._id), quantity: 1 }],
        payments: [{ amount: 120, method: "cash" }],
      });

    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe("completed");
    expect(res.body.order.payment.status).toBe("paid");
  });

  it("keeps a part-paid bill open", async () => {
    const { bakery } = await setupMenu();
    const table = await makeTable("T3");

    const res = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "dine_in",
        tableIds: [String(table._id)],
        items: [{ productId: String(bakery._id), quantity: 2 }],
        payments: [{ amount: 100, method: "upi" }],
      });

    expect(res.status).toBe(201);
    expect(res.body.order.status).toBe("confirmed");
    expect(res.body.order.amountPaid).toBe(100);
    expect((await Table.findById(table._id)).status).toBe("occupied");
  });

  it("rejects a payment larger than the bill", async () => {
    const { bakery } = await setupMenu();
    const res = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        items: [{ productId: String(bakery._id), quantity: 1 }],
        payments: [{ amount: 500, method: "cash" }],
      });

    expect(res.status).toBe(400);
  });
});

describe("settling", () => {
  it("completes the bill, frees the table and accrues the captain incentive", async () => {
    const product = await makeProduct({ basePrice: 1000, station: "Bakery" });
    const table = await makeTable("T1");
    const captain = await makeCaptain({ incentivePercent: 5, incentiveFlat: 20 });

    const created = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "dine_in",
        tableIds: [String(table._id)],
        captainId: String(captain._id),
        items: [{ productId: String(product._id), quantity: 1 }],
      });

    const orderId = created.body.order._id;

    const res = await request(app)
      .post(`/api/pos/orders/${orderId}/settle`)
      .set(as())
      .send({ payments: [{ amount: 1000, method: "cash" }] });

    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe("completed");
    expect(res.body.order.payment.status).toBe("paid");
    expect((await Table.findById(table._id)).status).toBe("free");

    const incentive = await CaptainIncentive.findOne({ order: orderId });
    expect(incentive).toBeTruthy();
    expect(incentive.baseAmount).toBe(1000);
    // 5% of 1000 + 20 flat
    expect(incentive.amount).toBe(70);
    expect(incentive.status).toBe("accrued");
  });

  it("does not pay the captain twice if the bill is settled again", async () => {
    const product = await makeProduct({ basePrice: 500 });
    const captain = await makeCaptain({ incentivePercent: 10 });

    const created = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        captainId: String(captain._id),
        items: [{ productId: String(product._id), quantity: 1 }],
      });

    const orderId = created.body.order._id;
    await request(app).post(`/api/pos/orders/${orderId}/settle`).set(as()).send({ payments: [{ amount: 500, method: "cash" }] });

    const again = await request(app)
      .post(`/api/pos/orders/${orderId}/settle`)
      .set(as())
      .send({ payments: [] });

    expect(again.status).toBe(400); // already closed
    expect(await CaptainIncentive.countDocuments({ order: orderId })).toBe(1);
  });

  it("accrues nothing when the captain has no incentive rule", async () => {
    const product = await makeProduct({ basePrice: 400 });
    const captain = await makeCaptain();

    const created = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        captainId: String(captain._id),
        items: [{ productId: String(product._id), quantity: 1 }],
      });

    await request(app)
      .post(`/api/pos/orders/${created.body.order._id}/settle`)
      .set(as())
      .send({ payments: [{ amount: 400, method: "cash" }] });

    expect(await CaptainIncentive.countDocuments({ order: created.body.order._id })).toBe(0);
  });
});

describe("split billing", () => {
  const openBill = async () => {
    const product = await makeProduct({ basePrice: 1000 });
    const created = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({ orderType: "takeaway", items: [{ productId: String(product._id), quantity: 1 }] });
    return created.body.order._id;
  };

  it("splits a bill equally into receipts that sum to the total", async () => {
    const orderId = await openBill();

    const res = await request(app)
      .post(`/api/pos/orders/${orderId}/split-bill`)
      .set(as())
      .send({ mode: "equal", guests: 3 });

    expect(res.status).toBe(200);
    expect(res.body.splits).toHaveLength(3);
    expect(res.body.splits.map((split) => split.amount)).toEqual([333.33, 333.33, 333.34]);
    expect(res.body.splits[0].receiptNo).toMatch(/-S01$/);
    expect(res.body.fullyPaid).toBe(true);
    expect(res.body.remaining).toBe(0);

    const order = await Order.findById(orderId);
    expect(order.amountPaid).toBe(1000);
    expect(order.grandTotal).toBe(1000); // revenue counted once
  });

  it("accepts a custom split and reports what is left", async () => {
    const orderId = await openBill();

    const res = await request(app)
      .post(`/api/pos/orders/${orderId}/split-bill`)
      .set(as())
      .send({ mode: "custom", parts: [{ amount: 400, method: "cash" }, { amount: 300, method: "upi" }] });

    expect(res.status).toBe(200);
    expect(res.body.remaining).toBe(300);
    expect(res.body.fullyPaid).toBe(false);
  });

  it("rejects a split that exceeds the bill", async () => {
    const orderId = await openBill();

    const res = await request(app)
      .post(`/api/pos/orders/${orderId}/split-bill`)
      .set(as())
      .send({ mode: "custom", parts: [{ amount: 900 }, { amount: 900 }] });

    expect(res.status).toBe(400);
  });

  it("continues numbering when a bill is split twice", async () => {
    const orderId = await openBill();

    await request(app)
      .post(`/api/pos/orders/${orderId}/split-bill`)
      .set(as())
      .send({ mode: "custom", parts: [{ amount: 400 }] });

    const second = await request(app)
      .post(`/api/pos/orders/${orderId}/split-bill`)
      .set(as())
      .send({ mode: "custom", parts: [{ amount: 300 }] });

    expect(second.status).toBe(200);
    expect(second.body.splits[0].receiptNo).toMatch(/-S02$/);
  });
});

describe("kitchen board", () => {
  it("lists open tickets and lets a station bump them", async () => {
    const product = await makeProduct({ basePrice: 200, station: "Bakery" });

    await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({ orderType: "takeaway", items: [{ productId: String(product._id), quantity: 1 }] });

    const board = await request(app).get("/api/pos/kots").set(as());
    expect(board.status).toBe(200);
    expect(board.body.kots).toHaveLength(1);

    const bumped = await request(app)
      .put(`/api/pos/kots/${board.body.kots[0]._id}/status`)
      .set(as())
      .send({ status: "ready" });

    expect(bumped.status).toBe(200);
    expect(bumped.body.kot.status).toBe("ready");
    expect(bumped.body.kot.bumpedAt).toBeTruthy();
  });
});

describe("permissions", () => {
  it("lets staff run the counter but not touch captains", async () => {
    const staff = await signIn("staff");

    const tables = await request(app).get("/api/pos/tables").set(as(staff));
    expect(tables.status).toBe(200);

    const captains = await request(app).get("/api/captains").set(as(staff));
    expect(captains.status).toBe(403);
  });

  it("keeps accounts out of the floor", async () => {
    const accounts = await signIn("accounts");
    const res = await request(app).get("/api/pos/tables").set(as(accounts));
    expect(res.status).toBe(403);
  });
});

describe("captain incentives", () => {
  it("reports accrued and paid totals, then settles them", async () => {
    const captain = await makeCaptain({ incentivePercent: 10 });
    const product = await makeProduct({ basePrice: 1000 });

    for (let index = 0; index < 2; index += 1) {
      const created = await request(app)
        .post("/api/pos/orders")
        .set(as())
        .send({
          orderType: "takeaway",
          captainId: String(captain._id),
          items: [{ productId: String(product._id), quantity: 1 }],
        });
      await request(app)
        .post(`/api/pos/orders/${created.body.order._id}/settle`)
        .set(as())
        .send({ payments: [{ amount: 1000, method: "cash" }] });
    }

    const list = await request(app).get("/api/captains").set(as());
    const row = list.body.captains.find((entry) => String(entry._id) === String(captain._id));
    expect(row.incentives.accrued).toBe(200); // 2 x 100
    expect(row.incentives.orders).toBe(2);

    const settled = await request(app)
      .post("/api/captains/incentives/settle")
      .set(as())
      .send({ captainId: String(captain._id) });

    expect(settled.status).toBe(200);
    expect(settled.body.settled).toBe(2);
    expect(settled.body.amount).toBe(200);

    const after = await request(app).get(`/api/captains/${captain._id}/incentives`).set(as());
    expect(after.body.totals.accrued).toBe(0);
    expect(after.body.totals.paid).toBe(200);
  });

  it("archives a captain with history instead of deleting", async () => {
    const captain = await makeCaptain({ incentivePercent: 10 });
    const product = await makeProduct({ basePrice: 500 });

    const created = await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({
        orderType: "takeaway",
        captainId: String(captain._id),
        items: [{ productId: String(product._id), quantity: 1 }],
      });
    await request(app)
      .post(`/api/pos/orders/${created.body.order._id}/settle`)
      .set(as())
      .send({ payments: [{ amount: 500, method: "cash" }] });

    const res = await request(app).delete(`/api/captains/${captain._id}`).set(as());
    expect(res.status).toBe(200);
    expect(res.body.archived).toBe(true);
    expect((await Captain.findById(captain._id)).active).toBe(false);
  });
});

describe("offline retries", () => {
  // An offline till resends the same bill until it gets an answer. These tests
  // pin the guarantee that makes queueing safe: one ref, one bill.
  const orderBody = (product, clientRef) => ({
    orderType: "takeaway",
    items: [{ productId: String(product._id), quantity: 1 }],
    payments: [{ amount: 200, method: "cash" }],
    clientRef,
  });

  it("returns the original bill when the same clientRef is retried", async () => {
    const product = await makeProduct({ basePrice: 200 });

    const first = await request(app).post("/api/pos/orders").set(as()).send(orderBody(product, "till-a-001"));
    const second = await request(app).post("/api/pos/orders").set(as()).send(orderBody(product, "till-a-001"));

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(String(second.body.order._id)).toBe(String(first.body.order._id));
    expect(await Order.countDocuments({ clientRef: "till-a-001" })).toBe(1);
  });

  it("does not charge the guest twice on a retry", async () => {
    const product = await makeProduct({ basePrice: 200 });

    await request(app).post("/api/pos/orders").set(as()).send(orderBody(product, "till-a-002"));
    await request(app).post("/api/pos/orders").set(as()).send(orderBody(product, "till-a-002"));

    const orders = await Order.find({ clientRef: "till-a-002" }).lean();
    expect(orders).toHaveLength(1);
    expect(orders[0].amountPaid).toBe(200);
  });

  it("treats a different clientRef as a different bill", async () => {
    const product = await makeProduct({ basePrice: 200 });

    await request(app).post("/api/pos/orders").set(as()).send(orderBody(product, "till-b-001"));
    await request(app).post("/api/pos/orders").set(as()).send(orderBody(product, "till-b-002"));

    expect(await Order.countDocuments({ clientRef: { $in: ["till-b-001", "till-b-002"] } })).toBe(2);
  });

  it("still creates ordinary online orders with no clientRef", async () => {
    const product = await makeProduct({ basePrice: 200 });

    await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({ orderType: "takeaway", items: [{ productId: String(product._id), quantity: 1 }] });
    await request(app)
      .post("/api/pos/orders")
      .set(as())
      .send({ orderType: "takeaway", items: [{ productId: String(product._id), quantity: 1 }] });

    expect(await Order.countDocuments({ clientRef: { $exists: false } })).toBe(2);
  });
});
