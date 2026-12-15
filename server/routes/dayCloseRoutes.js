import express from "express";

import { closeDay, listDayCloses, previewDay } from "../controllers/dayCloseController.js";

const router = express.Router();

router.get("/preview", previewDay);
router.get("/", listDayCloses);
router.post("/", closeDay);

export default router;
