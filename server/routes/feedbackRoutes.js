import express from "express";

import {
  feedbackSummary,
  listFeedback,
  submitFeedback,
} from "../controllers/feedbackController.js";
import { requireTenant } from "../middleware/tenantContext.js";

const router = express.Router();

// Public: a guest arrives from a QR code with only an order number.
router.post("/", requireTenant, submitFeedback);
router.get("/", listFeedback);
router.get("/summary", feedbackSummary);

export default router;
