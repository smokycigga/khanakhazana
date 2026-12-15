// End-to-end walkthrough of the whole product, over real HTTP against a real
// database. Not a unit test: this boots the actual Express app, listens on a
// port, and drives it the way a shopkeeper would — log in, set up a menu, open
// a table, send a ticket, split the bill, settle, check the incentive.
//
// Run from the server directory:  node scripts/e2e-full.mjs
//
// Exits non-zero if any step fails, so it can gate a deploy.

import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import { MongoMemoryReplSet } from "mongodb-memory-server";

process.env.JWT_SECRET = "e2e-only-secret";
process.env.MONGO_URI = "mongodb://127.0.0.1:1/e2e-placeholder";

const results = [];
let failures = 0;

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const dim = (s) => `\x1b[90m${s}\x1b[0m`;
const bold = (s) => `\x1b[1m${s}\x1b[0m`;

const section = (title) => console.log(`\n${bold(title)}`);

const assert = (condition, message) => {
  if (!condition) throw new Error(message);
};

const step = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, ok: true });
    console.log(`  ${green("PASS")}  ${name}${detail ? dim(` — ${detail}`) : ""}`);
    return true;
  } catch (err) {
    failures += 1;
    results.push({ name, ok: false, message: err.message });
    console.log(`  ${red("FAIL")}  ${name} ${red(`— ${err.message}`)}`);
    return false;
  }
};

const replSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: "wiredTiger" },
});
const uri = replSet.getUri("e2e");
process.env.MONGO_URI = uri;
await mongoose.connect(uri);

const { default: app } = await import("../app.js");
const { default: User } = await import("../models/User.js");
const { default: Setting } = await import("../models/Setting.js");
const { signPayload } = await import("../controllers/aggregatorController.js");

// Indexes must exist before the idempotency checks mean anything.
await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

const server = app.listen(0);
await new Promise((resolve) => server.once("listening", resolve));
const BASE = `http://127.0.0.1:${server.address().port}`;

const call = async (method, path, { token, body, raw, headers = {} } = {}) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(body === undefined && !raw ? {} : { "Content-Type": "application/json" }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw ?? (body === undefined ? undefined : JSON.stringify(body)),
  });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* CSV and plain text responses land here */
  }
  return { status: response.status, json, text };
};

const created = {};

// ---------------------------------------------------------------------------
section("0. Boot");
// ---------------------------------------------------------------------------
await step("health endpoint answers", async () => {
  const res = await call("GET", "/api/health");
  assert(res.status === 200, `status ${res.status}`);
  return res.json?.app;
});

// ---------------------------------------------------------------------------
section("1. First-run setup (owner account, store settings)");
// ---------------------------------------------------------------------------
await step("a business signs up (tenant + first outlet + owner)", async () => {
  const res = await call("POST", "/api/auth/register", {
    body: {
      businessName: "Sweet Crumbs",
      slug: "sweet-crumbs",
      name: "Owner One",
      email: "owner@e2e.test",
      password: "Owner@12345",
    },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.token = res.json.token;
  created.outlet1 = res.json.outlet._id;
  created.tenantSlug = res.json.tenant.slug;
  return `${res.json.tenant.slug} · outlet ${res.json.outlet.name}`;
});

await step("the owner can log back in", async () => {
  const res = await call("POST", "/api/auth/login", {
    body: { email: "owner@e2e.test", password: "Owner@12345" },
  });
  assert(res.status === 200, `login ${res.status}`);
  assert(res.json.user.role === "owner", "not an owner");
  return res.json.user.email;
});

await step("signup rejects a taken business URL", async () => {
  const res = await call("POST", "/api/auth/register", {
    body: {
      businessName: "Copycat",
      slug: "sweet-crumbs",
      name: "Someone",
      email: "someone@e2e.test",
      password: "Owner@12345",
    },
  });
  assert(res.status === 409, `expected 409, got ${res.status}`);
  return "409";
});

await step("wrong password is refused", async () => {
  const res = await call("POST", "/api/auth/login", {
    body: { email: "owner@e2e.test", password: "wrong" },
  });
  assert(res.status === 401, `expected 401, got ${res.status}`);
  return "401";
});

await step("store settings load and save (tax 5%)", async () => {
  const before = await call("GET", "/api/settings", { token: created.token });
  assert(before.status === 200, `get ${before.status}`);
  const res = await call("PUT", "/api/settings", {
    token: created.token,
    body: { tax: { enabled: true, rate: 5, label: "GST", inclusive: false } },
  });
  assert(res.status === 200, `put ${res.status}`);
  assert(res.json.settings.tax.rate === 5, "tax rate not saved");
  return "GST 5% exclusive";
});

// ---------------------------------------------------------------------------
section("2. Menu setup (category, product, station)");
// ---------------------------------------------------------------------------
await step("category is created", async () => {
  const res = await call("POST", "/api/categories", {
    token: created.token,
    body: { name: "Cakes" },
  });
  assert(res.status === 201, `status ${res.status}`);
  created.categoryId = res.json.category._id;
  return "Cakes";
});

await step("product is created and published", async () => {
  const res = await call("POST", "/api/products", {
    token: created.token,
    body: {
      name: "Chocolate Truffle",
      category: created.categoryId,
      description: "Rich dark chocolate cake",
      basePrice: 800,
      status: "published",
      station: "Bakery",
    },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.productId = res.json.product._id;
  return "₹800, station Bakery";
});

// ---------------------------------------------------------------------------
section("3. Inventory (ingredient, opening stock, recipe)");
// ---------------------------------------------------------------------------
await step("ingredient is added with opening stock", async () => {
  const res = await call("POST", "/api/inventory/ingredients", {
    token: created.token,
    body: { name: "Dark chocolate", unit: "g", costPerUnit: 0.6, reorderLevel: 1000, currentStock: 5000 },
  });
  assert(res.status === 201, `status ${res.status}`);
  created.ingredientId = res.json.ingredient._id;
  return "5000 g on hand";
});

await step("recipe is attached to the product", async () => {
  const res = await call("PUT", `/api/inventory/recipes/${created.productId}`, {
    token: created.token,
    body: { variantName: "", lines: [{ ingredient: created.ingredientId, qty: 200 }] },
  });
  assert(res.status === 200, `status ${res.status}`);
  return "200 g chocolate per cake";
});

// ---------------------------------------------------------------------------
section("4. Floor setup (tables, captain)");
// ---------------------------------------------------------------------------
await step("two tables are created", async () => {
  const one = await call("POST", "/api/pos/tables", { token: created.token, body: { name: "T1", seats: 2 } });
  const two = await call("POST", "/api/pos/tables", { token: created.token, body: { name: "T2", seats: 2 } });
  assert(one.status === 201 && two.status === 201, "table create failed");
  created.table1 = one.json.table._id;
  created.table2 = two.json.table._id;
  return "T1, T2";
});

await step("captain is created with a 5% + ₹20 incentive", async () => {
  const res = await call("POST", "/api/captains", {
    token: created.token,
    body: { name: "Ramesh", code: "C1", incentivePercent: 5, incentiveFlat: 20 },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.captainId = res.json.captain._id;
  return "5% + ₹20";
});

// ---------------------------------------------------------------------------
section("5. Counter billing (dine-in, two tables joined, captain assigned)");
// ---------------------------------------------------------------------------
await step("dine-in bill opens across two joined tables", async () => {
  const res = await call("POST", "/api/pos/orders", {
    token: created.token,
    body: {
      orderType: "dine_in",
      tableIds: [created.table1, created.table2],
      guests: 4,
      captainId: created.captainId,
      items: [{ productId: created.productId, quantity: 2 }],
    },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.orderId = res.json.order._id;
  created.orderNumber = res.json.order.orderNumber;
  assert(res.json.order.subtotal === 1600, `subtotal ${res.json.order.subtotal}, expected 1600`);
  return `${res.json.order.orderNumber} · ₹${res.json.order.grandTotal}`;
});

await step("both tables are marked occupied", async () => {
  const res = await call("GET", "/api/pos/tables", { token: created.token });
  const t1 = res.json.tables.find((table) => table._id === created.table1);
  const t2 = res.json.tables.find((table) => table._id === created.table2);
  assert(t1.status === "occupied" && t2.status === "occupied", `statuses ${t1.status}/${t2.status}`);
  return "T1 + T2 occupied";
});

await step("kitchen ticket is generated for the Bakery station", async () => {
  const res = await call("GET", "/api/pos/kots", { token: created.token });
  const kot = res.json.kots.find((ticket) => ticket.orderNumber === created.orderNumber);
  assert(kot, "no ticket for this order");
  assert(kot.station === "Bakery", `station ${kot.station}`);
  assert(kot.tableLabel === "T1, T2", `table label "${kot.tableLabel}"`);
  created.kotId = kot._id;
  return `${kot.station} · ${kot.tableLabel}`;
});

await step("ticket can be bumped through the kitchen", async () => {
  const res = await call("PUT", `/api/pos/kots/${created.kotId}/status`, {
    token: created.token,
    body: { status: "ready" },
  });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.kot.status === "ready", "status not updated");
  return "pending -> ready";
});

// ---------------------------------------------------------------------------
section("6. Split billing");
// ---------------------------------------------------------------------------
await step("bill splits equally into two receipts", async () => {
  const res = await call("POST", `/api/pos/orders/${created.orderId}/split-bill`, {
    token: created.token,
    body: { mode: "equal", guests: 2 },
  });
  assert(res.status === 200, `status ${res.status}: ${res.json?.message || ""}`);
  const splits = res.json.splits;
  assert(splits.length === 2, `${splits.length} splits`);
  assert(splits[0].receiptNo.endsWith("-S01"), `receipt ${splits[0].receiptNo}`);
  return `${splits.map((s) => `₹${s.amount}`).join(" + ")}`;
});

await step("splits sum exactly to the bill", async () => {
  const res = await call("GET", `/api/orders/${created.orderId}`, { token: created.token });
  const order = res.json.order;
  assert(order.amountPaid === order.grandTotal, `paid ${order.amountPaid} vs total ${order.grandTotal}`);
  return `paid ₹${order.amountPaid}`;
});

// ---------------------------------------------------------------------------
section("7. Settle, captain incentive, stock deduction");
// ---------------------------------------------------------------------------
await step("bill settles and completes", async () => {
  const res = await call("POST", `/api/pos/orders/${created.orderId}/settle`, {
    token: created.token,
    body: { payments: [] },
  });
  assert(res.status === 200, `status ${res.status}: ${res.json?.message || ""}`);
  assert(res.json.order.status === "completed", `status ${res.json.order.status}`);
  created.grandTotal = res.json.order.grandTotal;
  return "completed";
});

await step("tables are released back to free", async () => {
  const res = await call("GET", "/api/pos/tables", { token: created.token });
  const t1 = res.json.tables.find((table) => table._id === created.table1);
  assert(t1.status === "free", `T1 is ${t1.status}`);
  return "T1 + T2 free";
});

await step("captain incentive accrues on net sales", async () => {
  const res = await call("GET", "/api/captains", { token: created.token });
  const captain = res.json.captains.find((entry) => entry._id === created.captainId);
  // 5% of 1600 = 80, plus 20 flat = 100.
  assert(captain.incentives.accrued === 100, `accrued ${captain.incentives.accrued}, expected 100`);
  return `₹${captain.incentives.accrued} accrued`;
});

await step("incentive settles and moves to paid", async () => {
  const res = await call("POST", "/api/captains/incentives/settle", {
    token: created.token,
    body: { captainId: created.captainId },
  });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.amount === 100, `settled ${res.json.amount}`);
  return `₹${res.json.amount} paid`;
});

await step("stock is deducted by the recipe", async () => {
  const res = await call("GET", "/api/inventory/ingredients", { token: created.token });
  const ingredient = res.json.ingredients.find((item) => item._id === created.ingredientId);
  // 5000 - (200 g x 2 cakes) = 4600
  assert(ingredient.currentStock === 4600, `stock ${ingredient.currentStock}, expected 4600`);
  return `${ingredient.currentStock} g left`;
});

await step("stock ledger explains the movement", async () => {
  const res = await call("GET", `/api/inventory/ledger?ingredient=${created.ingredientId}`, {
    token: created.token,
  });
  const reasons = res.json.entries.map((entry) => entry.reason);
  assert(reasons.includes("opening"), "no opening entry");
  assert(reasons.includes("consumption"), "no consumption entry");
  return reasons.join(", ");
});

// ---------------------------------------------------------------------------
section("8. Storefront (public, unauthenticated)");
// ---------------------------------------------------------------------------
await step("menu is publicly readable", async () => {
  const res = await call("GET", "/api/products", { headers: { "x-tenant": created.tenantSlug } });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.products.length >= 1, "no public products");
  return `${res.json.products.length} product(s)`;
});

await step("browse-only product shows on the site but still sells at the counter", async () => {
  const res = await call("POST", "/api/products", {
    token: created.token,
    body: {
      name: "Counter Only Slab",
      category: created.categoryId,
      description: "Visible online, not orderable online",
      basePrice: 500,
      status: "published",
      orderability: "browse_only",
    },
  });
  assert(res.status === 201, `create ${res.status}`);
  created.browseOnlyId = res.json.product._id;

  // browse_only means "show it, don't let them check out with it" — so it is
  // expected to appear in the public catalogue.
  const publicMenu = await call("GET", "/api/products", { headers: { "x-tenant": created.tenantSlug } });
  const onSite = publicMenu.json.products.some((product) => product._id === created.browseOnlyId);
  assert(onSite, "browse-only product should still be visible on the storefront");

  const counter = await call("POST", "/api/pos/orders", {
    token: created.token,
    body: {
      orderType: "takeaway",
      items: [{ productId: created.browseOnlyId, quantity: 1 }],
      payments: [{ amount: 500, method: "cash" }],
    },
  });
  assert(counter.status === 201, `counter sale refused: ${counter.json?.message}`);
  return "visible online, sold at counter";
});

// ---------------------------------------------------------------------------
section("9. Aggregator (Zomato) ingestion");
// ---------------------------------------------------------------------------
await step("integration can be configured with a secret", async () => {
  const res = await call("PUT", "/api/settings", {
    token: created.token,
    body: {
      integrations: {
        zomato: { enabled: true, storeId: "STORE-9", secret: "zomato-e2e-secret", commissionPercent: 18, pushUrl: "" },
      },
    },
  });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.settings.integrations.zomato.enabled === true, "not enabled");
  return "enabled, 18% commission";
});

await step("product is mapped to a Zomato item id", async () => {
  const res = await call("PUT", `/api/products/${created.productId}`, {
    token: created.token,
    body: { externalIds: { zomato: "Z-TRUFFLE" } },
  });
  assert(res.status === 200, `status ${res.status}`);
  return "Z-TRUFFLE";
});

await step("unsigned webhook is rejected", async () => {
  const res = await call("POST", `/api/aggregator/zomato/webhook?tenant=${created.tenantSlug}`, {
    body: { order_id: "Z-1", items: [] },
  });
  assert(res.status === 401, `expected 401, got ${res.status}`);
  return "401";
});

await step("signed webhook creates a delivery order", async () => {
  const payload = {
    order_id: "Z-E2E-1",
    customer: { name: "Anita", phone: "9876500011" },
    delivery_address: { address: "5 Janpath", city: "Bhubaneswar", pincode: "751001" },
    items: [{ item_id: "Z-TRUFFLE", name: "Chocolate Truffle", quantity: 1, price: 800 }],
    total: 800,
    commission_percent: 18,
  };
  const raw = JSON.stringify(payload);
  const res = await call("POST", `/api/aggregator/zomato/webhook?tenant=${created.tenantSlug}`, {
    raw,
    headers: { "x-aggregator-signature": signPayload(raw, "zomato-e2e-secret") },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.aggOrderId = res.json.order._id;
  assert(res.json.order.items[0].isCustom === false, "item not matched to catalogue");
  assert(res.json.order.aggregator.commissionAmount === 144, `commission ${res.json.order.aggregator.commissionAmount}`);
  return `₹800 · commission ₹144`;
});

await step("replaying the same order id does not duplicate it", async () => {
  const payload = {
    order_id: "Z-E2E-1",
    customer: { name: "Anita", phone: "9876500011" },
    items: [{ item_id: "Z-TRUFFLE", name: "Chocolate Truffle", quantity: 1, price: 800 }],
    total: 800,
  };
  const raw = JSON.stringify(payload);
  const res = await call("POST", `/api/aggregator/zomato/webhook?tenant=${created.tenantSlug}`, {
    raw,
    headers: { "x-aggregator-signature": signPayload(raw, "zomato-e2e-secret") },
  });
  assert(res.status === 200, `expected 200 duplicate, got ${res.status}`);
  assert(res.json.duplicate === true, "not flagged duplicate");
  return "duplicate ignored";
});

await step("payout reconciliation flags an overcharge", async () => {
  const res = await call("POST", "/api/aggregator/zomato/settlements", {
    token: created.token,
    body: {
      lines: [{ externalOrderId: "Z-E2E-1", grossAmount: 800, commission: 200, netPayout: 600 }],
    },
  });
  assert(res.status === 201, `status ${res.status}`);
  const line = res.json.settlement.lines[0];
  assert(line.status === "matched", `status ${line.status}`);
  // Charged 200 instead of the expected 144.
  assert(line.commissionVariance === 56, `variance ${line.commissionVariance}, expected 56`);
  return `₹56 overcharged`;
});

// ---------------------------------------------------------------------------
section("10. Reporting, dashboard, audit");
// ---------------------------------------------------------------------------
await step("dashboard responds", async () => {
  const res = await call("GET", "/api/dashboard", { token: created.token });
  assert(res.status === 200, `status ${res.status}`);
  return "ok";
});

await step("sales report exports as CSV", async () => {
  const res = await call("GET", "/api/reports/sales.csv", { token: created.token });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.text.split("\r\n").length > 1, "CSV has no data rows");
  return `${res.text.split("\r\n").length - 1} row(s)`;
});

await step("audit log recorded the counter sale", async () => {
  const res = await call("GET", "/api/audit", { token: created.token });
  assert(res.status === 200, `status ${res.status}`);
  const actions = (res.json.logs || res.json.entries || []).map((entry) => entry.action);
  assert(actions.includes("order.counter"), `no order.counter in ${actions.slice(0, 8).join(", ")}`);
  return `${actions.length} entries`;
});

// ---------------------------------------------------------------------------
section("11. Permissions across roles");
// ---------------------------------------------------------------------------
const makeUser = async (email, role) => {
  // Created through the API by the owner, so the user inherits the tenant.
  const made = await call("POST", "/api/users", {
    token: created.token,
    body: { name: role, email, password: "Pass@12345", role },
  });
  if (made.status !== 201) throw new Error(`create ${role}: ${made.status} ${made.json?.message || ""}`);
  const res = await call("POST", "/api/auth/login", { body: { email, password: "Pass@12345" } });
  if (res.status !== 200) throw new Error(`login ${role}: ${res.status}`);
  return res.json.token;
};

await step("staff can run the counter but not see captains or inventory", async () => {
  const token = await makeUser("staff@e2e.test", "staff");
  const pos = await call("GET", "/api/pos/tables", { token });
  const captains = await call("GET", "/api/captains", { token });
  const inventory = await call("GET", "/api/inventory/ingredients", { token });
  assert(pos.status === 200, `pos ${pos.status}`);
  assert(captains.status === 403, `captains ${captains.status}`);
  assert(inventory.status === 403, `inventory ${inventory.status}`);
  return "counter yes, captains/inventory no";
});

await step("accounts can see money but not operate the floor", async () => {
  const token = await makeUser("accounts@e2e.test", "accounts");
  const invoices = await call("GET", "/api/invoices", { token });
  const pos = await call("GET", "/api/pos/tables", { token });
  assert(invoices.status === 200, `invoices ${invoices.status}`);
  assert(pos.status === 403, `pos ${pos.status}`);
  return "invoices yes, floor no";
});

// ---------------------------------------------------------------------------
section("12. MULTI-TENANCY (second business must see nothing of the first)");
// ---------------------------------------------------------------------------
await step("a second business signs up independently", async () => {
  const res = await call("POST", "/api/auth/register", {
    body: {
      businessName: "Rival Bakery",
      slug: "rival-bakery",
      name: "Owner Two",
      email: "owner2@e2e.test",
      password: "Owner@12345",
    },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.tenant2Token = res.json.token;
  created.outlet2 = res.json.outlet._id;
  return `${res.json.tenant.slug} · outlet ${res.json.outlet.name}`;
});

await step("second business sees an empty catalogue", async () => {
  const res = await call("GET", "/api/products/admin", { token: created.tenant2Token });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.products.length === 0, `LEAK: sees ${res.json.products.length} product(s) of the first business`);
  return "0 products";
});

await step("second business sees no orders", async () => {
  const res = await call("GET", "/api/orders", { token: created.tenant2Token });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.orders.length === 0, `LEAK: sees ${res.json.orders.length} order(s)`);
  return "0 orders";
});

await step("second business gets its own settings, not the first's tax rate", async () => {
  const res = await call("GET", "/api/settings", { token: created.tenant2Token });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.settings.tax.rate !== 5, "LEAK: inherited the first business's tax setting");
  return `tax ${res.json.settings.tax.rate}%`;
});

await step("second business sees no tables, customers or ingredients", async () => {
  const [tables, customers, ingredients] = await Promise.all([
    call("GET", "/api/pos/tables", { token: created.tenant2Token }),
    call("GET", "/api/customers", { token: created.tenant2Token }),
    call("GET", "/api/inventory/ingredients", { token: created.tenant2Token }),
  ]);
  assert(tables.json.tables.length === 0, `LEAK: ${tables.json.tables.length} table(s)`);
  assert(customers.json.customers.length === 0, `LEAK: ${customers.json.customers.length} customer(s)`);
  assert(ingredients.json.ingredients.length === 0, `LEAK: ${ingredients.json.ingredients.length} ingredient(s)`);
  return "all empty";
});

await step("order numbering restarts per business", async () => {
  const res = await call("POST", "/api/pos/orders", {
    token: created.tenant2Token,
    body: {
      orderType: "takeaway",
      items: [{ name: "Their own item", unitPrice: 100, quantity: 1 }],
      payments: [{ amount: 100, method: "cash" }],
    },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  // First order of the second business is 0001, not 0003.
  assert(res.json.order.orderNumber.endsWith("0001"), `got ${res.json.order.orderNumber}`);
  return res.json.order.orderNumber;
});

await step("the first business cannot see the second's order either", async () => {
  const res = await call("GET", "/api/orders", { token: created.token });
  assert(res.status === 200, `status ${res.status}`);
  const leaked = res.json.orders.some((order) => order.customerSnapshot?.name === "Walk-in" && order.grandTotal === 100);
  assert(!leaked, "LEAK: first business sees the second business's order");
  return "isolated";
});

await step("a public storefront request needs a tenant context", async () => {
  // No token, no x-tenant, no subdomain: the catalogue must not silently
  // return every business's products.
  const res = await call("GET", "/api/products");
  const count = res.json?.products?.length ?? 0;
  assert(count === 0, `LEAK: anonymous request returned ${count} product(s)`);
  return "0 products without a tenant";
});

await step("the storefront resolves a business from the x-tenant header", async () => {
  const res = await call("GET", "/api/products", { headers: { "x-tenant": created.tenantSlug } });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.products.length >= 1, "first business's catalogue is not reachable by slug");
  return `${res.json.products.length} product(s) for ${created.tenantSlug}`;
});

// ---------------------------------------------------------------------------
section("13. Multiple restaurants under one business");
// ---------------------------------------------------------------------------
await step("the owner adds a second outlet", async () => {
  const res = await call("POST", "/api/outlets", {
    token: created.token,
    body: { name: "Sweet Crumbs — Patia", code: "PAT", address: { city: "Bhubaneswar" } },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  created.outlet2OfTenant1 = res.json.outlet._id;
  return res.json.outlet.name;
});

await step("both outlets are listed for the owner", async () => {
  const res = await call("GET", "/api/outlets", { token: created.token });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.outlets.length === 2, `${res.json.outlets.length} outlets`);
  return `${res.json.outlets.length} outlets`;
});

await step("tables are scoped per outlet, so each branch can have a T1", async () => {
  // The first outlet already has T1. Creating T1 in the second must succeed.
  const res = await call("POST", "/api/pos/tables", {
    token: created.token,
    headers: { "x-outlet": created.outlet2OfTenant1 },
    body: { name: "T1", seats: 4 },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  return "second branch has its own T1";
});

await step("a bill at the second outlet lands on that outlet", async () => {
  const res = await call("POST", "/api/pos/orders", {
    token: created.token,
    headers: { "x-outlet": created.outlet2OfTenant1 },
    body: {
      orderType: "takeaway",
      items: [{ productId: created.productId, quantity: 1 }],
      payments: [{ amount: 800, method: "cash" }],
    },
  });
  assert(res.status === 201, `status ${res.status}: ${res.json?.message || ""}`);
  assert(String(res.json.order.outlet) === String(created.outlet2OfTenant1), "order not stamped with the outlet");
  return "stamped to Patia";
});

await step("consolidated report rolls both outlets up", async () => {
  const res = await call("GET", "/api/outlets/consolidated", { token: created.token });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.byOutlet.length >= 2, `only ${res.json.byOutlet.length} outlet(s) in the report`);
  assert(res.json.totals.sales > 0, "no sales rolled up");
  return `${res.json.byOutlet.length} outlets · ₹${res.json.totals.sales}`;
});

await step("the catalogue is shared, so the second outlet sells the same items", async () => {
  const res = await call("GET", "/api/pos/menu", {
    token: created.token,
    headers: { "x-outlet": created.outlet2OfTenant1 },
  });
  assert(res.status === 200, `status ${res.status}`);
  assert(res.json.products.length >= 1, "second outlet has no menu");
  return `${res.json.products.length} item(s) available at both`;
});

await step("an item can be restricted to one outlet", async () => {
  const assign = await call("POST", `/api/outlets/${created.outlet1}/products`, {
    token: created.token,
    body: { productIds: [created.productId] },
  });
  assert(assign.status === 200, `assign ${assign.status}`);

  const patia = await call("GET", "/api/pos/menu", {
    token: created.token,
    headers: { "x-outlet": created.outlet2OfTenant1 },
  });
  const stillThere = patia.json.products.some((product) => product._id === created.productId);
  assert(!stillThere, "restricted item still shows at the other outlet");
  return "hidden at Patia, sold at the main branch";
});

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------
console.log(`\n${bold("─".repeat(64))}`);
const passed = results.filter((row) => row.ok).length;
console.log(`${bold("Result:")} ${passed}/${results.length} steps passed`);

if (failures > 0) {
  console.log(`\n${red(`${failures} FAILING STEP(S):`)}`);
  for (const row of results.filter((entry) => !entry.ok)) {
    console.log(`  ${red("×")} ${row.name}\n    ${dim(row.message)}`);
  }
}

await mongoose.disconnect();
await replSet.stop();
server.close();

process.exit(failures > 0 ? 1 : 0);
