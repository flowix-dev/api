import { promises as dns } from "node:dns";

import { nodeHttpTransport } from "./node-http-transport";
import {
  ADDRESS_MESSAGE,
  INVALID_URL_MESSAGE,
  REDIRECTS_MESSAGE,
  RESOLUTION_MESSAGE,
  assertAllowedUrl,
  classifyAddress,
} from "./url-policy";

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const HOST_HEADER = "host";

export interface HttpHop {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  address: string;
  servername: string;
}

export interface HttpHopResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

export interface HttpRequestDeps {
  resolve?: (hostname: string) => Promise<string[]>;
  transport?: (hop: HttpHop) => Promise<HttpHopResponse>;
}

export interface SafeRequest {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
  sensitiveHeaders?: string[];
}

export interface SafeResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: string;
}

interface ValidatedHop {
  url: URL;
  hostname: string;
  address: string;
}

const defaultResolve = async (hostname: string): Promise<string[]> => {
  const records = await dns.lookup(hostname, { all: true, verbatim: true });
  return records.map((record) => record.address);
};

const resolvePinnedAddress = async (
  hostname: string,
  resolve: (hostname: string) => Promise<string[]>
): Promise<string> => {
  let answers: string[];
  try {
    answers = await resolve(hostname);
  } catch {
    throw new Error(RESOLUTION_MESSAGE);
  }
  if (answers.length === 0) {
    throw new Error(RESOLUTION_MESSAGE);
  }
  const blocked = answers.find((answer) => classifyAddress(answer) === "blocked");
  if (blocked) {
    throw new Error(ADDRESS_MESSAGE);
  }
  return answers[0];
};

const prepareHop = async (
  rawUrl: string,
  resolve: (hostname: string) => Promise<string[]>
): Promise<ValidatedHop> => {
  const allowed = assertAllowedUrl(rawUrl);
  const address = allowed.address ?? (await resolvePinnedAddress(allowed.hostname, resolve));
  return { url: allowed.url, hostname: allowed.hostname, address };
};

const omitHeaders = (
  headers: Record<string, string>,
  names: ReadonlySet<string>
): Record<string, string> => {
  const kept: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!names.has(name.toLowerCase())) kept[name] = value;
  }
  return kept;
};

const resolveLocation = (location: string, base: URL): URL => {
  try {
    return new URL(location, base);
  } catch {
    throw new Error(INVALID_URL_MESSAGE);
  }
};

const shouldRedirect = (response: HttpHopResponse): boolean =>
  REDIRECT_STATUSES.has(response.status) && Boolean(response.headers.location);

const switchToGet = (status: number, method: string): boolean =>
  status === 303 || ((status === 301 || status === 302) && method.toUpperCase() === "POST");

export async function safeFetch(
  request: SafeRequest,
  deps: HttpRequestDeps = {}
): Promise<SafeResponse> {
  const resolve = deps.resolve ?? defaultResolve;
  const transport = deps.transport ?? nodeHttpTransport;
  const sensitiveHeaders = new Set(
    (request.sensitiveHeaders ?? []).map((name) => name.toLowerCase())
  );

  let hop = await prepareHop(request.url, resolve);
  let method = request.method;
  let headers = omitHeaders(request.headers, new Set([HOST_HEADER]));
  let body = request.body;
  let redirects = 0;

  for (;;) {
    const response = await transport({
      url: hop.url.toString(),
      method,
      headers,
      body,
      address: hop.address,
      servername: hop.hostname,
    });

    if (!shouldRedirect(response)) {
      return {
        status: response.status,
        statusText: response.statusText,
        headers: response.headers,
        body: response.body,
      };
    }

    if (redirects >= MAX_REDIRECTS) {
      throw new Error(REDIRECTS_MESSAGE);
    }
    redirects += 1;

    const nextUrl = resolveLocation(response.headers.location, hop.url);
    const nextHop = await prepareHop(nextUrl.toString(), resolve);

    if (nextHop.url.origin !== hop.url.origin) {
      headers = omitHeaders(headers, sensitiveHeaders);
    }

    if (switchToGet(response.status, method)) {
      method = "GET";
      body = undefined;
    }

    hop = nextHop;
  }
}
