import express from "express";

import {
  createReservation,
  listReservations,
  removeReservation,
  updateReservation,
  updateReservationStatus,
} from "../controllers/reservationController.js";

const router = express.Router();

router.get("/", listReservations);
router.post("/", createReservation);
router.put("/:id", updateReservation);
router.delete("/:id", removeReservation);
router.put("/:id/status", updateReservationStatus);

export default router;
