import express from "express";

import { gstSummary, gstr1, verifyInvoice } from "../controllers/gstController.js";

const router = express.Router();

router.get("/summary", gstSummary);
router.get("/gstr1.csv", gstr1);
router.post("/verify", verifyInvoice);

export default router;
