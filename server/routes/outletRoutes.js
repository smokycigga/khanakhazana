import express from "express";

import {
  assignProducts,
  consolidated,
  createOutlet,
  listOutlets,
  removeOutlet,
  unassignProducts,
  updateOutlet,
} from "../controllers/outletController.js";

const router = express.Router();

router.get("/", listOutlets);
router.post("/", createOutlet);

// Static paths before :id so "consolidated" is never read as an id.
router.get("/consolidated", consolidated);

router.put("/:id", updateOutlet);
router.delete("/:id", removeOutlet);
router.post("/:id/products", assignProducts);
router.delete("/:id/products", unassignProducts);

export default router;
