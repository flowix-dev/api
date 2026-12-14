const HTTP_PROTOCOLS = new Set(["http:", "https:"]);
const SCHEME_REGEX = /^[a-z][a-z0-9+.-]*:\/\//i;
const FORBIDDEN_BARE_HOST_CHARS = /[/?#@\s]/;

export function parseOrigin(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }
  try {
    const url = new URL(trimmed);
    if (!HTTP_PROTOCOLS.has(url.protocol)) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

function resolveCandidateOrigin(origin: unknown, referer: unknown): string | null {
  if (origin !== undefined && origin !== "") {
    return parseOrigin(origin);
  }
  if (typeof referer === "string" && referer.length > 0) {
    return parseOrigin(referer);
  }
  return null;
}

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

function entryMatches(rawEntry: string, candidateOrigin: string): boolean {
  const entry = rawEntry.trim();
  if (entry.length === 0) {
    return false;
  }

  if (SCHEME_REGEX.test(entry)) {
    if (entry.includes("*")) {
      return false;
    }
    const entryUrl = parseHttpUrl(entry);
    if (!entryUrl || entryUrl.hostname.includes("*")) {
      return false;
    }
    return entryUrl.origin === candidateOrigin;
  }

  if (FORBIDDEN_BARE_HOST_CHARS.test(entry) || entry.includes("*")) {
    return false;
  }

  const candidateUrl = parseHttpUrl(candidateOrigin);
  if (!candidateUrl) {
    return false;
  }
  const entryUrl = parseHttpUrl(`http://${entry}`);
  if (!entryUrl || entryUrl.hostname.includes("*")) {
    return false;
  }
  return entryUrl.host === candidateUrl.host;
}

export function evaluateDomainAllowlist(
  origin: unknown,
  referer: unknown,
  allowedDomains: readonly string[]
): boolean {
  if (allowedDomains.length === 0) {
    return true;
  }

  const candidateOrigin = resolveCandidateOrigin(origin, referer);
  if (!candidateOrigin) {
    return false;
  }

  return allowedDomains.some((entry) => entryMatches(entry, candidateOrigin));
}
