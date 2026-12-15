import express from "express";
import { changePassword, login, me, register } from "../controllers/authController.js";

const router = express.Router();

router.post("/login", login);
// Public: how a new business signs up. It creates the tenant, first outlet and
// owner account in one call.
router.post("/register", register);
router.get("/me", me);
router.put("/password", changePassword);

export default router;

