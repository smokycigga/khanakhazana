import express from "express";

import {
  createCounterOrder,
  createTable,
  joinTables,
  listKots,
  listTables,
  markKotsPrinted,
  posMenu,
  releaseTable,
  removeTable,
  settleOrder,
  splitBill,
  transferTable,
  updateKotStatus,
  updateTable,
} from "../controllers/posController.js";

const router = express.Router();

// --- Floor ----------------------------------------------------------------
router.get("/tables", listTables);
router.post("/tables", createTable);
// Static paths before the :id ones, so "join" is never read as a table id.
router.post("/tables/join", joinTables);
router.post("/tables/transfer", transferTable);
router.put("/tables/:id", updateTable);
router.delete("/tables/:id", removeTable);
router.post("/tables/:id/release", releaseTable);

// --- Billing --------------------------------------------------------------
router.get("/menu", posMenu);
router.post("/orders", createCounterOrder);
router.post("/orders/:id/settle", settleOrder);
router.post("/orders/:id/split-bill", splitBill);

// --- Kitchen --------------------------------------------------------------
router.get("/kots", listKots);
router.get("/orders/:id/kots", listKots);
router.post("/orders/:id/kots/print", markKotsPrinted);
router.put("/kots/:id/status", updateKotStatus);

export default router;
