import jwt from "jsonwebtoken";
import { Types } from "mongoose";

const ACCESS_TOKEN_SECRET = process.env.ACCESS_TOKEN_SECRET;

if (!ACCESS_TOKEN_SECRET) {
  throw new Error("ACCESS_TOKEN_SECRET environment variable is required");
}

const accessSecret: string = ACCESS_TOKEN_SECRET;

export interface TokenPayload {
  userId: string;
  tokenVersion: number;
}

export function signAccessToken(userId: string | Types.ObjectId, tokenVersion: number): string {
  return jwt.sign(
    { userId: userId.toString(), tokenVersion } satisfies TokenPayload,
    accessSecret,
    { expiresIn: "15m" }
  );
}

export function verifyAccessToken(token: string): TokenPayload {
  return jwt.verify(token, accessSecret) as TokenPayload;
}

export function isValidTokenPayload(payload: unknown): payload is TokenPayload {
  if (typeof payload !== "object" || payload === null) {
    return false;
  }
  const candidate = payload as Record<string, unknown>;
  return (
    typeof candidate.userId === "string" &&
    typeof candidate.tokenVersion === "number" &&
    Number.isInteger(candidate.tokenVersion) &&
    candidate.tokenVersion >= 0
  );
}
