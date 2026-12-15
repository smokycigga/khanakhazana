import express from "express";

import {
  captainPerformance,
  createCaptain,
  listCaptains,
  listIncentives,
  removeCaptain,
  settleIncentives,
  updateCaptain,
} from "../controllers/captainController.js";

const router = express.Router();

router.get("/", listCaptains);
router.post("/", createCaptain);

// /performance before any /:id pattern so it is never read as an id.
router.get("/performance", captainPerformance);
router.post("/incentives/settle", settleIncentives);

router.put("/:id", updateCaptain);
router.delete("/:id", removeCaptain);
router.get("/:id/incentives", listIncentives);

export default router;
