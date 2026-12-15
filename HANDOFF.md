# Handoff — Restaurant POS (`demo/`)

Written 2026-12-15. For whoever (human or model) picks this up next.

---

## 1. What this is

A multi-tenant, multi-outlet restaurant POS + storefront for Indian bakeries/restaurants.
Built inside `demo/`, which is a fork of an earlier single-shop cake-ordering site.

- **Server**: Express + Mongoose + Zod, ESM, `server/`
- **Client**: React + Vite + Tailwind, `client/`
- **DB**: MongoDB (replica set — transactions are used in inventory/stock paths)

Two apps share one codebase: a **public storefront** (`/`, `/track`, `/qr/:token`) and an
**admin back office** (`/admin/*`).

---

## 2. Run it

```bash
cd demo
npm run dev                 # server on :5000 (nodemon)
cd client && npm run dev    # client on :5173
```

Tests and the end-to-end walkthrough:

```bash
cd demo
npm test                                        # vitest — 609 tests / 37 files
cd server && node scripts/e2e-full.mjs          # 53 steps, real HTTP + memory Mongo
```

If the memory Mongo fails to start (`Instance failed to start within 10000ms`), retry with a
longer timeout — it is a slow-start, not a real failure:

```bash
cd demo/server && MONGOMS_STARTUP_TIMEOUT=60000 node scripts/e2e-full.mjs
```

**The E2E script is the best single artifact to read first.** It walks the whole product as a
user: signup → menu → recipe → tables → bill → split → settle → incentive → stock → storefront →
aggregator → reports → permissions → multi-tenancy → multi-outlet. If you change anything
cross-cutting, run it.

---

## 3. Tenancy — read this before touching a query

The system is **multi-tenant (business) and multi-outlet (branch)**. This is enforced
implicitly, not by passing `tenantId` around.

`server/models/base.js`:
- `AsyncLocalStorage` carries `{ tenantId, outletId, userId }` per request.
- A **global mongoose plugin** adds `tenant` to every schema and:
  - constrains `find*`, `count*`, `update*`, `delete*`, `distinct`, `exists` filters,
  - prepends `$match` to **aggregate** pipelines,
  - stamps `tenant` on `save` / `insertMany`,
  - stamps `outlet` too, **but only on schemas that declare an `outlet` field**.
- **Every model file imports `./base.js` on line 1.** If you add a model, do the same or it will
  be invisible to the plugin.
- Opt out with schema option `tenantless: true` (only `Tenant` uses it).

`server/middleware/tenantContext.js` resolves the tenant, in order:
1. JWT claim `tenant` (cannot be spoofed by a header once logged in)
2. `x-tenant` header or `?tenant=` query
3. subdomain (`shop.example.com`)
Then `app.use(resolveTenant)` runs before all routes.

### Three rules that were bugs and must not regress

1. **Login is unscoped.** `authController.login` / `register` and `userController.createUser`
   call `.setOptions({ skipTenant: true })` on the `User` lookup. Logging in is *how you discover
   the tenant*; a scoped lookup can never match.
2. **Sentinel `NO_TENANT`** (`000000000000000000000000`). If a request resolves no tenant *and
   the platform has at least one tenant*, the context is set to this id so reads return empty
   instead of leaking across businesses. `requireTenant` rejects writes only when
   `req.tenantUnresolved` (so a fresh install / the test suite, which has no tenants, still works).
3. **Only positive tenant-existence is cached.** Caching "no tenants yet" pinned the platform
   into single-tenant mode for 60s right after the first signup.

`x-outlet` header overrides the token's default outlet (chain manager switching branches).
`User.canSeeOutlet()` restricts staff to assigned outlets.

### Per-tenant things that used to be global

| Thing | Now |
|---|---|
| `Setting.getSettings()` | one doc per tenant; unique index `{tenant, key}` |
| `Counter` sequences | `{tenant, key}` unique → every business starts at `CS-2026-0001` |
| `Order.orderNumber` / `Invoice.invoiceNumber` | unique per tenant, not globally |
| `Table.name` | unique per `{tenant, outlet, name}` — every branch has a `T1` |
| Aggregator webhook | requires `?tenant=<slug>`; `verify` returns the full URL |

---

## 4. Money rules (pinned by tests — do not "simplify")

- **Tax** lives in `utils/pricing.js` (`computeTotals`, `round2`, `lineTotal`). `round2` everywhere;
  never raw floats.
- **Split billing** records splits as **payments on the one order**, never child orders, so
  revenue is counted once. `remaining = grandTotal − amountPaid` (do *not* also subtract
  `billSplits` — that was a real double-subtraction bug).
- **Captain incentive** = net sales (`subtotal − discount`, **tax excluded**) × percent + flat.
  Accrued once on settle, guarded by `order.captainIncentiveAccrued` **and** a unique index on
  `(captain, order)`.
- **Aggregator commission** is on `subtotal − discount`, **not** `grandTotal`. Charging it on
  grandTotal meant paying commission on GST.
- **GST split** (`utils/gst.js`): intra-state → CGST + SGST (half-paise to SGST so components
  always reconcile); inter-state → IGST. `splitGst` is pure and tested.
- **Wallet / stock ledgers** are append-only and signed; the cached balance/stock is derived.

---

## 5. What exists

**Back office (`client/src/pages/admin/`)**: Dashboard, Orders, Pos (counter billing), Floor,
Kitchen (KOT board), Outlets (+ consolidated report), Captains (+ incentives), Coupons, Wallet,
Payroll, Operations (Day close / Feedback / Reservations tabs), Aggregator (Zomato & Swiggy),
Inventory, MenuManager, Customers/CRM, Invoices, Expenses, Reports, Tasks, Users, AuditLog,
B2BCatalogue, Campaigns, Settings.

**Public**: storefront (`/`), order tracking (`/track`), **QR ordering** (`/qr/:token`).

**Server modules (33 controllers, 186 mounted routes):** auth, pos (tables/orders/kots/menu),
captain, aggregator (webhook + menu + settlement reconciliation), outlet, gst, promo
(coupons + wallet), dayClose, feedback, reservation, print (ESC/POS), qr, payroll, notification
(SMS/WhatsApp), inventory, order, invoice, payment, report, settings, users, plus the original
storefront modules.

### Feature status

| Area | State |
|---|---|
| Multi-tenant + multi-outlet | done, E2E-verified |
| Counter billing, split bill, KOT, table join/transfer | done |
| Captains + incentives | done |
| GST (GSTIN/HSN/CGST-SGST/GSTR-1 CSV) | done |
| Coupons, prepaid wallet | done (API + screens) |
| Day-end close, feedback/NPS, reservations | done (API + Operations screen) |
| QR ordering, kiosk | done |
| Thermal printing (ESC/POS + bridge) | done, **no physical printer tested** |
| Payroll | done |
| Offline mode | **new counter bills only** — queued with `clientRef` idempotency |
| SMS / WhatsApp | layer built, **never sent a real message** (needs provider creds) |
| Dyno / Swiggy / Zomato | adapter + webhook layer built, **never called a live API** |

---

## 6. Gotchas that cost time (read before debugging)

1. **Mongo rejects `$ne` inside `partialFilterExpression`.**
   `{ field: { $type: "string", $ne: "" } }` throws at index build. Use `{ $type: "string" }` only,
   and leave the field **`undefined`** (not `""`) when unset. Hit this on `Order.aggregator.externalOrderId`
   and again on `Order.clientRef`.
2. **`route-authorization.test.js` will fail the moment you add a route.** You must update:
   - `MOUNTED_ROUTE_COUNT` (currently **186**)
   - `PUBLIC_ROUTES` if the route is unguarded
   - `EVERY_ROLE_ROUTES` if **no role is excluded** by its permission — **keep this list
     alphabetical**, it is compared against a sorted actual list.
3. **Permissions live in two files** and a parity test enforces they match:
   `server/middleware/permissions.js` and `client/src/lib/permissions.js`.
4. **ESLint rule `react-hooks/set-state-in-effect`**: a loader called directly in `useEffect`
   must not be `async/await` or synchronously `setState`. Use `.then()` chains (the existing
   pattern) and `// eslint-disable-next-line react-hooks/exhaustive-deps` on the effect.
5. **`sendCSV` columns use `get`, not `value`.** Passing `value` produces a correct header with
   silently blank cells — worse than an error. Bit me in `gstController`.
6. `customerSnapshot.phone` is **optional** (counter walk-ins have no phone). Website orders
   still require it at the Zod layer.
7. `fulfilment.type` enum is `pickup | delivery | dine_in`.
8. `priceCatalogItem(item, product, { allowBrowseOnly })` — counter sales may sell a
   `browse_only` product; the storefront may not.
9. `Table.qrToken` is generated in `posController.createTable`; the QR page resolves it with
   `skipTenant` first, then runs the rest inside that tenant's context.
10. Offline queue: a **4xx drops** the queued entry (bad payload must not jam the queue); network
    errors and 5xx keep it queued. `clientRef` is generated client-side with `crypto.randomUUID()`.

---

## 7. Configuration (`.env.example` is the source of truth)

All third-party config is read in `server/config/integrations.js` and every integration reports a
`configured` boolean so callers **degrade instead of throwing**.

- `DYNO_BASE_URL / DYNO_API_KEY / DYNO_STORE_ID / DYNO_WEBHOOK_SECRET` — Dyno APIs
  (https://www.dynoapis.com), the middleware that holds Swiggy/Zomato certifications. **Docs are
  behind a partner login**, so the exact contract is unverified — confirm from the dashboard.
- `ZOMATO_*`, `SWIGGY_*` — only if onboarded directly.
- `SMS_PROVIDER=msg91|twilio|generic|log`, `WA_PROVIDER=meta|generic|log` — default `log`
  (records, sends nothing) so a fresh install can never text a customer.
- `PRINTER_BRIDGE_URL / _TOKEN / _WIDTH_MM / RECEIPT_FOOTER` — local bridge for thermal printers.
- `OFFLINE_QUEUE_TTL_HOURS`.

---

## 8. Conventions when adding a feature

1. Model → `import "./base.js";` first line, add `outlet` field if it is operational.
2. Controller → export `[protect, requirePerm("..."), validate(zodSchema), handler]`.
3. Permission → add to **both** matrices.
4. Route → mount in `app.js`, then update the three lists in `route-authorization.test.js`.
5. Write tests in `server/tests/*.test.js`; use `useMemoryDatabase()` and the helpers in
   `tests/helpers/` (`signIn(role)`, `makeProduct`, `makeOrder`, `makeInvoice`, …).
6. If it touches money, add the case to `scripts/e2e-full.mjs` too.

---

## 9. Known gaps / suggested next work

- **Offline is partial**: only new counter bills queue. Settling/refunding/editing offline needs
  conflict rules and is deliberately not done.
- **Dyno/SMS/WhatsApp never exercised against a real endpoint** — needs credentials, then verify
  the webhook payload shape against `normalizeAggregatorPayload`.
- **Thermal printing untested on hardware** — ESC/POS bytes are generated and unit-tested; the
  bridge service itself is not in this repo.
- **No live aggregator order has ever been received** — the ingestion path is tested with
  signed fixtures only.
- **Kiosk** is a screen over the counter API, not a locked-down device mode.
- Possible next: offline settle queue, GST UI screens, multi-outlet product pricing, thermal
  bridge implementation, real Dyno contract.

---

## 10. Where the reasoning lives

`C:\Users\Gorakhnath Samal\Downloads\cakestyles\.workbuddy-ai\memory\2026-12-11.md` is the daily
log from the build — it records *why* each non-obvious decision was made (tenancy plugin,
split-billing, commission-on-tax, the `$ne` partial-index trap, the tenant cache bug). Read it
before changing anything that looks arbitrary.
