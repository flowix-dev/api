import crypto from "crypto";
import { NextFunction, Request, RequestHandler, Response } from "express";
import { getRedisIfReady } from "../utils/redis";
import {
  MemoryRateLimitStore,
  RateLimitHit,
  RateLimitStore,
  RedisRateLimitStore,
} from "../utils/rateLimitStore";

export const RATE_LIMIT_MESSAGE = "Too many requests. Please try again later.";

export interface RateLimitRule {
  name: string;
  limit: number;
  windowMs: number;
  identifier: (req: Request) => string | null;
}

export interface RateLimitMiddlewareDeps {
  store?: RateLimitStore;
  now?: () => number;
}

const fallbackStore = new MemoryRateLimitStore();
let overrideStore: RateLimitStore | null = null;

export function setDefaultRateLimitStore(store: RateLimitStore | null): void {
  overrideStore = store;
}

function resolveDefaultStore(): RateLimitStore {
  if (overrideStore) {
    return overrideStore;
  }
  const redis = getRedisIfReady();
  if (redis) {
    return new RedisRateLimitStore(redis);
  }
  return fallbackStore;
}

function sha256Hex(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function hitWithFallback(
  store: RateLimitStore,
  key: string,
  windowMs: number,
  now: number
): Promise<RateLimitHit> {
  try {
    return await store.hit(key, windowMs, now);
  } catch (error: unknown) {
    console.error("Rate limit store failed; falling back to memory store:", error);
    return fallbackStore.hit(key, windowMs, now);
  }
}

export function getClientIp(req: Request): string {
  return typeof req.ip === "string" && req.ip.length > 0
    ? req.ip
    : (req.socket?.remoteAddress ?? "unknown");
}

function trimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function getEmailIdentifier(req: Request): string | null {
  const email = trimmedString(req.body?.email);
  return email ? email.toLowerCase() : null;
}

export function getLoginEmailIpIdentifier(req: Request): string | null {
  const email = getEmailIdentifier(req);
  return email ? `${getClientIp(req)}:${email}` : null;
}

export function getResetTokenIdentifier(req: Request): string | null {
  return trimmedString(req.body?.token);
}

export function getChatbotIdIdentifier(req: Request): string | null {
  const params = req.params as Record<string, unknown> | undefined;
  const chatbotId = trimmedString(params?.chatbotId);
  return chatbotId ? chatbotId.toLowerCase() : null;
}

function createRule(
  name: string,
  limit: number,
  windowMs: number,
  identifier: (req: Request) => string | null
): RateLimitRule {
  return { name, limit, windowMs, identifier };
}

const MINUTE_MS = 60_000;
const FIFTEEN_MINUTES_MS = 15 * MINUTE_MS;
const HOUR_MS = 60 * MINUTE_MS;

export const loginRateLimiter = createRateLimitMiddleware([
  createRule("login:ip", 20, FIFTEEN_MINUTES_MS, getClientIp),
  createRule("login:email-ip", 5, FIFTEEN_MINUTES_MS, getLoginEmailIpIdentifier),
]);

export const registerRateLimiter = createRateLimitMiddleware([
  createRule("register:ip", 10, HOUR_MS, getClientIp),
  createRule("register:email", 5, HOUR_MS, getEmailIdentifier),
]);

export const forgotPasswordRateLimiter = createRateLimitMiddleware([
  createRule("forgot:ip", 10, HOUR_MS, getClientIp),
  createRule("forgot:email", 3, HOUR_MS, getEmailIdentifier),
]);

export const resetPasswordRateLimiter = createRateLimitMiddleware([
  createRule("reset:ip", 10, FIFTEEN_MINUTES_MS, getClientIp),
  createRule("reset:token", 5, FIFTEEN_MINUTES_MS, getResetTokenIdentifier),
]);

export const refreshRateLimiter = createRateLimitMiddleware([
  createRule("refresh:ip", 60, FIFTEEN_MINUTES_MS, getClientIp),
]);

export const chatbotConfigRateLimiter = createRateLimitMiddleware([
  createRule("chatbot-config:ip", 60, MINUTE_MS, getClientIp),
]);

export const chatbotMessagesRateLimiter = createRateLimitMiddleware([
  createRule("chatbot-messages:ip", 20, MINUTE_MS, getClientIp),
  createRule("chatbot-messages:chatbot", 60, MINUTE_MS, getChatbotIdIdentifier),
]);

export const chatbotUploadRateLimiter = createRateLimitMiddleware([
  createRule("chatbot-upload:ip", 10, FIFTEEN_MINUTES_MS, getClientIp),
  createRule("chatbot-upload:chatbot", 30, FIFTEEN_MINUTES_MS, getChatbotIdIdentifier),
]);

export function createRateLimitMiddleware(
  rules: RateLimitRule[],
  deps: RateLimitMiddlewareDeps = {}
): RequestHandler {
  const now = deps.now ?? Date.now;
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const store = deps.store ?? resolveDefaultStore();
    for (const rule of rules) {
      const raw = rule.identifier(req);
      if (raw === null || raw.length === 0) {
        continue;
      }
      const key = `rl:${rule.name}:${sha256Hex(raw)}`;
      const currentNow = now();
      const hit = await hitWithFallback(store, key, rule.windowMs, currentNow);
      if (hit.count > rule.limit) {
        const retryAfterSeconds = Math.max(1, Math.ceil((hit.resetAt - currentNow) / 1000));
        res.setHeader("Retry-After", String(retryAfterSeconds));
        res.status(429).json({ message: RATE_LIMIT_MESSAGE });
        return;
      }
    }
    next();
  };
}
