import express from "express";

import { getQrMenu, placeQrOrder } from "../controllers/qrController.js";

const router = express.Router();

// Public by design: a guest has no login. The table token in the URL is the
// credential, and it is unguessable.
router.get("/:token", getQrMenu);
router.post("/:token/order", placeQrOrder);

export default router;
