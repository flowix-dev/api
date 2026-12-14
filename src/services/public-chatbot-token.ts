import { createHash, timingSafeEqual } from "node:crypto";
import { Types } from "mongoose";
import { PublicChatbotUnauthorizedError } from "../errors";

const TOKEN_PATTERN = /^[0-9a-f]{48}$/;
const ID_PATTERN = /^[0-9a-fA-F]{24}$/;

export function readPublicToken(value: unknown): string {
  if (typeof value !== "string" || !TOKEN_PATTERN.test(value)) {
    throw new PublicChatbotUnauthorizedError();
  }
  return value;
}

export function readPublicChatbotId(value: unknown): Types.ObjectId {
  if (typeof value !== "string" || !ID_PATTERN.test(value)) {
    throw new PublicChatbotUnauthorizedError();
  }
  return new Types.ObjectId(value);
}

export function tokenMatches(provided: string, stored: string): boolean {
  if (stored.length === 0) {
    return false;
  }
  return timingSafeEqual(digest(provided), digest(stored));
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value).digest();
}
