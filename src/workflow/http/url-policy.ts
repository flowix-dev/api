import { BlockList, isIP } from "node:net";

export const INVALID_URL_MESSAGE = "Invalid URL";
export const SCHEME_MESSAGE = "Only HTTP and HTTPS protocols are allowed";
export const PORT_MESSAGE = "Only ports 80 and 443 are allowed";
export const HOST_MESSAGE = "Requests to this host are not allowed";
export const ADDRESS_MESSAGE =
  "Requests to private, loopback or reserved addresses are not allowed";
export const RESOLUTION_MESSAGE = "Host could not be resolved";
export const REDIRECTS_MESSAGE = "Too many redirects";

export type AddressClass = "public" | "blocked";

export interface AllowedUrl {
  url: URL;
  hostname: string;
  address?: string;
}

const ALLOWED_PROTOCOLS = new Set(["http:", "https:"]);
const ALLOWED_PORTS = new Set(["", "80", "443"]);
const BLOCKED_HOSTNAME_SUFFIXES = ["localhost", "local", "localdomain", "internal", "home.arpa"];

const blockedIpv4Addresses = new BlockList();
const blockedIpv6Addresses = new BlockList();
const publicIpv6Space = new BlockList();

const blockedIpv4Subnets: ReadonlyArray<readonly [string, number]> = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
];

const blockedIpv6Subnets: ReadonlyArray<readonly [string, number]> = [
  ["::", 128],
  ["::1", 128],
  ["::ffff:0:0", 96],
  ["64:ff9b::", 96],
  ["100::", 64],
  ["2001:db8::", 32],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
];

for (const [subnet, prefix] of blockedIpv4Subnets) {
  blockedIpv4Addresses.addSubnet(subnet, prefix, "ipv4");
}

for (const [subnet, prefix] of blockedIpv6Subnets) {
  blockedIpv6Addresses.addSubnet(subnet, prefix, "ipv6");
}

publicIpv6Space.addSubnet("2000::", 3, "ipv6");

export function normalizeHostname(hostname: string): string {
  let normalized = hostname.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) {
    normalized = normalized.slice(1, -1);
  }
  if (normalized.endsWith(".")) {
    normalized = normalized.slice(0, -1);
  }
  if (!normalized) {
    throw new Error(INVALID_URL_MESSAGE);
  }
  return normalized;
}

export function classifyAddress(address: string): AddressClass {
  const family = isIP(address);
  if (family === 4) {
    return blockedIpv4Addresses.check(address, "ipv4") ? "blocked" : "public";
  }
  if (family === 6) {
    if (blockedIpv6Addresses.check(address, "ipv6")) return "blocked";
    return publicIpv6Space.check(address, "ipv6") ? "public" : "blocked";
  }
  return "blocked";
}

function isBlockedHostname(hostname: string): boolean {
  return BLOCKED_HOSTNAME_SUFFIXES.some(
    (suffix) => hostname === suffix || hostname.endsWith(`.${suffix}`)
  );
}

export function authorityOf(url: URL): string {
  return url.host;
}

export function assertAllowedUrl(rawUrl: string): AllowedUrl {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error(INVALID_URL_MESSAGE);
  }

  if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
    throw new Error(SCHEME_MESSAGE);
  }

  if (!ALLOWED_PORTS.has(url.port)) {
    throw new Error(PORT_MESSAGE);
  }

  const hostname = normalizeHostname(url.hostname);

  if (isBlockedHostname(hostname)) {
    throw new Error(HOST_MESSAGE);
  }

  if (isIP(hostname) !== 0) {
    if (classifyAddress(hostname) === "blocked") {
      throw new Error(ADDRESS_MESSAGE);
    }
    return { url, hostname, address: hostname };
  }

  return { url, hostname };
}
