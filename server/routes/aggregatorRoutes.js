import express from "express";

import {
  getMenuPayload,
  ingestOrder,
  listAggregatorOrders,
  pushMenu,
  reconcileSettlement,
  verifyIntegration,
} from "../controllers/aggregatorController.js";

const router = express.Router();

// Inbound orders. Public by necessity — the caller is an aggregator server with
// no login — and authenticated by HMAC signature inside the handler. Refuses to
// run at all unless a secret is configured.
router.post("/:provider/webhook", ingestOrder);

// Everything below is for the back office.
router.get("/orders", listAggregatorOrders);
router.get("/:provider/menu", getMenuPayload);
router.post("/:provider/menu/sync", pushMenu);
router.post("/:provider/verify", verifyIntegration);
router.post("/:provider/settlements", reconcileSettlement);

export default router;
