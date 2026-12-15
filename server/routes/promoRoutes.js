import express from "express";

import {
  checkCoupon,
  createCoupon,
  getWallet,
  listCoupons,
  listWallets,
  removeCoupon,
  spendWallet,
  topUpWallet,
  updateCoupon,
} from "../controllers/promoController.js";

const router = express.Router();

router.get("/coupons", listCoupons);
router.post("/coupons", createCoupon);
router.post("/coupons/check", checkCoupon);
router.put("/coupons/:id", updateCoupon);
router.delete("/coupons/:id", removeCoupon);

router.get("/wallets", listWallets);
router.get("/wallets/:customerId", getWallet);
router.post("/wallets/topup", topUpWallet);
router.post("/wallets/spend", spendWallet);

export default router;
