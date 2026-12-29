import type { CookieOptions } from "express";

export function getCookieDomainOptions(): Pick<CookieOptions, "domain"> {
  const domain = process.env.COOKIE_DOMAIN?.trim();
  return domain ? { domain } : {};
}
