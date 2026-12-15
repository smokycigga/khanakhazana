import "dotenv/config";

import express from "express";
import cors from "cors";
import mongoose from "mongoose";

import connectDB from "./config/db.js";

import authRoutes from "./routes/authRoutes.js";
import userRoutes from "./routes/userRoutes.js";
import mediaRoutes from "./routes/mediaRoutes.js";
import settingsRoutes from "./routes/settingsRoutes.js";
import categoryRoutes from "./routes/categoryRoutes.js";
import productRoutes from "./routes/productRoutes.js";
import orderRoutes from "./routes/orderRoutes.js";
import enquiryRoutes from "./routes/enquiryRoutes.js";
import customerRoutes from "./routes/customerRoutes.js";
import invoiceRoutes from "./routes/invoiceRoutes.js";
import expenseRoutes from "./routes/expenseRoutes.js";
import dashboardRoutes from "./routes/dashboardRoutes.js";
import reportRoutes from "./routes/reportRoutes.js";
import auditRoutes from "./routes/auditRoutes.js";
import paymentRoutes from "./routes/paymentRoutes.js";
import taskRoutes from "./routes/taskRoutes.js";
import activityRoutes from "./routes/activityRoutes.js";
import crmRoutes from "./routes/crmRoutes.js";
import loyaltyRoutes from "./routes/loyaltyRoutes.js";
import campaignRoutes from "./routes/campaignRoutes.js";
import maintenanceRoutes from "./routes/maintenanceRoutes.js";
import inventoryRoutes from "./routes/inventoryRoutes.js";
import posRoutes from "./routes/posRoutes.js";
import captainRoutes from "./routes/captainRoutes.js";
import aggregatorRoutes from "./routes/aggregatorRoutes.js";
import outletRoutes from "./routes/outletRoutes.js";
import gstRoutes from "./routes/gstRoutes.js";
import promoRoutes from "./routes/promoRoutes.js";
import dayCloseRoutes from "./routes/dayCloseRoutes.js";
import feedbackRoutes from "./routes/feedbackRoutes.js";
import reservationRoutes from "./routes/reservationRoutes.js";
import printRoutes from "./routes/printRoutes.js";
import qrRoutes from "./routes/qrRoutes.js";
import payrollRoutes from "./routes/payrollRoutes.js";
import notificationRoutes from "./routes/notificationRoutes.js";
import { resolveTenant } from "./middleware/tenantContext.js";

const app = express();

// Ensure the Mongo connection is warm on cold serverless invocations.
app.use((req, res, next) => {
  if (mongoose.connection.readyState === 0) {
    return connectDB().then(() => next()).catch(next);
  }
  next();
});

// CORS with an actual allowlist.
//
// `origin: process.env.CLIENT_URL || true` reflected whatever Origin the caller
// sent, together with credentials: true — so any site could call the API from a
// visitor's browser and read the response. Auth is a Bearer token rather than a
// cookie, which is the only reason that was not worse.
//
// The storefront and the API share a host, so the common case needs no CORS at
// all. An explicit CLIENT_URL (comma-separated) still wins, which is what a
// split frontend or a dev server on another port needs.
const allowedOrigins = (process.env.CLIENT_URL || "")
  .split(",")
  .map((value) => value.trim().replace(/\/$/, ""))
  .filter(Boolean);

app.use(
  cors((req, callback) => {
    const origin = req.headers.origin;
    let allow = true;

    if (origin) {
      if (allowedOrigins.length > 0) {
        allow = allowedOrigins.includes(origin);
      } else {
        // No allowlist configured: allow the site's own host only.
        try {
          allow = new URL(origin).host === req.headers.host;
        } catch {
          allow = false;
        }
      }
    }

    callback(null, { origin: allow, credentials: true });
  })
);
// The raw bytes are kept so an aggregator webhook can be verified against the
// exact body that was signed. Re-serialising req.body would change key order
// and whitespace, and the HMAC would never match.
app.use(express.json({
  limit: "3mb",
  verify: (req, res, buf) => {
    req.rawBody = buf;
  },
}));

// Which business is this? Everything downstream — every query the tenancy
// plugin scopes — depends on the answer, so this runs before any route.
app.use(resolveTenant);

app.get("/api/health", (req, res) => {
  res.json({ ok: true, app: "Demo", time: new Date().toISOString() });
});

app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/media", mediaRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/categories", categoryRoutes);
app.use("/api/products", productRoutes);
app.use("/api/orders", orderRoutes);
app.use("/api/enquiries", enquiryRoutes);
app.use("/api/customers", customerRoutes);
app.use("/api/invoices", invoiceRoutes);
app.use("/api/expenses", expenseRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/reports", reportRoutes);
app.use("/api/audit", auditRoutes);
app.use("/api/payment", paymentRoutes);
app.use("/api/tasks", taskRoutes);
app.use("/api/activities", activityRoutes);
app.use("/api/crm", crmRoutes);
app.use("/api/loyalty", loyaltyRoutes);
app.use("/api/campaigns", campaignRoutes);
app.use("/api/maintenance", maintenanceRoutes);
app.use("/api/inventory", inventoryRoutes);
app.use("/api/pos", posRoutes);
app.use("/api/captains", captainRoutes);
app.use("/api/aggregator", aggregatorRoutes);
app.use("/api/outlets", outletRoutes);
app.use("/api/gst", gstRoutes);
app.use("/api/promo", promoRoutes);
app.use("/api/day-close", dayCloseRoutes);
app.use("/api/feedback", feedbackRoutes);
app.use("/api/reservations", reservationRoutes);
app.use("/api/print", printRoutes);
app.use("/api/qr", qrRoutes);
app.use("/api/payroll", payrollRoutes);
app.use("/api/notifications", notificationRoutes);

app.use((req, res) => {
  res.status(404).json({ message: `Route not found: ${req.method} ${req.originalUrl}` });
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);

  // A malformed :id — /api/customers/summary, a truncated link someone pasted —
  // is a bad URL, not a server fault. Mongoose raises a CastError for it, and
  // answering 500 both blamed the server and filled the logs with noise.
  const castError = err.name === "CastError";
  const validationError = err.name === "ValidationError";
  const duplicateError = err.code === 11000;
  const status = castError ? 404 : validationError ? 400 : duplicateError ? 409 : err.status || 500;

  if (status >= 500) console.error("Unhandled error:", err);

  let message = "Something went wrong. Please try again.";
  if (castError) {
    message = "Not found";
  } else if (validationError) {
    const first = err.errors ? Object.values(err.errors)[0]?.message : "";
    message = first || err.message || "Invalid input";
  } else if (duplicateError) {
    message = "Duplicate record already exists";
  } else if (status < 500 && err.message) {
    message = err.message;
  }

  // A deliberate 4xx carries a message written for whoever is looking at the
  // screen. Anything else is a fault, and its message is a Mongo error or a
  // stack detail — logged in full above, never handed to the client.
  res.status(status).json({ message });
});

export default app;

