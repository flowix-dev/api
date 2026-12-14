import crypto, { randomBytes } from "crypto";
import mongoose from "mongoose";
import { RefreshSession } from "../models/RefreshSession";

export const REFRESH_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const REFRESH_COOKIE_MAX_AGE_MS = REFRESH_TOKEN_TTL_MS;

const REFRESH_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

export function generateRefreshToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashToken(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function isValidRefreshToken(value: unknown): value is string {
  return typeof value === "string" && REFRESH_TOKEN_PATTERN.test(value);
}

function expiresIn(now: Date): Date {
  return new Date(now.getTime() + REFRESH_TOKEN_TTL_MS);
}

export async function createSession(userId: string, now: Date = new Date()): Promise<string> {
  const rawToken = generateRefreshToken();
  await RefreshSession.create({
    userId,
    tokenHash: hashToken(rawToken),
    usedTokenHashes: [],
    expiresAt: expiresIn(now),
    revokedAt: null,
  });
  return rawToken;
}

export async function rotateRefreshToken(
  rawToken: unknown,
  now: Date = new Date()
): Promise<{ userId: string; refreshToken: string } | null> {
  if (!isValidRefreshToken(rawToken)) {
    return null;
  }

  const oldHash = hashToken(rawToken);
  const newRawToken = generateRefreshToken();
  const newHash = hashToken(newRawToken);

  const updated = await RefreshSession.findOneAndUpdate(
    { tokenHash: oldHash, revokedAt: null, expiresAt: mongoose.trusted({ $gt: now }) },
    {
      $set: { tokenHash: newHash, expiresAt: expiresIn(now) },
      $push: { usedTokenHashes: oldHash },
    },
    { new: true }
  );

  if (updated) {
    return { userId: updated.userId.toString(), refreshToken: newRawToken };
  }

  const reused = await RefreshSession.findOne({ usedTokenHashes: oldHash, revokedAt: null });
  if (reused) {
    await RefreshSession.updateOne(
      { _id: reused._id, revokedAt: null },
      { $set: { revokedAt: now } }
    );
  }

  return null;
}

export async function revokeSessionByToken(
  rawToken: string,
  now: Date = new Date()
): Promise<void> {
  if (!isValidRefreshToken(rawToken)) {
    return;
  }

  const tokenHash = hashToken(rawToken);
  await RefreshSession.updateMany(
    {
      $or: mongoose.trusted([{ tokenHash }, { usedTokenHashes: tokenHash }]),
      revokedAt: null,
    },
    { $set: { revokedAt: now } }
  );
}

export async function revokeAllUserSessions(userId: string, now: Date = new Date()): Promise<void> {
  await RefreshSession.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: now } });
}
