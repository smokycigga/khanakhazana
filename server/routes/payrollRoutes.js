import express from "express";

import {
  generatePayroll,
  listPayroll,
  markPaid,
  updatePayroll,
} from "../controllers/payrollController.js";

const router = express.Router();

router.get("/", listPayroll);
router.post("/generate", generatePayroll);
router.put("/:id", updatePayroll);
router.post("/pay", markPaid);

export default router;
