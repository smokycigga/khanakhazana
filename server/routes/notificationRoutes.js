import express from "express";

import {
  listNotifications,
  notificationStatus,
  sendTestMessage,
} from "../controllers/notificationController.js";

const router = express.Router();

router.get("/status", notificationStatus);
router.get("/", listNotifications);
router.post("/test", sendTestMessage);

export default router;
