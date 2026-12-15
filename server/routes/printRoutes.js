import express from "express";

import {
  renderKot,
  renderOrderKots,
  renderReceipt,
  sendToPrinter,
} from "../controllers/printController.js";

const router = express.Router();

router.get("/receipt/:orderId", renderReceipt);
router.get("/kot/:kotId", renderKot);
router.get("/order/:orderId/kots", renderOrderKots);
router.post("/send", sendToPrinter);

export default router;
