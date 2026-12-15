// Zomato / Swiggy ingestion.
//
// The security behaviour matters most here: the webhook is public by necessity,
// so the HMAC signature is the only thing separating "an order arrived" from
// "anyone on the internet can invent orders and burn the kitchen". Every
// refusal path is pinned.
import { beforeEach, describe, expect, it, vi } from "vitest";
import request from "supertest";

import { makeProduct } from "./helpers/factories.js";
import { seedSettings, signIn, useMemoryDatabase } from "./helpers/integration.js";
import app from "../app.js";
import Order from "../models/Order.js";
import Setting from "../models/Setting.js";
import { buildMenuPayload, signPayload } from "../controllers/aggregatorController.js";

useMemoryDatabase();

beforeEach(() => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const SECRET = "test-webhook-secret";

const enableProvider = async (provider = "zomato", overrides = {}) => {
  const settings = await Setting.getSettings();
  settings.set(`integrations.${provider}`, {
    enabled: true,
    storeId: "STORE-1",
    secret: SECRET,
    commissionPercent: 18,
    pushUrl: "",
    ...overrides,
  });
  await settings.save();
  return settings;
};

const payloadFor = (overrides = {}) => ({
  order_id: "ZOM-1001",
  status: "placed",
  customer: { name: "Ravi Kumar", phone: "9812345678" },
  delivery_address: { address: "12 MG Road", city: "Bhubaneswar", pincode: "751001" },
  items: [{ item_id: "Z-APPLE-PIE", name: "Apple Pie", quantity: 2, price: 250 }],
  total: 500,
  discount: 0,
  delivery_charge: 0,
  commission_percent: 18,
  ...overrides,
});

// Signs the exact bytes that will be sent, the way an aggregator would.
const postSigned = (provider, payload, { secret = SECRET, signature } = {}) => {
  const body = JSON.stringify(payload);
  const sig = signature ?? signPayload(body, secret);
  return request(app)
    .post(`/api/aggregator/${provider}/webhook`)
    .set("Content-Type", "application/json")
    .set("x-aggregator-signature", sig)
    .send(body);
};

describe("webhook security", () => {
  it("refuses when the integration is disabled", async () => {
    const res = await postSigned("zomato", payloadFor());
    expect(res.status).toBe(403);
    expect(res.body.message).toContain("not enabled");
  });

  it("refuses when no secret is configured, rather than accepting unverified orders", async () => {
    await enableProvider("zomato", { secret: "" });
    const res = await postSigned("zomato", payloadFor());
    expect(res.status).toBe(403);
    expect(res.body.message).toContain("secret");
  });

  it("rejects a bad signature", async () => {
    await enableProvider();
    const res = await postSigned("zomato", payloadFor(), { signature: "deadbeef" });
    expect(res.status).toBe(401);
  });

  it("rejects a signature made with the wrong secret", async () => {
    await enableProvider();
    const res = await postSigned("zomato", payloadFor(), { secret: "not-the-secret" });
    expect(res.status).toBe(401);
  });

  it("rejects an unknown provider", async () => {
    // swiggy is a known provider (just disabled), so use one we do not support.
    const res = await postSigned("doordash", payloadFor());
    expect(res.status).toBe(404);
  });

  it("refuses a known provider that is not enabled", async () => {
    await enableProvider("zomato");
    const res = await postSigned("swiggy", payloadFor());
    expect(res.status).toBe(403);
  });

  it("is reachable without a token, because the caller is a server with no login", async () => {
    await enableProvider();
    // No Authorization header at all — a valid signature alone must be enough.
    const res = await postSigned("zomato", payloadFor());
    expect(res.status).toBe(201);
  });
});

describe("order ingestion", () => {
  it("creates a delivery order from a signed payload", async () => {
    await enableProvider();
    const product = await makeProduct({ name: "Apple Pie", basePrice: 250 });
    await product.updateOne({ "externalIds.zomato": "Z-APPLE-PIE" });

    const res = await postSigned("zomato", payloadFor());

    expect(res.status).toBe(201);
    expect(res.body.order.channel).toBe("aggregator");
    expect(res.body.order.orderType).toBe("delivery");
    expect(res.body.order.aggregator.provider).toBe("zomato");
    expect(res.body.order.aggregator.externalOrderId).toBe("ZOM-1001");
    expect(res.body.order.aggregator.commissionPercent).toBe(18);
    expect(res.body.order.aggregator.commissionAmount).toBe(90); // 18% of 500
    expect(res.body.order.aggregator.payoutAmount).toBe(410);
  });

  it("matches items back to the catalogue by external id", async () => {
    await enableProvider();
    const product = await makeProduct({ name: "Apple Pie", basePrice: 250 });
    await product.updateOne({ "externalIds.zomato": "Z-APPLE-PIE" });

    const res = await postSigned("zomato", payloadFor());

    expect(res.body.order.items[0].product).toBeTruthy();
    expect(res.body.order.items[0].isCustom).toBe(false);
    expect(res.body.order.items[0].name).toBe("Apple Pie");
  });

  it("keeps an unmapped item as a custom line instead of dropping it", async () => {
    await enableProvider();
    const res = await postSigned("zomato", payloadFor());

    expect(res.status).toBe(201);
    expect(res.body.order.items[0].isCustom).toBe(true);
    expect(res.body.order.items[0].name).toBe("Apple Pie");
    expect(res.body.order.subtotal).toBe(500);
  });

  it("ignores a repeated delivery of the same order id", async () => {
    await enableProvider();
    const first = await postSigned("zomato", payloadFor());
    const second = await postSigned("zomato", payloadFor());

    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(second.body.duplicate).toBe(true);
    expect(await Order.countDocuments({ "aggregator.externalOrderId": "ZOM-1001" })).toBe(1);
  });

  it("keeps the same order id from two providers separate", async () => {
    await enableProvider("zomato");
    await enableProvider("swiggy");

    const zomato = await postSigned("zomato", payloadFor());
    const swiggy = await postSigned("swiggy", payloadFor());

    expect(zomato.status).toBe(201);
    expect(swiggy.status).toBe(201);
    expect(await Order.countDocuments({ "aggregator.externalOrderId": "ZOM-1001" })).toBe(2);
  });

  it("rejects a payload with no order id", async () => {
    await enableProvider();
    const res = await postSigned("zomato", payloadFor({ order_id: "" }));
    expect(res.status).toBe(400);
  });

  it("rejects a payload with no items", async () => {
    await enableProvider();
    const res = await postSigned("zomato", payloadFor({ items: [] }));
    expect(res.status).toBe(400);
  });

  it("captures the rider details the counter needs", async () => {
    await enableProvider();
    const res = await postSigned(
      "zomato",
      payloadFor({ rider: { name: "Suresh", phone: "9000011111" } })
    );

    expect(res.body.order.aggregator.riderName).toBe("Suresh");
    expect(res.body.order.aggregator.riderPhone).toBe("9000011111");
  });

  it("normalises Swiggy's field names", async () => {
    await enableProvider("swiggy");
    const res = await postSigned("swiggy", {
      order_id: "SW-77",
      customer: { name: "Meera", mobile: "9811100000" },
      items: [{ itemId: "SW-X", name: "Brownie", qty: 1, unit_price: 180 }],
      order_total: 180,
    });

    expect(res.status).toBe(201);
    expect(res.body.order.customerSnapshot.name).toBe("Meera");
    expect(res.body.order.items[0].quantity).toBe(1);
    expect(res.body.order.subtotal).toBe(180);
  });
});

describe("menu sync", () => {
  it("builds a payload keyed on the provider's item ids", async () => {
    const product = await makeProduct({ name: "Apple Pie", basePrice: 250 });
    await product.updateOne({ "externalIds.zomato": "Z-APPLE-PIE" });

    const payload = buildMenuPayload("zomato", [
      { name: "Apple Pie", basePrice: 250, variants: [], externalIds: { zomato: "Z-APPLE-PIE" }, availability: "active", orderability: "online" },
    ]);

    expect(payload.items[0].item_id).toBe("Z-APPLE-PIE");
    expect(payload.items[0].price).toBe(250);
    expect(payload.items[0].in_stock).toBe(true);
  });

  it("marks a paused product out of stock rather than omitting it", async () => {
    const payload = buildMenuPayload("swiggy", [
      { name: "Sold out cake", basePrice: 900, variants: [], externalIds: { swiggy: "S-1" }, availability: "sold_out", orderability: "online" },
    ]);

    expect(payload.items[0].in_stock).toBe(false);
  });

  it("returns the payload and counts unmapped products when there is no push URL", async () => {
    const owner = await signIn("owner");
    await enableProvider("zomato");

    const mapped = await makeProduct({ name: "Mapped" });
    await mapped.updateOne({ "externalIds.zomato": "Z-1" });
    await makeProduct({ name: "Unmapped" });

    const res = await request(app).get("/api/aggregator/zomato/menu").set({ Authorization: owner.auth });

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.unmapped).toBe(1);
  });

  it("does not attempt a push when the integration is off", async () => {
    const owner = await signIn("owner");
    const res = await request(app)
      .post("/api/aggregator/zomato/menu/sync")
      .set({ Authorization: owner.auth })
      .send({});

    expect(res.status).toBe(403);
  });
});

describe("payout reconciliation", () => {
  const seedOrders = async () => {
    await enableProvider();
    await postSigned("zomato", payloadFor({ order_id: "ZOM-1" }));
    await postSigned("zomato", payloadFor({ order_id: "ZOM-2" }));
  };

  it("matches payout lines to orders and flags commission variance", async () => {
    const owner = await signIn("owner");
    await seedOrders();

    const res = await request(app)
      .post("/api/aggregator/zomato/settlements")
      .set({ Authorization: owner.auth })
      .send({
        lines: [
          // Correct: 18% of 500 = 90 commission, 410 payout.
          { externalOrderId: "ZOM-1", grossAmount: 500, commission: 90, netPayout: 410 },
          // Overcharged: commission 120 instead of 90.
          { externalOrderId: "ZOM-2", grossAmount: 500, commission: 120, netPayout: 380 },
        ],
      });

    expect(res.status).toBe(201);
    expect(res.body.settlement.lines[0].status).toBe("matched");
    expect(res.body.settlement.lines[0].commissionVariance).toBe(0);
    expect(res.body.settlement.lines[1].commissionVariance).toBe(30);
    expect(res.body.settlement.totals.commissionVariance).toBe(30);
    expect(res.body.settlement.totals.unmatched).toBe(0);
  });

  it("flags a payout line with no matching order", async () => {
    const owner = await signIn("owner");
    await seedOrders();

    const res = await request(app)
      .post("/api/aggregator/zomato/settlements")
      .set({ Authorization: owner.auth })
      .send({ lines: [{ externalOrderId: "ZOM-GHOST", grossAmount: 300, commission: 54, netPayout: 246 }] });

    expect(res.status).toBe(201);
    expect(res.body.settlement.lines[0].status).toBe("unmatched");
    expect(res.body.settlement.totals.unmatched).toBe(1);
  });

  it("reports orders that never appeared on the payout sheet", async () => {
    const owner = await signIn("owner");
    await seedOrders();

    const res = await request(app)
      .post("/api/aggregator/zomato/settlements")
      .set({ Authorization: owner.auth })
      .send({ lines: [{ externalOrderId: "ZOM-1", grossAmount: 500, commission: 90, netPayout: 410 }] });

    expect(res.status).toBe(201);
    // ZOM-2 was recorded but the payout sheet never mentioned it.
    expect(res.body.settlement.totals.missingFromPayout).toBe(1);
    expect(res.body.missingFromPayout[0].externalOrderId).toBe("ZOM-2");
  });
});

describe("back-office access", () => {
  it("keeps aggregator management away from staff", async () => {
    const staff = await signIn("staff");
    const res = await request(app).get("/api/aggregator/orders").set({ Authorization: staff.auth });
    expect(res.status).toBe(403);
  });

  it("lists aggregator orders with a commission summary", async () => {
    const owner = await signIn("owner");
    await enableProvider();
    await postSigned("zomato", payloadFor());

    const res = await request(app).get("/api/aggregator/orders").set({ Authorization: owner.auth });

    expect(res.status).toBe(200);
    expect(res.body.orders).toHaveLength(1);
    expect(res.body.summary.commission).toBe(90);
  });
});

describe("commission is charged on food, not on tax", () => {
  it("excludes GST from the commission base", async () => {
    // Regression: commission was computed on grandTotal, so every order paid the
    // platform 18% of the tax as well — money that was never ours.
    await seedSettings({ tax: { enabled: true, rate: 5, label: "GST", inclusive: false } });
    await enableProvider("zomato", { commissionPercent: 18 });

    const res = await postSigned("zomato", payloadFor());

    expect(res.status).toBe(201);
    const order = res.body.order;
    expect(order.subtotal).toBe(500);
    expect(order.taxTotal).toBe(25); // 5% of 500
    expect(order.grandTotal).toBe(525);

    // 18% of 500, not of 525.
    expect(order.aggregator.commissionAmount).toBe(90);
    expect(order.aggregator.payoutAmount).toBe(435); // 525 - 90
  });
});

describe("credential verification", () => {
  const verify = (token, provider = "zomato") =>
    request(app).post(`/api/aggregator/${provider}/verify`).set({ Authorization: token }).send({});

  it("reports not ready when nothing is configured", async () => {
    const owner = await signIn("owner");
    const res = await verify(owner.auth);

    expect(res.status).toBe(200);
    expect(res.body.ready).toBe(false);
    const failed = res.body.checks.filter((check) => check.blocking && !check.ok).map((check) => check.id);
    expect(failed).toContain("enabled");
    expect(failed).toContain("secret");
  });

  it("refuses a secret that is too short to be meaningful", async () => {
    const owner = await signIn("owner");
    await enableProvider("zomato", { secret: "abc" });

    const res = await verify(owner.auth);
    const secretCheck = res.body.checks.find((check) => check.id === "secret");

    expect(secretCheck.ok).toBe(false);
    expect(res.body.ready).toBe(false);
  });

  it("reports ready when the blocking checks pass", async () => {
    const owner = await signIn("owner");
    await enableProvider("zomato");
    const product = await makeProduct();
    await product.updateOne({ "externalIds.zomato": "Z-1" });

    const res = await verify(owner.auth);

    expect(res.body.ready).toBe(true);
    // The URL now carries the business slug, because a webhook has no login to
    // tell us which shop it belongs to.
    expect(res.body.webhookUrl).toMatch(/^\/api\/aggregator\/zomato\/webhook\?tenant=/);
    expect(res.body.checks.find((check) => check.id === "mappings").ok).toBe(true);
  });

  it("does not let an unmapped catalogue block readiness", async () => {
    const owner = await signIn("owner");
    await enableProvider("zomato");

    const res = await verify(owner.auth);
    const mappings = res.body.checks.find((check) => check.id === "mappings");

    expect(res.body.ready).toBe(true); // blocking checks pass
    expect(mappings.ok).toBe(false);
    expect(mappings.blocking).toBe(false);
  });

  it("says plainly that merchant logins are not API credentials", async () => {
    const owner = await signIn("owner");
    await enableProvider("zomato");

    const res = await verify(owner.auth);
    expect(res.body.note).toMatch(/onboarded|configured to call/i);
  });

  it("is not available to staff", async () => {
    const staff = await signIn("staff");
    const res = await verify(staff.auth);
    expect(res.status).toBe(403);
  });
});
