import { Router } from "express";
import { authenticate } from "../middleware/auth";
import {
  forgotPasswordRateLimiter,
  loginRateLimiter,
  refreshRateLimiter,
  registerRateLimiter,
  resetPasswordRateLimiter,
} from "../middleware/rateLimit";
import {
  register,
  login,
  logout,
  me,
  refresh,
  forgotPassword,
  resetPassword,
  changePassword,
} from "../controllers/auth.controller";

const router = Router();

router.post("/register", registerRateLimiter, register);
router.post("/login", loginRateLimiter, login);
router.post("/logout", logout);
router.get("/me", authenticate, me);
router.post("/refresh", refreshRateLimiter, refresh);
router.post("/forgot-password", forgotPasswordRateLimiter, forgotPassword);
router.post("/reset-password", resetPasswordRateLimiter, resetPassword);
router.patch("/change-password", authenticate, changePassword);

export default router;
