import { Request, Response, CookieOptions } from "express";
import crypto from "crypto";
import mongoose from "mongoose";
import { User } from "../models/User";
import { signAccessToken } from "../utils/jwt";
import { getCookieDomainOptions } from "../utils/cookieDomain";
import { sendPasswordResetEmail } from "../utils/email";
import {
  REFRESH_COOKIE_MAX_AGE_MS,
  createSession,
  revokeAllUserSessions,
  revokeSessionByToken,
  rotateRefreshToken,
} from "../services/session.service";

const isProd = process.env.NODE_ENV === "production";

function getCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: (isProd ? "none" : "lax") as "none" | "lax",
    ...getCookieDomainOptions(),
  };
}

const ACCESS_COOKIE_MAX_AGE_MS = 15 * 60 * 1000;
const INVALID_REFRESH_MESSAGE = "Invalid or expired refresh token";

function setAuthCookies(res: Response, accessToken: string, refreshToken: string): void {
  const options = getCookieOptions();
  res.cookie("accessToken", accessToken, {
    ...options,
    maxAge: ACCESS_COOKIE_MAX_AGE_MS,
  });
  res.cookie("refreshToken", refreshToken, {
    ...options,
    maxAge: REFRESH_COOKIE_MAX_AGE_MS,
  });
}

function clearAuthCookies(res: Response): void {
  const options = getCookieOptions();
  res.clearCookie("accessToken", options);
  res.clearCookie("refreshToken", options);
}

function respondLoggedOut(res: Response): void {
  clearAuthCookies(res);
  res.json({ message: "Logged out successfully" });
}

export async function register(req: Request, res: Response): Promise<void> {
  try {
    const { firstName, lastName, email, password } = req.body;

    const existing = await User.findOne({ email: email.toLowerCase() });
    if (existing) {
      res.status(409).json({ message: "Email already in use" });
      return;
    }

    const user = await User.create({ firstName, lastName, email, password });

    const refreshToken = await createSession(user._id.toString());
    const accessToken = signAccessToken(user._id, user.tokenVersion ?? 0);

    setAuthCookies(res, accessToken, refreshToken);

    res.status(201).json({
      message: "User registered successfully",
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
      },
    });
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : "Registration failed";
    res.status(400).json({ message });
  }
}

export async function login(req: Request, res: Response): Promise<void> {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email: email.toLowerCase() });
    if (!user) {
      res.status(401).json({ message: "Invalid email or password" });
      return;
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      res.status(401).json({ message: "Invalid email or password" });
      return;
    }

    const refreshToken = await createSession(user._id.toString());
    const accessToken = signAccessToken(user._id, user.tokenVersion ?? 0);

    setAuthCookies(res, accessToken, refreshToken);

    res.json({
      message: "Login successful",
      user: {
        id: user._id,
        firstName: user.firstName,
        lastName: user.lastName,
        email: user.email,
        role: user.role,
      },
    });
  } catch {
    res.status(500).json({ message: "Login failed" });
  }
}

export async function logout(req: Request, res: Response): Promise<void> {
  const token: unknown = req.cookies?.refreshToken;
  if (typeof token !== "string") {
    respondLoggedOut(res);
    return;
  }
  try {
    await revokeSessionByToken(token);
  } catch {
    respondLoggedOut(res);
    return;
  }
  respondLoggedOut(res);
}

export async function me(req: Request, res: Response): Promise<void> {
  try {
    const user = await User.findById(req.user!.userId).select("-password -puterToken");
    if (!user) {
      res.status(404).json({ message: "User not found" });
      return;
    }
    res.json({ user });
  } catch {
    res.status(500).json({ message: "Failed to fetch user data" });
  }
}

export async function refresh(req: Request, res: Response): Promise<void> {
  const rawToken: unknown = req.cookies?.refreshToken;
  if (rawToken === undefined || rawToken === null) {
    res.status(401).json({ message: "Refresh token not provided" });
    return;
  }

  try {
    const rotated = await rotateRefreshToken(rawToken);
    if (!rotated) {
      clearAuthCookies(res);
      res.status(401).json({ message: INVALID_REFRESH_MESSAGE });
      return;
    }

    const user = await User.findById(rotated.userId);
    if (!user) {
      await revokeSessionByToken(rotated.refreshToken);
      clearAuthCookies(res);
      res.status(401).json({ message: INVALID_REFRESH_MESSAGE });
      return;
    }

    const accessToken = signAccessToken(user._id, user.tokenVersion ?? 0);
    setAuthCookies(res, accessToken, rotated.refreshToken);

    res.json({ message: "Session refreshed" });
  } catch {
    clearAuthCookies(res);
    res.status(401).json({ message: INVALID_REFRESH_MESSAGE });
  }
}

export async function forgotPassword(req: Request, res: Response): Promise<void> {
  try {
    const { email } = req.body;
    const user = await User.findOne({ email: email.toLowerCase() });

    if (user) {
      const resetToken = crypto.randomBytes(32).toString("hex");
      const hashedToken = crypto.createHash("sha256").update(resetToken).digest("hex");

      user.passwordResetToken = hashedToken;
      user.passwordResetExpires = new Date(Date.now() + 60 * 60 * 1000);
      await user.save();

      await sendPasswordResetEmail({
        to: user.email,
        resetToken,
        firstName: user.firstName,
      });
    }

    res.json({ message: "If the email exists, a reset link has been sent" });
  } catch {
    res.json({ message: "If the email exists, a reset link has been sent" });
  }
}

export async function resetPassword(req: Request, res: Response): Promise<void> {
  try {
    const { token, newPassword } = req.body;

    if (!token || !newPassword) {
      res.status(400).json({ message: "Token and new password are required" });
      return;
    }

    if (newPassword.length < 8) {
      res.status(400).json({ message: "Password must be at least 8 characters" });
      return;
    }

    const hashedToken = crypto.createHash("sha256").update(token).digest("hex");
    const user = await User.findOne({
      passwordResetToken: hashedToken,
      passwordResetExpires: mongoose.trusted({ $gt: new Date() }),
    });

    if (!user) {
      res.status(400).json({ message: "Token is invalid or has expired" });
      return;
    }

    await revokeAllUserSessions(user._id.toString());
    user.password = newPassword;
    user.passwordResetToken = null;
    user.passwordResetExpires = null;
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    await user.save();

    clearAuthCookies(res);
    res.json({ message: "Password has been reset successfully" });
  } catch {
    res.status(500).json({ message: "Failed to reset password" });
  }
}

export async function changePassword(req: Request, res: Response): Promise<void> {
  try {
    const { currentPassword, newPassword } = req.body;

    if (!currentPassword || !newPassword) {
      res.status(400).json({ message: "Current password and new password are required" });
      return;
    }

    if (newPassword.length < 8) {
      res.status(400).json({ message: "New password must be at least 8 characters" });
      return;
    }

    const user = await User.findById(req.user!.userId);
    if (!user) {
      res.status(404).json({ message: "User not found" });
      return;
    }

    const isMatch = await user.comparePassword(currentPassword);
    if (!isMatch) {
      res.status(401).json({ message: "Current password is incorrect" });
      return;
    }

    await revokeAllUserSessions(user._id.toString());
    user.tokenVersion = (user.tokenVersion ?? 0) + 1;
    user.password = newPassword;
    await user.save();

    clearAuthCookies(res);
    res.json({ message: "Password changed successfully" });
  } catch {
    res.status(500).json({ message: "Failed to change password" });
  }
}
