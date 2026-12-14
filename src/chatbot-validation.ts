export const DEFAULT_PRIMARY_COLOR = "#010a35";
export const PRIMARY_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
export const CHATBOT_POSITIONS = ["bottom-left", "bottom-right"] as const;
export type ChatbotPosition = (typeof CHATBOT_POSITIONS)[number];
export const DEFAULT_CHATBOT_POSITION: ChatbotPosition = "bottom-right";

const PRIMARY_COLOR_ERROR =
  "Invalid primaryColor: expected a hex color (#rgb, #rrggbb or #rrggbbaa)";
const POSITION_ERROR = "Invalid position: expected bottom-left or bottom-right";
const ALLOWED_DOMAINS_ERROR = "Invalid allowedDomains: expected host[:port] or http(s) URL entries";
const AVATAR_URL_ERROR = "Invalid avatarUrl: expected an http(s) URL";
const HTTP_PROTOCOLS = new Set(["http:", "https:"]);
const URL_SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;
const BARE_HOST_PATTERN = /^[A-Za-z0-9.-]+(?::\d+)?$/;
const DISALLOWED_SCHEME_PREFIX = /^(?:javascript|data|vbscript|file|blob|about):/i;

function parseHttpUrl(value: string): URL | null {
  try {
    const url = new URL(value);
    if (!HTTP_PROTOCOLS.has(url.protocol)) {
      return null;
    }
    return url;
  } catch {
    return null;
  }
}

export function isValidPrimaryColor(value: unknown): value is string {
  return typeof value === "string" && PRIMARY_COLOR_REGEX.test(value);
}

export function parsePrimaryColor(value: unknown): string {
  if (typeof value !== "string") {
    throw new Error(PRIMARY_COLOR_ERROR);
  }
  const trimmed = value.trim();
  if (!PRIMARY_COLOR_REGEX.test(trimmed)) {
    throw new Error(PRIMARY_COLOR_ERROR);
  }
  return trimmed;
}

export function normalizePrimaryColor(value: unknown): string {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (PRIMARY_COLOR_REGEX.test(trimmed)) {
      return trimmed;
    }
  }
  return DEFAULT_PRIMARY_COLOR;
}

export function isValidChatbotPosition(value: unknown): value is ChatbotPosition {
  return typeof value === "string" && CHATBOT_POSITIONS.some((position) => position === value);
}

export function parseChatbotPosition(value: unknown): ChatbotPosition {
  if (!isValidChatbotPosition(value)) {
    throw new Error(POSITION_ERROR);
  }
  return value;
}

export function normalizeChatbotPosition(value: unknown): ChatbotPosition {
  return isValidChatbotPosition(value) ? value : DEFAULT_CHATBOT_POSITION;
}

export function isValidAllowedDomainEntry(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const entry = value.trim();
  if (entry.length === 0 || /[\s<>*@\\]/.test(entry)) {
    return false;
  }

  if (URL_SCHEME_PREFIX.test(entry)) {
    const url = parseHttpUrl(entry);
    if (!url) {
      return false;
    }
    return (
      url.hostname.length > 0 &&
      !url.hostname.includes("*") &&
      url.username === "" &&
      url.password === ""
    );
  }

  if (DISALLOWED_SCHEME_PREFIX.test(entry) || !BARE_HOST_PATTERN.test(entry)) {
    return false;
  }
  const url = parseHttpUrl(`http://${entry}`);
  return url !== null && url.hostname.length > 0 && !url.hostname.includes("*");
}

export function parseAllowedDomains(value: unknown): string[] {
  if (value === undefined) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new Error("Invalid allowedDomains: expected an array");
  }
  const entries: unknown[] = value;
  const domains: string[] = [];
  for (const entry of entries) {
    if (typeof entry !== "string") {
      throw new Error("Invalid allowedDomains: entries must be strings");
    }
    const trimmed = entry.trim();
    if (trimmed.length === 0) {
      continue;
    }
    if (!isValidAllowedDomainEntry(trimmed)) {
      throw new Error(ALLOWED_DOMAINS_ERROR);
    }
    domains.push(trimmed);
  }
  return domains;
}

export function isValidAvatarUrl(value: unknown): value is string {
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || /[\s<>]/.test(trimmed)) {
    return false;
  }
  const url = parseHttpUrl(trimmed);
  return url !== null && url.username === "" && url.password === "";
}

export function parseAvatarUrl(value: unknown): string {
  if (!isValidAvatarUrl(value)) {
    throw new Error(AVATAR_URL_ERROR);
  }
  return value.trim();
}

export function normalizeAvatarUrl(value: unknown): string | undefined {
  return isValidAvatarUrl(value) ? value.trim() : undefined;
}
